// Shared by the replay and voiceprint evaluations: reading the voice lab's WAVs, and cutting them the way the
// client's mic would (web/teacher/vad.mjs and audio.mjs), so the server is sent what a tablet would send.
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join, resolve, sep } from 'node:path';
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

/**
 * A lab metadata file's text: null when it is missing; an error when it is a link, a pipe or anything else that is not
 * a regular file (opened without following links and without waiting, then checked), so nothing outside the lab is read
 * and a pipe cannot hang the evaluation.
 */
function readRegular(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${path}: cannot read (${error.code === 'ELOOP' ? 'a link' : error.code})`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path}: not a regular file`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
const readJson = (path, fallback) => {
  const text = readRegular(path);
  if (text === null) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
};
/** A lab folder (`prompted`, `captured`) must be a real folder inside the lab, not a link to elsewhere. */
const realFolder = (root, folder) => { try { return lstatSync(join(root, folder)).isDirectory(); } catch { return false; } };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : null);

/**
 * A lab file that may be read: a regular file (not a link) under `<root>/<folder>/`, named by a relative path, also
 * once links in the path are resolved. Anything else (../, an absolute path, a link out) gives null.
 */
function labFile(root, file, folder, extension) {
  if (typeof file !== 'string' || isAbsolute(file)) return null;
  const base = join(root, folder) + sep, full = resolve(root, file);
  if (!full.startsWith(base) || !full.endsWith(extension)) return null;
  try {
    if (!lstatSync(full).isFile()) return null;
    if (!realpathSync(full).startsWith(join(realpathSync(root), folder) + sep)) return null;
  } catch { return null; }
  return full;
}

/**
 * Everything in a voice lab folder that has a known transcript: prompted recordings, and captured conversation
 * sentences a person labelled. `speaker` is the lab's name for a prompted reader, or `child`/`other` for captured.
 * `path` is the checked file itself. Entries of the wrong shape are skipped.
 * @returns {{file: string, path: string, source: 'prompted'|'captured', kind: string, speaker: string, role: string, said: string, keywords: string[], before?: string[], after?: string[], prompt?: string, child?: string, checkedBytes?: number, speakerCheck?: 'checked'|'not_reached'|'off'}[]}
 */
export function labSamples(root) {
  const out = [];
  const indexText = realFolder(root, 'prompted') ? readRegular(join(root, 'prompted', 'index.jsonl')) : null;
  if (indexText !== null) {
    const byFile = new Map();
    for (const line of indexText.split('\n')) {
      if (!line.trim()) continue;
      try { const row = JSON.parse(line); if (isObject(row) && typeof row.file === 'string') byFile.set(row.file, row); } catch { /* torn */ }
    }
    for (const row of byFile.values()) {
      const path = labFile(root, row.file, 'prompted', '.wav');
      if (!path) continue;
      // The index says what was read; the prompt list fills in what an older index did not record.
      const prompt = PROMPTS.find(p => p.id === row.prompt);
      out.push({ file: row.file, path, source: 'prompted', kind: String(row.kind ?? prompt?.kind ?? ''), speaker: String(row.speaker ?? ''),
        role: row.role === 'child' ? 'child' : 'adult', prompt: row.prompt,
        said: typeof row.said === 'string' ? row.said : prompt?.said ?? '', keywords: strings(row.keywords) ?? prompt?.keywords ?? [],
        before: strings(row.before) ?? prompt?.before ?? [], after: strings(row.after) ?? prompt?.after ?? [] });
    }
  }
  const labels = readJson(join(root, 'labels.json'), {}); // the lab root itself is what the person named
  for (const [file, label] of Object.entries(isObject(labels) ? labels : {})) {
    if (!isObject(label) || label.skip) continue;
    const path = labFile(root, file, 'captured', '.wav');
    if (!path) continue;
    const child = file.split(/[\\/]/)[1];
    // How much of it the server's voiceprint check used, when it ran (saved by the server since phase 1). Trusted only
    // from a sidecar inside the lab, and only when it is a whole-sample prefix of the audio.
    const sidecar = labFile(root, file.replace(/\.wav$/, '.json'), 'captured', '.json');
    const meta = sidecar ? readJson(sidecar, null) : null;
    const checked = isObject(meta) ? meta.checkedBytes : undefined;
    const audioBytes = statSync(path).size - 44;
    const exact = Number.isInteger(checked) && checked > 0 && checked % 2 === 0 && checked <= audioBytes;
    out.push({ file, path, source: 'captured', kind: 'captured', speaker: label.speaker === 'child' ? 'child' : 'other',
      role: label.speaker === 'child' ? 'child' : 'other', said: typeof label.said === 'string' ? label.said : '', keywords: [], child,
      ...(exact ? { checkedBytes: checked } : {}),
      ...(isObject(meta) && ['checked', 'not_reached', 'off'].includes(meta.speakerCheck) ? { speakerCheck: meta.speakerCheck } : {}) });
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
  // A link (to a folder elsewhere) or a file in its place is never written through or chmodded.
  if (!lstatSync(folder).isDirectory()) throw new Error(`${folder} is not a folder of its own (a link?): move it away first`);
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

/**
 * Text from a label, the recognizer, a file name or an error, shown as itself in a Markdown report: no HTML (an image
 * tag would be fetched by a preview), no Markdown (a link, emphasis, a code span), no table break (| or a new line).
 */
export const plain = value => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/[\\`*_{}[\]()#+!|~]/g, '\\$&')
  .replace(/\s*[\r\n]+\s*/g, ' ');

/** Whether this module is the script node was asked to run (a path with spaces or Chinese is percent-encoded in the URL). */
export const isMain = meta => Boolean(process.argv[1]) && meta.url === pathToFileURL(resolve(process.argv[1])).href;
