import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

/**
 * Voiceprint (声纹) for the voice teacher: "is this the child's voice?". A speaker-embedding model turns a stretch of
 * speech into a vector; two stretches of the same voice point the same way (cosine similarity near 1).
 * The model is 3D-Speaker CAM++ (Chinese, 16 kHz), run offline through sherpa-onnx on a worker thread (each sentence
 * takes about 50 ms of CPU, which must not stall the other connections); nothing is sent anywhere.
 *
 * Only the vector is kept (the `voiceprints` table), never the audio it came from, and it is kept encrypted
 * (AES-256-GCM, bound to the child's id) with `VOICEPRINT_KEY`. That key lives in the server's environment, not in
 * DATA_DIR, so a copy of the database or its backups does not expose a child's voice. A voiceprint that does not open
 * with the current key (the key was changed) counts as not enrolled: rotating the key means each child reads the three
 * sentences again.
 *
 * Not in git: the model file (about 28 MB, `SPEAKER_MODEL`) and the native module (`sherpa-onnx-node`, an optional
 * dependency). Without either, or without the key, the server runs as before and parents see voiceprint is not available.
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
/**
 * Where the server finds the speaker model; the voiceprint curve uses the same.
 * @param {NodeJS.ProcessEnv} [env=process.env] where `SPEAKER_MODEL` and `DATA_DIR` are read from
 * @returns {string} `SPEAKER_MODEL`, else `<DATA_DIR or ./data>/models/speaker-campplus.onnx`
 */
export const speakerModelPath = (env = process.env) => env.SPEAKER_MODEL || join(env.DATA_DIR || './data', 'models', 'speaker-campplus.onnx');

/** What the child reads aloud to enroll, one sentence at a time (the client shows them; the server does not check the words). */
export const ENROLL_SENTENCES = [
  '小熊老师你好，我是你的好朋友。',
  '今天我要认真学习，遇到不会的题就问你。',
  '春天来了，小草绿了，花儿也开了。'
];

/**
 * How alike two embeddings are.
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b the same length as `a`
 * @returns {number} cosine similarity in [-1, 1]; 0 when either vector is all zeros
 */
export function cosine(a, b) {
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x && y ? dot / Math.sqrt(x * y) : 0;
}

/**
 * The mean direction of several embeddings, each scaled to length 1 first so a loud sentence does not dominate.
 * @param {ArrayLike<number>[]} vectors at least one, all the same length
 * @returns {Float32Array} the mean of the unit vectors
 */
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
 * reading one of the sentences, and a sentence drowned in noise.
 * @param {ArrayLike<number>[]} vectors at least two embeddings
 * @returns {number} the lowest of those similarities
 */
export function consistency(vectors) {
  let lowest = 1;
  for (let i = 0; i < vectors.length; i++) {
    const others = vectors.filter((_, j) => j !== i);
    lowest = Math.min(lowest, cosine(vectors[i], average(others)));
  }
  return lowest;
}

/**
 * PCM16LE audio as float samples.
 * @param {Buffer | Buffer[]} chunks the audio, or its pieces in order
 * @returns {Float32Array} samples in [-1, 1]
 */
export function pcmToFloat(chunks) {
  const pcm = Array.isArray(chunks) ? Buffer.concat(chunks) : chunks;
  const samples = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return samples;
}

/**
 * The voiceprint key from the environment: 32 bytes as 64 hex digits or base64.
 * @param {string | undefined} text the `VOICEPRINT_KEY` value
 * @returns {Buffer | null} the key, or null when missing or not 32 bytes
 */
export function parseKey(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  return key.length === 32 ? key : null;
}

const SEALED_VERSION = 1;

/**
 * Encryption of stored voiceprints: AES-256-GCM, with the child's id as associated data so a row cannot be moved to
 * another child. Stored as version byte, 12-byte IV, 16-byte tag, then the encrypted Float32 vector.
 * @param {Buffer} key 32 bytes
 * @returns {{seal: (vector: ArrayLike<number>, childId: string) => Buffer, open: (blob: Uint8Array | null, childId: string) => Float32Array | null}}
 *   `open` returns null for a missing, damaged or foreign blob (another key, another child)
 */
