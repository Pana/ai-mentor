// Shared by the replay and voiceprint evaluations: reading the voice lab's WAVs, and cutting them the way the
// client's mic would (web/teacher/vad.mjs and audio.mjs), so the server is sent what a tablet would send.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROMPTS } from './voice-prompts.mjs';
import { VoiceActivityDetector, levelOf } from '../../web/teacher/vad.mjs';
import { CHUNK_MS, PREROLL_CHUNKS } from '../../web/teacher/audio.mjs';

// The client's own framing (web/teacher/audio.mjs), so a change there changes what the evaluation sends too.
// (The iPad keeps a little more preroll, up to 12 chunks; the server sees the same sentences otherwise.)
export { CHUNK_MS, PREROLL_CHUNKS };
const BYTES_PER_MS = 32; // 16 kHz mono PCM16, the teacher's input format
export const CHUNK_BYTES = CHUNK_MS * BYTES_PER_MS;

/**
 * The PCM16LE samples of a 16 kHz mono 16-bit PCM WAV (the voice lab and the server write these). Anything else, or
 * a file cut short, is an error rather than noise scored as speech.
 */
export function readWav(path) {
  const file = readFileSync(path);
  if (file.length < 12 || file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`not a WAV: ${path}`);
  let at = 12, format = null;
  while (at + 8 <= file.length) {
    const id = file.toString('ascii', at, at + 4), size = file.readUInt32LE(at + 4);
    if (at + 8 + size > file.length) throw new Error(`cut short: ${path}`);
    if (id === 'fmt ') {
      if (size < 16) throw new Error(`bad format chunk: ${path}`);
      format = { tag: file.readUInt16LE(at + 8), channels: file.readUInt16LE(at + 10), rate: file.readUInt32LE(at + 12), bits: file.readUInt16LE(at + 22) };
    }
    if (id === 'data') {
      if (!format || format.tag !== 1 || format.channels !== 1 || format.rate !== 16_000 || format.bits !== 16) throw new Error(`not 16 kHz mono 16-bit PCM: ${path}`);
      if (size % 2) throw new Error(`half a sample at the end: ${path}`);
      return file.subarray(at + 8, at + 8 + size);
    }
    at += 8 + size + (size & 1);
  }
  throw new Error(`no audio in ${path}`);
}

/** 40 ms chunks (the last one padded with silence). */
export function chunksOf(pcm) {
  const out = [];
  for (let at = 0; at < pcm.length; at += CHUNK_BYTES) {
    const chunk = Buffer.alloc(CHUNK_BYTES);
    pcm.copy(chunk, 0, at, Math.min(pcm.length, at + CHUNK_BYTES));
    out.push(chunk);
  }
  return out;
}

export const levelOfChunk = chunk => levelOf(new Int16Array(chunk.buffer, chunk.byteOffset, chunk.length >> 1));

/** Room noise around -64 dBFS, so the detector sees a room rather than digital silence. */
export function roomNoise(ms, seed = 1) {
  const pcm = Buffer.alloc(Math.round(ms * BYTES_PER_MS));
  let state = seed;
  for (let i = 0; i < pcm.length; i += 2) { state = (state * 1_103_515_245 + 12_345) & 0x7fffffff; pcm.writeInt16LE((state % 41) - 20, i); }
  return pcm;
}

/**
 * Where speech really is, from the level alone: chunks within 30 dB of the loudest (and above -50 dBFS).
 * `end` is the measuring point for latency: the child stopped talking here.
 * @returns {{startMs: number, endMs: number} | null}
 */
export function speechBounds(pcm) {
  const levels = chunksOf(pcm).map(levelOfChunk);
  const peak = Math.max(...levels);
  const floor = Math.max(peak - 30, -50);
  const first = levels.findIndex(level => level > floor);
  if (first < 0 || peak < -50) return null;
  let last = levels.length - 1;
  while (last > first && levels[last] <= floor) last -= 1;
  return { startMs: first * CHUNK_MS, endMs: (last + 1) * CHUNK_MS };
}

/**
 * The sentences the client's detector would send, as byte ranges of `pcm` (each with its preroll), in order.
 * @returns {{from: number, to: number}[]}
 */
