import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

// Saved conversation audio (保存对话录音), for testing the voice teacher on a family's own children: recognition,
// end-of-turn, interruptions and voiceprint are replayed from it (server/eval/replay.mjs). Off unless the server sets
// TEACHER_RECORDINGS_DAYS and a parent turns it on for one child. Every sentence the tablet sends while it is on is
// kept, with what the teacher made of it: what was recognized, noise the client dropped, a voice that was not the child's.
// Files are removed when their day's deadline passes, when the parent deletes them, or with the child.
//
// Layout: <dir>/<child id>/<YYYY-MM-DD>/<HHMMSS-mmm>-<session>-<n>.wav, a .json beside each with what happened, and
// in each day's folder `.keep-until` (YYYY-MM-DD): the day its recordings go, the earliest promised to any of them, so
// turning the feature off or raising TEACHER_RECORDINGS_DAYS later never keeps them longer than promised then. A day
// D kept N days is removed by the first sweep on day D + N (sweeps run every few hours).

const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const HEADER_BYTES = 44;
/** One sentence is cut off here; the client ends a sentence at 30 s anyway. */
export const MAX_SECONDS = 60;
const MAX_SENTENCE_BYTES = MAX_SECONDS * BYTES_PER_SECOND;
/** Per child (audio and its notes); past it new sentences are not saved until old ones age out or are deleted. */
export const MAX_BYTES_PER_CHILD = 1024 ** 3;
/** Per child, sentences (two files each): many tiny ones must not run the disk out of inodes below the byte limit. */
export const MAX_SENTENCES_PER_CHILD = 20_000;
/** Audio is copied into blocks of this size, so a client sending tiny messages cannot pile up small buffers. */
const BLOCK_BYTES = 64 * 1024;
/**
 * Audio held for sentences being heard or written, all children together. Past it a new sentence is not recorded
 * (recognition goes on as usual), so devices cannot fill the server's memory through recordings.
 */
export const MAX_PENDING_BYTES = 64 * 1024 ** 2;
/**
 * All children together (TEACHER_RECORDINGS_MAX_GB sets the bytes): families can add children, so the per-child
 * limits alone would not keep recordings from filling the disk the database shares.
 */
export const MAX_TOTAL_BYTES = 10 * 1024 ** 3;
export const MAX_TOTAL_SENTENCES = 200_000;
const CHILD_ID = /^[0-9a-f-]{36}$/;
/** For day folders without `.keep-until` (none are written that way now): how long they are kept. */
const DEFAULT_DAYS = 14;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEEP_UNTIL = '.keep-until';
/** A child's folder being deleted is first renamed to this prefix (hidden, never a child id). */
const REMOVING = '.removing-';
const PRIVATE_DIR = 0o700, PRIVATE_FILE = 0o600;

