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
/** The same for a child being deleted: kept until `recover` knows whether the deletion was committed. */
const DELETING_CHILD = '.deleting-child-';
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
 *     finish: (outcome: Record<string, unknown>) => Promise<boolean>, cancel: () => void},
 *   stats: (childId: string) => Promise<{sentences: number, bytes: number, oldestDay: string | null}>,
 *   remove: (childId: string, options?: {forChild?: boolean}) => {sentences: number | null, restore: () => void, done: () => Promise<void>},
 *   revoke: (childId: string) => {done: () => Promise<void>},
 *   recover: (childExists: (childId: string) => boolean) => Promise<void>,
 *   sweep: () => Promise<{files: number, bytes: number}>
 * }} `enabled`: the server keeps recordings (days > 0); `days`: for how long. `start` keeps one sentence: `push` its
 *   audio, then `finish` once with what became of it (resolves whether it was saved); it is null when a limit is
 *   reached already, and then nothing is recorded. `stats` is what is kept for a child, `remove` deletes it (see there), `revoke` drops the sentences being heard when the parent turns recording off (await
 *   `done()` of either), `recover` finishes child deletions a stopped server left, `sweep` removes the days whose
 *   deadline has come and retries deletions that failed.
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
  /** Invalidates what is being heard and written for a child; returns the writes under way at this moment. */
  const withdraw = childId => {
    epochs.set(childId, epochOf(childId) + 1);
    for (const capture of active.get(childId) ?? []) capture.drop();
    active.delete(childId);
    return [...(writing.get(childId) ?? [])];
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
  // A sentence is published as its .wav, then its .json: one without the other was cut off between them and goes too.
  const leftovers = async () => {
    for (const child of (await readdir(dir).catch(() => [])).filter(name => CHILD_ID.test(name))) {
      for (const day of (await readdir(join(dir, child)).catch(() => [])).filter(name => DAY.test(name))) {
        const names = await readdir(join(dir, child, day)).catch(() => []);
        const present = new Set(names);
        for (const name of names) {
          const half = (name.endsWith('.wav') && !present.has(name.replace(/\.wav$/, '.json')))
            || (name.endsWith('.json') && !present.has(name.replace(/\.json$/, '.wav')));
          if ((name.startsWith('.') && name !== KEEP_UNTIL) || (!name.startsWith('.') && half)) {
            await rm(join(dir, child, day, name), { force: true }).catch(() => {});
          }
        }
      }
    }
  };
  /** Deletes recordings that were moved aside to be removed (`prefix`, optionally for one child); throws if one stays. */
  const purgeAside = async (prefix, childId = '') => {
    const failures = [];
    for (const name of (await readdir(dir).catch(() => [])).filter(name => name.startsWith(`${prefix}${childId}`))) {
      await rm(join(dir, name), { recursive: true, force: true }).catch(error => failures.push(error));
    }
    if (failures.length) throw failures[0];
  };
  const ready = (async () => {
    await leftovers();
    // Recordings a stopped server was deleting (moved aside, not yet removed). Those of a child being deleted wait for
    // `recover`: whether that deletion was committed is in the database.
    await purgeAside(REMOVING).catch(onError);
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
      /** Drops the sentence without saving it (the device lost its access meanwhile). */
      cancel() {
        if (finished) return;
        finished = true; dropped = true;
        leave(); letGo();
      },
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
   * `forChild`: the child itself is being deleted, so after a crash `recover` asks the database whether that happened.
   * Returns how many sentences went (null when not counted yet), `restore()` to put them back if that transaction rolls
   * back, and `done()` to delete them for good and wait for the writes that were under way at this moment: once it
   * resolves, nothing of this child's earlier recordings is on disk; it rejects (and can be called again by a new
   * request) if something could not be deleted.
   */
  function remove(childId, { forChild = false } = {}) {
    childDir(childId);
    const before = withdraw(childId);
    const entry = index.get(childId);
    const sentences = entry ? entry.total.sentences : null; // never counted here: a rename must stay cheap
    const prefix = forChild ? DELETING_CHILD : REMOVING;
    const aside = join(dir, `${prefix}${childId}-${randomBytes(4).toString('hex')}`);
    let moved = false;
    try { renameSync(childDir(childId), aside); moved = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (entry) add(entry, -entry.total.sentences, -entry.total.bytes);
    index.set(childId, emptyEntry()); // a load under way is ignored
    return {
      sentences,
      /** Puts the recordings back (the deletion did not happen); they are read and counted again. */
      restore() {
        if (!moved) return;
        putBack(childId, aside);
        moved = false;
      },
      async done() {
        // Also what an earlier deletion of this child could not remove: a retry finishes that too.
        await purgeAside(REMOVING, childId);
        if (forChild) await purgeAside(DELETING_CHILD, childId);
        await settled(childId, before);
      },
    };
  }

  /** Moves recordings set aside back into the child's folder, beside anything saved since, and counts them again. */
  function putBack(childId, aside) {
    mkdirSync(childDir(childId), { recursive: true, mode: PRIVATE_DIR });
    for (const day of listDir(aside)) {
      const target = join(childDir(childId), day);
      if (!existsSyncQuiet(target)) { renameSync(join(aside, day), target); continue; }
      for (const name of listDir(join(aside, day))) if (!existsSyncQuiet(join(target, name))) renameSync(join(aside, day, name), join(target, name));
    }
    rmSync(aside, { recursive: true, force: true });
    const current = index.get(childId);
    if (current) add(current, -current.total.sentences, -current.total.bytes);
    index.delete(childId); // read from disk again
    loaded(childId).catch(onError);
  }

  /**
   * After a restart: a child whose deletion was under way is either gone from the database (its recordings are
   * deleted) or still there because that deletion rolled back (they are put back).
   */
  async function recover(childExists) {
    await ready.catch(() => {}); // after half-written files are gone and what is kept is counted
    for (const name of (await readdir(dir).catch(() => [])).filter(name => name.startsWith(DELETING_CHILD))) {
      const childId = name.slice(DELETING_CHILD.length, DELETING_CHILD.length + 36);
      try {
        if (CHILD_ID.test(childId) && childExists(childId)) putBack(childId, join(dir, name));
        else await rm(join(dir, name), { recursive: true, force: true });
      } catch (error) { onError(error); }
    }
  }

  /** Stops saving what a child is saying now (the parent turned it off); `done()` waits for writes under way. */
  function revoke(childId) {
    childDir(childId);
    const before = withdraw(childId);
    return { done: () => settled(childId, before) };
  }

  /**
   * Resolves once `before` (the writes under way when recording was withdrawn) are over: none of them publishes
   * anything, and what they staged is gone. Newer sentences (recording may still be on) are not waited for. A day folder
   * left with no recording is then removed, but only at a moment no write of this child is under way, in one synchronous
   * step, so a new sentence is never taken with it. A child with nothing kept and nothing under way is then forgotten.
   */
  async function settled(childId, before = []) {
    await Promise.allSettled(before);
    if (writing.get(childId)?.size) return; // a newer sentence is being written: its folder stays
    for (const day of listDir(childDir(childId)).filter(name => DAY.test(name))) {
      const folder = join(childDir(childId), day);
      if (listDir(folder).every(name => name.startsWith('.')) && !index.get(childId)?.days.get(day)?.sentences) {
        rmSync(folder, { recursive: true, force: true });
        index.get(childId)?.days.delete(day);
      }
    }
    // Nothing left to tell apart: no sentence being heard or written, nothing kept, no read under way.
    const entry = index.get(childId);
    if (!active.get(childId)?.size && !loading.has(childId) && entry && !entry.total.sentences && !entry.total.bytes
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
      await purgeAside(REMOVING).catch(onError); // a deletion that failed earlier is tried again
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

  return { enabled, days: keepDays, start, stats, remove, revoke, recover, sweep };
}

const existsSyncQuiet = path => { try { statSync(path); return true; } catch { return false; } };