export function vadSegments(pcm, detector = new VoiceActivityDetector()) {
  const chunks = chunksOf(pcm), out = [];
  let open = null, quietFrom = 0; // the preroll refills only from chunks after the last sentence ended
  chunks.forEach((chunk, i) => {
    const event = detector.process(levelOfChunk(chunk), CHUNK_MS);
    if (event === 'start') open = Math.max(quietFrom, i - PREROLL_CHUNKS) * CHUNK_BYTES;
    // The chunk that ends the sentence is not sent (audio.mjs `#chunk`), nor kept for the next preroll.
    else if (event === 'end' && open !== null) { out.push({ from: open, to: i * CHUNK_BYTES }); open = null; quietFrom = i + 1; }
  });
  if (open !== null) out.push({ from: open, to: pcm.length });
  return out;
}

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };

/**
 * Everything in a voice lab folder that has a known transcript: prompted recordings, and captured conversation
 * sentences a person labelled. `speaker` is the lab's name for a prompted reader, or `child`/`other` for captured.
 * @returns {{file: string, path: string, source: 'prompted'|'captured', kind: string, speaker: string, role: string, said: string, keywords: string[], before?: string[], after?: string[], prompt?: string, child?: string, checkedBytes?: number}[]}
 */
/**
 * A lab recording that may be read: a regular WAV (not a link) under `<root>/<folder>/`, also once links in the path
 * are resolved. An index or a label naming anything else (../, an absolute path, a link out) is skipped.
 */
function labWav(root, file, folder) {
  if (typeof file !== 'string') return null;
  const base = join(root, folder) + sep, full = resolve(root, file);
  if (!full.startsWith(base) || !full.endsWith('.wav')) return null;
  try {
    if (!lstatSync(full).isFile()) return null;
    if (!realpathSync(full).startsWith(join(realpathSync(root), folder) + sep)) return null;
  } catch { return null; }
  return full;
}

export function labSamples(root) {
  const out = [];
  const index = join(root, 'prompted', 'index.jsonl');
  if (existsSync(index)) {
    const byFile = new Map();
    for (const line of readFileSync(index, 'utf8').split('\n')) { if (line.trim()) try { const row = JSON.parse(line); byFile.set(row.file, row); } catch { /* torn */ } }
    for (const row of byFile.values()) {
      if (!labWav(root, row.file, 'prompted')) continue;
      // The index says what was read; the prompt list fills in what an older index did not record.
      const prompt = PROMPTS.find(p => p.id === row.prompt);
      out.push({ file: row.file, path: join(root, row.file), source: 'prompted', kind: row.kind, speaker: row.speaker, role: row.role,
        prompt: row.prompt, said: row.said ?? prompt?.said ?? '', keywords: row.keywords ?? prompt?.keywords ?? [],
        before: row.before ?? prompt?.before ?? [], after: row.after ?? prompt?.after ?? [] });
    }
  }
  const labels = readJson(join(root, 'labels.json'), {});
  for (const [file, label] of Object.entries(labels)) {
    if (label.skip || !labWav(root, file, 'captured')) continue;
    const child = file.split(/[\\/]/)[1];
    // How much of it the server's voiceprint check used, when it ran (saved by the server since phase 1).
    const { checkedBytes } = readJson(join(root, file.replace(/\.wav$/, '.json')), {});
    out.push({ file, path: join(root, file), source: 'captured', kind: 'captured', speaker: label.speaker, role: label.speaker === 'child' ? 'child' : 'other',
      said: label.said ?? '', keywords: [], child, ...(Number.isInteger(checkedBytes) ? { checkedBytes } : {}) });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/**
 * Writes reports that quote children into <root>/reports, readable by this user only (folder 0700, files 0600), under
 * a new name each run (`wx`: an existing file, perhaps with looser permissions, is never reused).
 * @param {Record<string, string>} files extension → content, e.g. {md: '…', jsonl: '…'}
 * @returns {Record<string, string>} extension → path written
 */
export function writePrivateReport(root, prefix, files) {
  const folder = join(root, 'reports');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const name = `${prefix}-${stamp}-${randomBytes(2).toString('hex')}`;
  const written = {};
  for (const [extension, content] of Object.entries(files)) {
    written[extension] = join(folder, `${name}.${extension}`);
    writeFileSync(written[extension], content, { mode: 0o600, flag: 'wx' });
  }
  return written;
}

/** Whether this module is the script node was asked to run (a path with spaces or Chinese is percent-encoded in the URL). */
export const isMain = meta => Boolean(process.argv[1]) && meta.url === pathToFileURL(resolve(process.argv[1])).href;