/** A 44-byte WAV header for 16 kHz mono 16-bit PCM of `bytes` bytes. */
export function wavHeader(bytes) {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write('RIFF', 0); header.writeUInt32LE(36 + bytes, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24); header.writeUInt32LE(BYTES_PER_SECOND, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(bytes, 40);
  return header;
}

const pad = (n, width = 2) => String(n).padStart(width, '0');
const dayOf = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const timeOf = date => `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
/** The local day `days` after `day` (YYYY-MM-DD). */
const addDays = (day, days) => { const [y, m, d] = day.split('-').map(Number); return dayOf(new Date(y, m - 1, d + days)); };
const listDir = path => { try { return readdirSync(path); } catch { return []; } };

/** Sentences (WAVs) and bytes of one day's folder; `.keep-until` and unfinished writes (dot files) are not counted. */
function sizeOfDay(path) {
  let sentences = 0, bytes = 0;
  for (const name of listDir(path)) {
    if (name.startsWith('.')) continue;
    try { bytes += statSync(join(path, name)).size; } catch { continue; }
    if (name.endsWith('.wav')) sentences += 1;
  }
  return { sentences, bytes };
}

/**
 * @param {object} options
 * @param {string} options.dir where recordings go (TEACHER_RECORDINGS_DIR, by default DATA_DIR/recordings)
 * @param {number} options.days how many days a recording is kept; 0 turns the feature off for the whole server
 * @param {() => number} [options.now] clock in milliseconds, for tests
 * @param {(error: Error) => void} [options.onError] a failed write never touches the conversation; it is only reported
 * @param {number} [options.maxSentences] per child (default `MAX_SENTENCES_PER_CHILD`)
 * @param {number} [options.maxPending] audio held in memory (default `MAX_PENDING_BYTES`)
 * @param {number} [options.maxTotalBytes] all children (default `MAX_TOTAL_BYTES`)
 * @param {number} [options.maxTotalSentences] all children (default `MAX_TOTAL_SENTENCES`)
 * @returns {{
 *   enabled: boolean, days: number,
 *   start: (childId: string, where: {session: string, n: number}) => null | {push: (chunk: Uint8Array) => void,
 *     finish: (outcome: Record<string, unknown>) => Promise<boolean>},
 *   stats: (childId: string) => Promise<{sentences: number, bytes: number, oldestDay: string | null}>,
 *   remove: (childId: string) => {sentences: number, restore: () => void, done: () => Promise<void>},
 *   revoke: (childId: string) => void,
 *   settled: (childId: string) => Promise<void>,
 *   sweep: () => Promise<{files: number, bytes: number}>
 * }} `enabled`: the server keeps recordings (days > 0); `days`: for how long. `start` keeps one sentence: `push` its
 *   audio, then `finish` once with what became of it (resolves whether it was saved); it is null when a limit is
 *   reached already, and then nothing is recorded. `stats` is what is kept for a child, `remove` deletes it (see there), `revoke` drops the sentences being heard when the parent turns recording off, `settled`
 *   waits for the writes under way for a child (await it after either), `sweep` removes the days whose deadline has come.
 */
export function createRecordings({ dir, days, now = Date.now, onError = error => console.error('teacher recording error', error?.message),
  maxSentences = MAX_SENTENCES_PER_CHILD, maxPending = MAX_PENDING_BYTES, maxTotalBytes = MAX_TOTAL_BYTES, maxTotalSentences = MAX_TOTAL_SENTENCES }) {
  const keepDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 0;
  const enabled = keepDays > 0;
  const childDir = childId => {
    if (!CHILD_ID.test(childId)) throw new Error('bad child id');
    return join(dir, childId);
  };
  const today = () => dayOf(new Date(now()));
  const deadlineFor = day => addDays(day, keepDays || DEFAULT_DAYS);

  // Consent epoch per child: a sentence is saved only if, from its first audio to its files being in place, the parent
  // neither turned recording off nor deleted the recordings (or the child). New sentences after that start afresh.
  /** @type {Map<string, number>} */
  const epochs = new Map();
  const epochOf = childId => epochs.get(childId) ?? 0;
  /** Sentences being heard, per child: a parent's no lets go of their audio at once. */
  /** @type {Map<string, Set<{drop: () => void}>>} */
  const active = new Map();
  const withdraw = childId => {
    epochs.set(childId, epochOf(childId) + 1);
    for (const capture of active.get(childId) ?? []) capture.drop();
    active.delete(childId);
  };

  // What is kept per child, kept up to date as sentences are written and removed, so neither a parent opening the
  // settings nor a conversation reads the disk; `all` is the sum over every child, kept the same way. Read from disk
  // once, without blocking: every child's folder when the server starts (needed for the server-wide limit), and again
  // if a sweep ran while it was being read. Bytes include sentences still being written (reserved). A deletion puts a
  // new entry in place and a sweep drops the day's slot, so a reservation is only given back to the slot it was made in.
  /** @type {Map<string, {total: {sentences: number, bytes: number}, days: Map<string, {sentences: number, bytes: number}>}>} */
  const index = new Map();
  const all = { sentences: 0, bytes: 0 };
  const loading = new Map();
  let sweeps = 0;
  const readChild = async childId => {
    for (;;) {
      const mark = sweeps, days = new Map();
      for (const day of (await readdir(childDir(childId)).catch(() => [])).filter(name => DAY.test(name))) {
        let sentences = 0, bytes = 0;
        for (const name of await readdir(join(childDir(childId), day)).catch(() => [])) {
          if (name.startsWith('.')) continue;
          const size = await stat(join(childDir(childId), day, name)).then(info => info.size, () => null);
          if (size === null) continue;
          bytes += size;
          if (name.endsWith('.wav')) sentences += 1;
        }
        days.set(day, { sentences, bytes });
      }
      if (mark === sweeps) return days; // else a day may have gone meanwhile: read again
    }
  };
  const emptyEntry = () => ({ total: { sentences: 0, bytes: 0 }, days: new Map() });
  const loaded = childId => {
    if (index.has(childId)) return Promise.resolve(index.get(childId));
    if (!loading.has(childId)) {
      loading.set(childId, readChild(childId).then(days => {
        if (!index.has(childId)) { // deleted meanwhile: that empty entry stands
          const entry = emptyEntry();
          for (const [day, slot] of days) { entry.days.set(day, slot); add(entry, slot.sentences, slot.bytes); }
          index.set(childId, entry);
        }
        return index.get(childId);
      }).finally(() => loading.delete(childId)));
    }
    return loading.get(childId);
  };
  /** Half-written files a stopped server left (hidden names; never published), removed before anything is written. */
  const leftovers = async () => {
    for (const child of (await readdir(dir).catch(() => [])).filter(name => CHILD_ID.test(name))) {
      for (const day of (await readdir(join(dir, child)).catch(() => [])).filter(name => DAY.test(name))) {
        for (const name of await readdir(join(dir, child, day)).catch(() => [])) {
          if (name.startsWith('.') && name !== KEEP_UNTIL) await rm(join(dir, child, day, name), { force: true }).catch(() => {});
        }
      }
    }
  };
  const ready = (async () => {
    await leftovers();
    // Recordings a stopped server was deleting (moved aside, not yet removed).
    for (const name of (await readdir(dir).catch(() => [])).filter(name => name.startsWith(REMOVING))) await rm(join(dir, name), { recursive: true, force: true }).catch(onError);
    for (const child of (await readdir(dir).catch(() => [])).filter(name => CHILD_ID.test(name))) await loaded(child);
  })();
  ready.catch(onError);

  const add = (entry, sentences, bytes) => {
    entry.total.sentences += sentences; entry.total.bytes += bytes;
    all.sentences += sentences; all.bytes += bytes;
  };
  /** Adds to a day's slot (made if missing) and returns it. */
  const adjust = (entry, day, sentences, bytes) => {
    if (!entry.days.has(day)) entry.days.set(day, { sentences: 0, bytes: 0 });
    const slot = entry.days.get(day);
    slot.sentences += sentences; slot.bytes += bytes;
    add(entry, sentences, bytes);
    return slot;
  };
  const full = entry => entry.total.bytes >= MAX_BYTES_PER_CHILD || entry.total.sentences >= maxSentences
    || all.bytes >= maxTotalBytes || all.sentences >= maxTotalSentences;

  /** Writes under way per child: deleting waits for them, so nothing they made is still on disk when it answers. */
  /** @type {Map<string, Set<Promise<boolean>>>} */
  const writing = new Map();

  /** The day a folder's recordings go: as written when they were made, else (older folders) `DEFAULT_DAYS` after. */
  const deadlineOf = async (folder, day) => {
    const stored = (await readFile(join(folder, KEEP_UNTIL), 'utf8').catch(() => '')).trim();
    return DAY.test(stored) ? stored : deadlineFor(day);
  };
  /** Records a day's deadline; an earlier one already there stands. Replaced whole (temporary file, then rename). */
  const promise = async (folder, keepUntil) => {
    const marker = join(folder, KEEP_UNTIL);
    const stored = (await readFile(marker, 'utf8').catch(() => '')).trim();
    if (DAY.test(stored) && stored <= keepUntil) return;
    const temporary = `${marker}.${randomBytes(4).toString('hex')}`;
    await writeFile(temporary, `${keepUntil}\n`, { mode: PRIVATE_FILE, flag: 'wx' });
    await rename(temporary, marker);
  };

  let pending = 0; // bytes held by all captures in memory

  function start(childId, { session, n }) {
    childDir(childId); // a child id that is not a UUID never becomes a path
    if (!enabled) return null; // turned off on the server: what is kept can still be seen, deleted and swept
    // Known to be full, or too much held already: not recorded, before any audio is held for it.
    if (index.has(childId) && full(index.get(childId))) return null;
    if (pending + BLOCK_BYTES > maxPending) return null;
    const started = new Date(now());
    const epoch = epochOf(childId);
    const blocks = [];
    let bytes = 0, finished = false, cut = false, held = 0, dropped = false;
    const current = () => epochOf(childId) === epoch;
    const letGo = () => { pending -= held; held = 0; blocks.length = 0; };
    const handle = { drop() { dropped = true; letGo(); } };
    if (!active.has(childId)) active.set(childId, new Set());
    active.get(childId).add(handle);
    const leave = () => active.get(childId)?.delete(handle);
    return {
      push(chunk) {
        if (finished || dropped || !chunk?.length) return;
        const room = MAX_SENTENCE_BYTES - bytes;
        if (room <= 0) { cut = true; return; }
        let length = chunk.length;
        if (length > room) { length = room - (room % 2); cut = true; }
        for (let at = 0; at < length;) {
          let block = blocks.at(-1);
          if (!block || block.used === block.buffer.length) {
            if (pending + BLOCK_BYTES > maxPending) { handle.drop(); return; } // given up, not cut short
            block = { buffer: Buffer.allocUnsafe(BLOCK_BYTES), used: 0 }; blocks.push(block);
            pending += BLOCK_BYTES; held += BLOCK_BYTES;
          }
          const take = Math.min(length - at, block.buffer.length - block.used);
          block.buffer.set(chunk.subarray(at, at + take), block.used);
          block.used += take; at += take;
        }
        bytes += length;
      },
      /** @param {Record<string, unknown>} outcome what happened to the sentence (`result`, recognized `text`, …) */
      finish(outcome) {
        if (finished) return Promise.resolve(false);
        finished = true;
        leave();
        if (!dropped && bytes % 2) { bytes -= 1; blocks.at(-1).used -= 1; } // a stray byte is not half a sample in the file
        if (!bytes || dropped || !current()) { letGo(); return Promise.resolve(false); }
        const day = dayOf(started), folder = join(childDir(childId), day);
        const keepUntil = deadlineFor(day);
        const expired = () => keepUntil <= today(); // its day's sweep may have run: never bring the folder back
        if (expired()) { letGo(); return Promise.resolve(false); }
        const name = `${timeOf(started)}-${String(session).slice(0, 8)}-${n}`;
        const meta = Buffer.from(`${JSON.stringify({ session, n, startedAt: started.toISOString(), keepUntil,
          seconds: +(bytes / BYTES_PER_SECOND).toFixed(2), ...(cut ? { cutAtSeconds: MAX_SECONDS } : {}), ...outcome }, null, 2)}\n`);
        const size = HEADER_BYTES + bytes + meta.length;
        const wav = join(folder, `${name}.wav`), json = join(folder, `${name}.json`);
        // Written under hidden names first, published by two renames with no wait between the last checks and them.
        const stage = `.${name}.${randomBytes(4).toString('hex')}`;
        const stagedWav = join(folder, `${stage}.wav`), stagedJson = join(folder, `${stage}.json`);
        const audio = Buffer.concat([wavHeader(bytes), ...blocks.map(block => block.buffer.subarray(0, block.used))]);
        blocks.length = 0; // `held` stays counted until the write is over: the copy is in memory until then
        const written = (async () => {
          try { return await write(); } finally { letGo(); }
        })();
        if (!writing.has(childId)) writing.set(childId, new Set());
        writing.get(childId).add(written);
        written.finally(() => writing.get(childId)?.delete(written));
        return written;
        async function write() {
          let entry;
          try { await ready; entry = await loaded(childId); } catch (error) { onError(error); return false; }
          if (!current() || full(entry) || entry.total.bytes + size > MAX_BYTES_PER_CHILD || all.bytes + size > maxTotalBytes) return false;
          // Reserved now, so sentences finishing together cannot pass the limits. Given back only to the same slot:
          // after a deletion (a new entry) or a sweep of the day (slot gone) there is nothing to give back to.
          const slot = adjust(entry, day, 1, size);
          const release = () => {
            if (index.get(childId) !== entry || entry.days.get(day) !== slot) return;
            slot.sentences -= 1; slot.bytes -= size; add(entry, -1, -size);
          };
          const discard = () => Promise.all([rm(stagedWav, { force: true }), rm(stagedJson, { force: true })]).catch(() => {});
          try {
            if (!current() || expired()) throw Object.assign(new Error('withdrawn'), { quiet: true });
            await mkdir(folder, { recursive: true, mode: PRIVATE_DIR });
            await promise(folder, keepUntil);
            await writeFile(stagedWav, audio, { mode: PRIVATE_FILE, flag: 'wx' });
            await writeFile(stagedJson, meta, { mode: PRIVATE_FILE, flag: 'wx' });
            // Turned off, deleted, or its day over while it was being written: it is never published.
            if (!current() || expired()) throw Object.assign(new Error('withdrawn'), { quiet: true });
            renameSync(stagedWav, wav);
            renameSync(stagedJson, json);
            return true;
          } catch (error) {
            if (!error.quiet && current()) onError(error); // a deletion under way removes the folder: not an error
            await discard();
            if (!existsSyncQuiet(json)) await rm(wav, { force: true }).catch(() => {});
            release();
            return false;
          }
        }
      }
    };
  }

  async function stats(childId) {
    childDir(childId);
    const entry = await loaded(childId);
    const kept = [...entry.days.entries()].filter(([, day]) => day.sentences > 0).map(([day]) => day).sort();
    return { ...entry.total, oldestDay: kept[0] ?? null };
  }

  /**
   * Takes a child's recordings away. Synchronous, so a child's deletion can do it inside its database transaction:
   * the folder is moved aside at once (a rename), so nothing in it is used or counted any more, and deleted later.
   * Returns how many sentences went, `restore()` to put them back if that transaction rolls back, and `done()` to
   * delete them for good (after the transaction) and wait for writes that were under way: once it resolves, nothing of
   * this child's earlier recordings is on disk.
   */
  function remove(childId) {
    childDir(childId);
    withdraw(childId);
    const entry = index.get(childId);
    const sentences = entry ? entry.total.sentences : sizeOfChild(childDir(childId));
    const aside = join(dir, `${REMOVING}${childId}-${randomBytes(4).toString('hex')}`);
    let moved = false;
    try { renameSync(childDir(childId), aside); moved = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (entry) add(entry, -entry.total.sentences, -entry.total.bytes);
    index.set(childId, emptyEntry()); // a load under way is ignored
    let settledOnce = null;
    return {
      sentences,
      /** Puts the recordings back (the deletion did not happen); they are read and counted again. */
      restore() {
        if (!moved) return;
        mkdirSync(childDir(childId), { recursive: true, mode: PRIVATE_DIR });
        for (const day of listDir(aside)) {
          const target = join(childDir(childId), day);
          if (!existsSyncQuiet(target)) { renameSync(join(aside, day), target); continue; }
          // Something was saved for that day since: the earlier files go back beside it.
          for (const name of listDir(join(aside, day))) if (!existsSyncQuiet(join(target, name))) renameSync(join(aside, day, name), join(target, name));
        }
        rmSync(aside, { recursive: true, force: true });
        moved = false;
        const current = index.get(childId);
        if (current) add(current, -current.total.sentences, -current.total.bytes);
        index.delete(childId); // read from disk again
        loaded(childId).catch(onError);
      },
      done() {
        settledOnce ??= (async () => {
          if (moved) await rm(aside, { recursive: true, force: true });
          await settled(childId);
        })();
        return settledOnce;
      },
    };
  }

  function revoke(childId) {
    childDir(childId);
    withdraw(childId);
  }

  /**
   * Resolves once the writes that were under way for a child are over. After `remove` or `revoke` none of them
   * publishes anything, and what they staged is gone. A day folder one of them made again after a deletion holds no
   * recording: it is removed in one synchronous step, at a moment no write of this child is under way, so a new
   * sentence is never taken with it. A child with nothing kept and nothing under way is then forgotten.
   */
  async function settled(childId) {
    for (;;) {
      const under = [...(writing.get(childId) ?? [])];
      if (!under.length) break;
      await Promise.allSettled(under);
    }
    for (const day of listDir(childDir(childId)).filter(name => DAY.test(name))) {
      const folder = join(childDir(childId), day);
      if (listDir(folder).every(name => name.startsWith('.')) && !index.get(childId)?.days.get(day)?.sentences) {
        rmSync(folder, { recursive: true, force: true });
        index.get(childId)?.days.delete(day);
      }
    }
    // Nothing left to tell apart: no sentence being heard or written, nothing kept, no read under way.
    const entry = index.get(childId);
    if (!active.get(childId)?.size && !writing.get(childId)?.size && !loading.has(childId) && entry && !entry.total.sentences && !entry.total.bytes
      && !listDir(childDir(childId)).length) {
      index.delete(childId); epochs.delete(childId); active.delete(childId); writing.delete(childId);
      rmSync(childDir(childId), { recursive: true, force: true });
    }
  }

  /**
   * Runs with the feature off too, so recordings kept before it was turned off still go on their day. Asynchronous and
   * one folder at a time, so a large sweep does not hold up conversations; a sweep already running is shared. A folder
   * that cannot be removed is reported and left for the next sweep; the others still go.
   */
  let sweeping = null;
  function sweep() {
    sweeping ??= (async () => {
      sweeps += 1;
      const removed = { files: 0, bytes: 0 };
      try {
        for (const child of (await readdir(dir).catch(() => [])).filter(name => CHILD_ID.test(name))) {
          for (const day of (await readdir(join(dir, child)).catch(() => [])).filter(name => DAY.test(name))) {
            const folder = join(dir, child, day);
            // A shorter TEACHER_RECORDINGS_DAYS applies to what is kept already; a longer one does not.
            const deadline = [await deadlineOf(folder, day), ...(enabled ? [addDays(day, keepDays)] : [])].sort()[0];
            if (deadline > today()) continue; // removed on the deadline day itself
            let sentences = 0, bytes = 0;
            for (const name of await readdir(folder).catch(() => [])) {
              if (name.startsWith('.')) continue;
              bytes += await stat(join(folder, name)).then(info => info.size, () => 0);
              if (name.endsWith('.wav')) sentences += 1;
            }
            try { await rm(folder, { recursive: true, force: true }); } catch (error) { onError(error); continue; }
            sweeps += 1; // a count of this child being read now is read again
            removed.files += sentences * 2;
            removed.bytes += bytes;
            const entry = index.get(child), slot = entry?.days.get(day);
            if (slot) { entry.days.delete(day); add(entry, -slot.sentences, -slot.bytes); }
          }
        }
      } finally { sweeps += 1; sweeping = null; }
      return removed;
    })();
    return sweeping;
  }

  return { enabled, days: keepDays, start, stats, remove, revoke, settled, sweep };
}

const existsSyncQuiet = path => { try { statSync(path); return true; } catch { return false; } };
/** Sentences on disk for a child not read yet (only when it is deleted before its first read). */
const sizeOfChild = path => listDir(path).filter(name => DAY.test(name)).reduce((n, day) => n + sizeOfDay(join(path, day)).sentences, 0);
