import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Saved conversation audio (保存对话录音), for testing the voice teacher on a family's own children: recognition,
// end-of-turn, interruptions and voiceprint are replayed from it (server/eval/replay.mjs). Off unless the server sets
// TEACHER_RECORDINGS_DAYS and a parent turns it on for one child. Every sentence the tablet sends while it is on is
// kept, with what the teacher made of it: what was recognized, noise the client dropped, a voice that was not the child's.
// Files are removed after `days` days, when the parent deletes them, or with the child.
//
// Layout: <dir>/<child id>/<YYYY-MM-DD>/<HHMMSS-mmm>-<session>-<n>.wav, and a .json beside each with what happened.

const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
/** One sentence is cut off here; the client ends a sentence at 30 s anyway. */
export const MAX_SECONDS = 60;
/** Per child; past it new sentences are not saved until old ones age out or are deleted. */
export const MAX_BYTES_PER_CHILD = 1024 ** 3;
const CHILD_ID = /^[0-9a-f-]{36}$/;
/** How long recordings left from before the server turned the feature off are kept. */
const DAYS_WHEN_OFF = 14;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A 44-byte WAV header for 16 kHz mono 16-bit PCM of `bytes` bytes. */
export function wavHeader(bytes) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + bytes, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24); header.writeUInt32LE(BYTES_PER_SECOND, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(bytes, 40);
  return header;
}

const pad = (n, width = 2) => String(n).padStart(width, '0');
const dayOf = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const timeOf = date => `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;

function sizeOf(path) {
  let files = 0, bytes = 0;
  let entries;
  try { entries = readdirSync(path, { withFileTypes: true }); } catch { return { files, bytes }; }
  for (const entry of entries) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) { const inner = sizeOf(full); files += inner.files; bytes += inner.bytes; }
    else if (entry.isFile()) { files += 1; bytes += statSync(full).size; }
  }
  return { files, bytes };
}

/**
 * @param {object} options
 * @param {string} options.dir where recordings go (DATA_DIR/recordings)
 * @param {number} options.days how many days a recording is kept; 0 turns the feature off for the whole server
 * @param {() => number} [options.now] clock in milliseconds, for tests
 * @param {(error: Error) => void} [options.onError] a failed write never touches the conversation; it is only reported
 */
export function createRecordings({ dir, days, now = Date.now, onError = error => console.error('teacher recording error', error?.message) }) {
  const keepDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 0;
  const enabled = keepDays > 0;
  const childDir = childId => {
    if (!CHILD_ID.test(childId)) throw new Error('bad child id');
    return join(dir, childId);
  };
  // Bytes stored per child, counted once from disk and then kept up to date as sentences are written.
  const usage = new Map();
  const usageOf = childId => {
    if (!usage.has(childId)) usage.set(childId, sizeOf(childDir(childId)).bytes);
    return usage.get(childId);
  };

  /**
   * Starts keeping one sentence. `push` each chunk of PCM as it arrives, then `finish` once with what became of it.
   * @param {string} childId
   * @param {{session: string, n: number}} where the conversation and the sentence's number in it
   */
  function start(childId, { session, n }) {
    childDir(childId); // a child id that is not a UUID never becomes a path
    const started = new Date(now());
    const chunks = [];
    let bytes = 0, finished = false, cut = false;
    return {
      push(chunk) {
        if (finished) return;
        if (bytes >= MAX_SECONDS * BYTES_PER_SECOND) { cut = true; return; }
        const buffer = Buffer.from(chunk);
        chunks.push(buffer); bytes += buffer.length;
      },
      /** @param {Record<string, unknown>} outcome what happened to the sentence (`result`, recognized `text`, …) */
      finish(outcome) {
        if (finished) return Promise.resolve(false);
        finished = true;
        if (!bytes || usageOf(childId) + bytes > MAX_BYTES_PER_CHILD) return Promise.resolve(false);
        const folder = join(childDir(childId), dayOf(started));
        const name = `${timeOf(started)}-${String(session).slice(0, 8)}-${n}`;
        const meta = { session, n, startedAt: started.toISOString(), seconds: +(bytes / BYTES_PER_SECOND).toFixed(2),
          ...(cut ? { cutAtSeconds: MAX_SECONDS } : {}), ...outcome };
        usage.set(childId, usageOf(childId) + bytes + 44);
        return (async () => {
          try {
            mkdirSync(folder, { recursive: true });
            await writeFile(join(folder, `${name}.wav`), Buffer.concat([wavHeader(bytes), ...chunks]), { mode: 0o600 });
            await writeFile(join(folder, `${name}.json`), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
            return true;
          } catch (error) { onError(error); return false; }
        })();
      }
    };
  }

  /** How many sentences are kept for the child and how much space they take. */
  function stats(childId) {
    let sentences = 0, bytes = 0, oldest = null;
    let daysFound = [];
    try { daysFound = readdirSync(childDir(childId)).filter(name => DAY.test(name)).sort(); } catch { /* none yet */ }
    for (const day of daysFound) {
      const size = sizeOf(join(childDir(childId), day));
      bytes += size.bytes;
      let names = [];
      try { names = readdirSync(join(childDir(childId), day)); } catch { /* removed meanwhile */ }
      sentences += names.filter(name => name.endsWith('.wav')).length;
    }
    if (daysFound.length) oldest = daysFound[0];
    usage.set(childId, bytes);
    return { sentences, bytes, oldestDay: oldest };
  }

  /** Deletes everything kept for the child. */
  function remove(childId) {
    const { sentences } = stats(childId);
    rmSync(childDir(childId), { recursive: true, force: true });
    usage.set(childId, 0);
    return sentences;
  }

  /**
   * Removes days older than `days` (a day's folder goes as a whole once every sentence in it is that old). Also runs
   * with the feature off, so recordings kept before it was turned off do not stay forever.
   */
  function sweep() {
    let removed = { files: 0, bytes: 0 };
    const cutoff = dayOf(new Date(now() - (keepDays || DAYS_WHEN_OFF) * 86_400_000));
    let children = [];
    try { children = readdirSync(dir).filter(name => CHILD_ID.test(name)); } catch { return removed; }
    for (const child of children) {
      let daysFound = [];
      try { daysFound = readdirSync(join(dir, child)).filter(name => DAY.test(name)); } catch { continue; }
      for (const day of daysFound) {
        if (day >= cutoff) continue;
        const size = sizeOf(join(dir, child, day));
        rmSync(join(dir, child, day), { recursive: true, force: true });
        removed = { files: removed.files + size.files, bytes: removed.bytes + size.bytes };
      }
      usage.delete(child);
    }
    return removed;
  }

  return { enabled, days: keepDays, start, stats, remove, sweep };
}