export function voiceprintCipher(key) {
  if (key?.length !== 32) throw new Error('voiceprint key must be 32 bytes');
  return {
    seal(vector, childId) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(String(childId)));
      const plain = Buffer.from(new Float32Array(vector).buffer);
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([Buffer.from([SEALED_VERSION]), iv, cipher.getAuthTag(), body]);
    },
    open(blob, childId) {
      if (!blob || blob.length < 29 || blob[0] !== SEALED_VERSION || (blob.length - 29) % 4) return null;
      const bytes = Buffer.from(blob);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(1, 13));
        decipher.setAAD(Buffer.from(String(childId)));
        decipher.setAuthTag(bytes.subarray(13, 29));
        const plain = Buffer.concat([decipher.update(bytes.subarray(29)), decipher.final()]);
        return new Float32Array(plain.buffer, plain.byteOffset, plain.length / 4).slice();
      } catch { return null; }
    }
  };
}

/**
 * The voiceprint engine, or null when it cannot run here: no model file, no `sherpa-onnx-node` for this platform, or
 * no valid `VOICEPRINT_KEY`. The model is loaded on a worker thread before this resolves.
 * @param {object} options
 * @param {string} [options.modelPath] the CAM++ ONNX file
 * @param {Buffer | null} [options.key] from `parseKey`; required, it encrypts the stored voiceprints
 * @param {number} [options.threshold] similarity a voice needs to count as the child's, 0–1
 * @param {number} [options.numThreads] ONNX threads on the worker
 * @param {boolean} [options.quiet] do not log why it is off
 * @returns {Promise<null | {dim: number, threshold: number, embed: (pcm: Buffer | Buffer[]) => Promise<Float32Array>,
 *   seal: (vector: ArrayLike<number>, childId: string) => Buffer, open: (blob: Uint8Array | null, childId: string) => Float32Array | null,
 *   close: () => Promise<void>}>}
 *   `embed` takes PCM16LE 16 kHz mono and rejects if the worker failed; `seal`/`open` encrypt for storage
 */
export async function createVoiceprint({ modelPath, key = null, threshold = DEFAULT_THRESHOLD, numThreads = 1, quiet = false } = {}) {
  const off = reason => { if (!quiet) console.log(`Voiceprint off: ${reason}`); return null; };
  if (!modelPath || !existsSync(modelPath)) return off(`no speaker model at ${modelPath}`);
  if (!key) return off('VOICEPRINT_KEY is missing or not 32 bytes');
  try { createRequire(import.meta.url).resolve('sherpa-onnx-node'); } catch { return off('sherpa-onnx-node is not installed'); }

  // Kept referenced while the model loads: before the HTTP server listens it may be the only thing keeping Node alive.
  const worker = new Worker(new URL('./voiceprint-worker.mjs', import.meta.url), { workerData: { modelPath, numThreads } });
  const pending = new Map();
  let nextId = 1, broken = null;
  const fail = error => {
    broken ??= error;
    for (const { reject } of pending.values()) reject(broken);
    pending.clear();
  };
  let dim;
  try {
    dim = await new Promise((resolve, reject) => {
      worker.once('message', message => (message.ready ? resolve(message.dim) : reject(new Error(message.error))));
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`worker exited (${code})`)));
    });
  } catch (error) {
    await worker.terminate().catch(() => {});
    if (!quiet) console.error('Voiceprint off: speaker model could not load:', error?.message);
    return null;
  }
  worker.unref(); // loaded: an idle worker must not keep the process from exiting
  worker.on('message', ({ id, vector, error }) => {
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (error) call.reject(new Error(error)); else call.resolve(new Float32Array(vector));
  });
  worker.on('error', error => { console.error('voiceprint worker error', error?.message); fail(error); });
  worker.on('exit', code => fail(new Error(`voiceprint worker exited (${code})`)));

  return {
    dim,
    threshold: Number.isFinite(threshold) && threshold > 0 && threshold < 1 ? threshold : DEFAULT_THRESHOLD,
    ...voiceprintCipher(key),
    embed(pcm) {
      if (broken) return Promise.reject(broken);
      const bytes = Array.isArray(pcm) ? Buffer.concat(pcm) : Buffer.from(pcm);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        // A fresh copy owns its memory, so it can be handed over without copying again.
        const own = new Uint8Array(bytes).buffer;
        worker.postMessage({ id, pcm: own }, [own]);
      });
    },
    close: () => worker.terminate().then(() => {})
  };
}
