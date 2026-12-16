import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Saved conversation audio (保存对话录音), for testing the voice teacher on a family's own children: recognition,
// end-of-turn, interruptions and voiceprint are replayed from it (server/eval/replay.mjs). Off unless the server sets
// TEACHER_RECORDINGS_DAYS and a parent turns it on for one child. Every sentence the tablet sends while it is on is
// kept, with what the teacher made of it: what was recognized, noise the client dropped, a voice that was not the child's.
// Files are removed when their day's deadline passes, when the parent deletes them, or with the child.
//
// Layout: <dir>/<child id>/<YYYY-MM-DD>/<HHMMSS-mmm>-<session>-<n>.wav, a .json beside each with what happened, and
// in each day's folder `.keep-until` (YYYY-MM-DD): the day its recordings go, fixed when they were made, so turning
// the feature off or raising TEACHER_RECORDINGS_DAYS later never keeps them longer than promised then.

const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const HEADER_BYTES = 44;
/** One sentence is cut off here; the client ends a sentence at 30 s anyway. */
export const MAX_SECONDS = 60;
const MAX_SENTENCE_BYTES = MAX_SECONDS * BYTES_PER_SECOND;
/** Per child (audio and its notes); past it new sentences are not saved until old ones age out or are deleted. */
export const MAX_BYTES_PER_CHILD = 1024 ** 3;
const CHILD_ID = /^[0-9a-f-]{36}$/;
/** For day folders without `.keep-until` (none are written that way now): how long they are kept. */
const DEFAULT_DAYS = 14;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEEP_UNTIL = '.keep-until';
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

