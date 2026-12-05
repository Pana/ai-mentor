import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

/**
 * Voiceprint (声纹) for the voice teacher: "is this the child's voice?". A speaker-embedding model turns a stretch of
 * speech into a vector; two stretches of the same voice point the same way (cosine similarity near 1).
 * The model is 3D-Speaker CAM++ (Chinese, 16 kHz), run offline through sherpa-onnx; nothing is sent anywhere.
 * Only the vector is kept (the `voiceprints` table), never the audio it came from.
 *
 * Not in git: the model file (about 28 MB, `SPEAKER_MODEL`) and the native module (`sherpa-onnx-node`, an optional
 * dependency). Without either the server runs as before and parents see that voiceprint is not available.
 */

/** Bytes of PCM16LE 16 kHz mono per second. */
export const PCM_BYTES_PER_SECOND = 32_000;
/** Judge a sentence once this much of it has arrived: shorter audio gives a less certain answer. */
export const CHECK_AFTER_SECONDS = 1.5;
/** Shorter than this (对、嗯、十二) the voice cannot be told reliably: let it through unchecked. */
export const MIN_CHECK_SECONDS = 0.8;
/** One enrollment sentence must have at least this much speech. */
export const ENROLL_MIN_SECONDS = 1.5;
/** At most this much of one enrollment sentence is used. */
export const ENROLL_MAX_SECONDS = 12;
/** How many sentences the child reads to enroll. */
export const ENROLL_SAMPLES = 3;
/** Same voice scores about 0.7–0.9 on 1.5 s of speech; another person usually below 0.4. `SPEAKER_THRESHOLD` overrides. */
export const DEFAULT_THRESHOLD = 0.5;

/** What the child reads aloud to enroll, one sentence at a time (the client shows them; the server does not check the words). */
export const ENROLL_SENTENCES = [
  '小熊老师你好，我是你的好朋友。',
  '今天我要认真学习，遇到不会的题就问你。',
  '春天来了，小草绿了，花儿也开了。'
];

export function cosine(a, b) {
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x && y ? dot / Math.sqrt(x * y) : 0;
}

/** The mean direction of several embeddings (each scaled to length 1 first, so a loud sentence does not dominate). */
export function average(vectors) {
  const out = new Float32Array(vectors[0].length);
  for (const v of vectors) {
    let norm = 0;
    for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < v.length; i++) out[i] += v[i] / norm / vectors.length;
  }
  return out;
}

/**
 * Whether enrollment samples are one voice: each is compared with the mean of the others. Catches a sibling or parent
 * reading one of the sentences, and a sentence drowned in noise. Returns the lowest score.
 */
export function consistency(vectors) {
  let lowest = 1;
  for (let i = 0; i < vectors.length; i++) {
    const others = vectors.filter((_, j) => j !== i);
    lowest = Math.min(lowest, cosine(vectors[i], average(others)));
  }
  return lowest;
}

export const toBlob = vector => new Uint8Array(new Float32Array(vector).buffer);
export function fromBlob(blob) {
  if (!blob || blob.byteLength % 4) return null;
  const copy = new Uint8Array(blob); // aligned copy
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

/** PCM16LE bytes (a Buffer or a list of them) as float samples in [-1, 1]. */
export function pcmToFloat(chunks) {
  const pcm = Array.isArray(chunks) ? Buffer.concat(chunks) : chunks;
  const samples = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return samples;
}

/**
 * The embedding model, or null when it is not installed (no model file, or sherpa-onnx-node missing for this platform).
 * `embed(pcm)` takes PCM16LE 16 kHz mono and returns a Float32Array; it runs on this thread in about 50 ms for 3 s of speech.
 */
export function createVoiceprint({ modelPath, threshold = DEFAULT_THRESHOLD, numThreads = 1, quiet = false } = {}) {
  if (!modelPath || !existsSync(modelPath)) {
    if (modelPath && !quiet) console.log(`Voiceprint off: no speaker model at ${modelPath}`);
    return null;
  }
  let extractor;
  try {
    const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
    extractor = new sherpa.SpeakerEmbeddingExtractor({ model: modelPath, numThreads, debug: 0 });
  } catch (error) {
    if (!quiet) console.error('Voiceprint off: speaker model could not load:', error?.message);
    return null;
  }
  return {
    dim: extractor.dim,
    threshold: Number.isFinite(threshold) && threshold > 0 && threshold < 1 ? threshold : DEFAULT_THRESHOLD,
    embed(pcm) {
      const stream = extractor.createStream();
      stream.acceptWaveform({ sampleRate: 16_000, samples: pcmToFloat(pcm) });
      stream.inputFinished();
      return Float32Array.from(extractor.compute(stream));
    }
  };
}
