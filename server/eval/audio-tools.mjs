// Shared by the replay and voiceprint evaluations: reading the voice lab's WAVs, and cutting them the way the
// client's mic would (web/teacher/vad.mjs and audio.mjs), so the server is sent what a tablet would send.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VoiceActivityDetector, levelOf } from '../../web/teacher/vad.mjs';

export const CHUNK_BYTES = 1280; // 40 ms of 16 kHz PCM16, as the client sends
export const CHUNK_MS = 40;
export const PREROLL_CHUNKS = 8; // audio.mjs: ~320 ms before the detector was sure

/** The PCM16LE samples of a 16 kHz mono 16-bit WAV (the voice lab and the server write these). */
export function readWav(path) {
  const file = readFileSync(path);
  if (file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`not a WAV: ${path}`);
  let at = 12, format = null;
  while (at + 8 <= file.length) {
    const id = file.toString('ascii', at, at + 4), size = file.readUInt32LE(at + 4);
    if (id === 'fmt ') format = { channels: file.readUInt16LE(at + 10), rate: file.readUInt32LE(at + 12), bits: file.readUInt16LE(at + 22) };
    if (id === 'data') {
      if (!format || format.channels !== 1 || format.rate !== 16_000 || format.bits !== 16) throw new Error(`not 16 kHz mono 16-bit: ${path}`);
      return file.subarray(at + 8, Math.min(file.length, at + 8 + size));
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
  const pcm = Buffer.alloc(Math.round(ms * 32));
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
  let open = null;
  chunks.forEach((chunk, i) => {
    const event = detector.process(levelOfChunk(chunk), CHUNK_MS);
    if (event === 'start') open = Math.max(0, i - PREROLL_CHUNKS) * CHUNK_BYTES;
    else if (event === 'end' && open !== null) { out.push({ from: open, to: (i + 1) * CHUNK_BYTES }); open = null; }
  });
  if (open !== null) out.push({ from: open, to: pcm.length });
  return out;
}

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };

/**
 * Everything in a voice lab folder that has a known transcript: prompted recordings, and captured conversation
 * sentences a person labelled. `speaker` is the lab's name for a prompted reader, or `child`/`other` for captured.
 * @returns {{file: string, path: string, source: 'prompted'|'captured', kind: string, speaker: string, role: string, said: string, keywords: string[], child?: string}[]}
 */
export function labSamples(root) {
  const out = [];
  const index = join(root, 'prompted', 'index.jsonl');
  if (existsSync(index)) {
    const byFile = new Map();
    for (const line of readFileSync(index, 'utf8').split('\n')) { if (line.trim()) try { const row = JSON.parse(line); byFile.set(row.file, row); } catch { /* torn */ } }
    for (const row of byFile.values()) {
      if (!existsSync(join(root, row.file))) continue;
      out.push({ file: row.file, path: join(root, row.file), source: 'prompted', kind: row.kind, speaker: row.speaker, role: row.role,
        said: row.said ?? '', keywords: row.keywords ?? [] });
    }
  }
  const labels = readJson(join(root, 'labels.json'), {});
  for (const [file, label] of Object.entries(labels)) {
    if (label.skip || !existsSync(join(root, file))) continue;
    const child = file.split(/[\\/]/)[1];
    out.push({ file, path: join(root, file), source: 'captured', kind: 'captured', speaker: label.speaker, role: label.speaker === 'child' ? 'child' : 'other',
      said: label.said ?? '', keywords: [], child });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