/** Sentences (WAVs) and bytes of one day's folder; `.keep-until` is not counted. */
function sizeOfDay(path) {
  let sentences = 0, bytes = 0;
  for (const name of listDir(path)) {
    if (name === KEEP_UNTIL) continue;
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
 * @returns {{
 *   enabled: boolean, days: number,
 *   start: (childId: string, where: {session: string, n: number}) => {push: (chunk: Uint8Array) => void,
 *     finish: (outcome: Record<string, unknown>) => Promise<boolean>},
 *   stats: (childId: string) => {sentences: number, bytes: number, oldestDay: string | null},
 *   remove: (childId: string) => number,
 *   sweep: () => {files: number, bytes: number}
 * }} `enabled`: the server keeps recordings (days > 0); `days`: for how long. `start` keeps one sentence: `push` its
 *   audio, then `finish` once with what became of it (resolves whether it was saved). `stats` is what is kept for a
 *   child, `remove` deletes it (returns how many sentences), `sweep` removes the days whose deadline has passed.
 */
export function createRecordings({ dir, days, now = Date.now, onError = error => console.error('teacher recording error', error?.message) }) {
  const keepDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 0;
  const enabled = keepDays > 0;
  const childDir = childId => {
    if (!CHILD_ID.test(childId)) throw new Error('bad child id');
    return join(dir, childId);
  };
  // What is kept per child, read from disk once and then kept up to date as sentences are written and removed, so a
  // parent opening the settings does not stat every file. Bytes include sentences still being written (reserved).
  // `generation` changes when everything is deleted: a write that was under way then removes what it wrote.
  /** @type {Map<string, {generation: number, days: Map<string, {sentences: number, bytes: number}>}>} */
  const index = new Map();
  const indexOf = childId => {
    let entry = index.get(childId);
    if (!entry) {
      entry = { generation: 0, days: new Map() };
      for (const day of listDir(childDir(childId)).filter(name => DAY.test(name))) entry.days.set(day, sizeOfDay(join(childDir(childId), day)));
      index.set(childId, entry);
    }
    return entry;
  };
  const totalOf = entry => [...entry.days.values()].reduce((sum, day) => ({ sentences: sum.sentences + day.sentences, bytes: sum.bytes + day.bytes }), { sentences: 0, bytes: 0 });
  const adjust = (entry, day, sentences, bytes) => {
    const current = entry.days.get(day) ?? { sentences: 0, bytes: 0 };
    entry.days.set(day, { sentences: current.sentences + sentences, bytes: current.bytes + bytes });
  };

  /** The day a folder's recordings go: as written when they were made, else (older folders) `DEFAULT_DAYS` after. */
  const deadlineOf = (folder, day) => {
    try { const stored = readFileSync(join(folder, KEEP_UNTIL), 'utf8').trim(); if (DAY.test(stored)) return stored; } catch { /* none */ }
    return addDays(day, keepDays || DEFAULT_DAYS);
  };

  function start(childId, { session, n }) {
    childDir(childId); // a child id that is not a UUID never becomes a path
    const started = new Date(now());
    const chunks = [];
    let bytes = 0, finished = false, cut = false;
    return {
      push(chunk) {
        if (finished || !chunk?.length) return;
        const room = MAX_SENTENCE_BYTES - bytes;
        if (room <= 0) { cut = true; return; }
        const kept = chunk.length > room ? chunk.subarray(0, room - (room % 2)) : chunk;
        if (kept.length < chunk.length) cut = true;
        if (!kept.length) return;
        const buffer = Buffer.from(kept);
        chunks.push(buffer); bytes += buffer.length;
      },
      /** @param {Record<string, unknown>} outcome what happened to the sentence (`result`, recognized `text`, …) */
      finish(outcome) {
        if (finished) return Promise.resolve(false);
        finished = true;
        if (!bytes) return Promise.resolve(false);
        const day = dayOf(started), folder = join(childDir(childId), day);
        const name = `${timeOf(started)}-${String(session).slice(0, 8)}-${n}`;
        const keepUntil = addDays(day, keepDays || DEFAULT_DAYS);
        const meta = Buffer.from(`${JSON.stringify({ session, n, startedAt: started.toISOString(), keepUntil,
          seconds: +(bytes / BYTES_PER_SECOND).toFixed(2), ...(cut ? { cutAtSeconds: MAX_SECONDS } : {}), ...outcome }, null, 2)}\n`);
        const size = HEADER_BYTES + bytes + meta.length;
        const entry = indexOf(childId), generation = entry.generation;
        if (totalOf(entry).bytes + size > MAX_BYTES_PER_CHILD) return Promise.resolve(false);
        adjust(entry, day, 1, size); // reserved now, so sentences finishing together cannot pass the limit
        const wav = join(folder, `${name}.wav`), json = join(folder, `${name}.json`);
        return (async () => {
          try {
            mkdirSync(folder, { recursive: true, mode: PRIVATE_DIR });
            if (deadlineOf(folder, day) < keepUntil || !listDir(folder).includes(KEEP_UNTIL)) writeFileSync(join(folder, KEEP_UNTIL), `${keepUntil}\n`, { mode: PRIVATE_FILE });
            await writeFile(wav, Buffer.concat([wavHeader(bytes), ...chunks]), { mode: PRIVATE_FILE });
            await writeFile(json, meta, { mode: PRIVATE_FILE });
          } catch (error) {
            onError(error);
            await Promise.all([rm(wav, { force: true }), rm(json, { force: true })]).catch(() => {});
            if (index.get(childId) === entry && entry.generation === generation) adjust(entry, day, -1, -size);
            return false;
          }
          // Deleted while it was being written: what was written goes too.
          if (index.get(childId) !== entry || entry.generation !== generation) {
            await Promise.all([rm(wav, { force: true }), rm(json, { force: true })]).catch(() => {});
            return false;
          }
          return true;
        })();
      }
    };
  }

  function stats(childId) {
    const entry = indexOf(childId);
    const kept = [...entry.days.entries()].filter(([, day]) => day.sentences > 0).map(([day]) => day).sort();
    return { ...totalOf(entry), oldestDay: kept[0] ?? null };
  }

  function remove(childId) {
    const entry = indexOf(childId);
    const { sentences } = totalOf(entry);
    rmSync(childDir(childId), { recursive: true, force: true });
    entry.generation += 1;
    entry.days.clear();
    return sentences;
  }

  /** Runs with the feature off too, so recordings kept before it was turned off still go on their day. */
  function sweep() {
    const removed = { files: 0, bytes: 0 };
    const today = dayOf(new Date(now()));
    for (const child of listDir(dir).filter(name => CHILD_ID.test(name))) {
      for (const day of listDir(join(dir, child)).filter(name => DAY.test(name))) {
        const folder = join(dir, child, day);
        // A shorter TEACHER_RECORDINGS_DAYS applies to what is kept already; a longer one does not.
        const deadline = [deadlineOf(folder, day), ...(enabled ? [addDays(day, keepDays)] : [])].sort()[0];
        if (deadline >= today) continue;
        const size = sizeOfDay(folder);
        rmSync(folder, { recursive: true, force: true });
        removed.files += size.sentences * 2;
        removed.bytes += size.bytes;
        index.get(child)?.days.delete(day);
      }
    }
    return removed;
  }

  return { enabled, days: keepDays, start, stats, remove, sweep };
}
