/**
 * PCM16LE 16 kHz mono helpers for the voice teacher (Phase 2):
 * 1. `activeSpeechBytes`: measures only non-silent speech duration, so a short answer ("对", 0.4 s) padded with 0.8 s
 *    of client-side silence is still recognized as under 0.8 s and exempt from voiceprint filtering.
 * 2. `normalizeLowVolumePcm`: gently boosts quiet child voices before sending to Volcengine streaming ASR, avoiding
 *    empty transcripts observed on quiet (~-13 dBFS or lower) utterances while leaving loud speech and room noise alone.
 */

const FRAME_SAMPLES = 320; // 20 ms at 16 kHz

/** RMS level in dBFS for a slice of Int16 PCM bytes (`offset`..`end`, little-endian). */
export function rmsDbfs(pcm, offset = 0, end = pcm.length) {
  const samples = (end - offset) >> 1;
  if (samples <= 0) return -100;
  let sum = 0;
  for (let i = offset; i + 1 < end; i += 2) {
    const v = pcm.readInt16LE(i) / 32768;
    sum += v * v;
  }
  return 10 * Math.log10(Math.max(sum / samples, 1e-10));
}

/** Peak absolute amplitude in [0, 1] for a PCM16LE buffer. */
export function peakAmplitude(pcm) {
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const v = Math.abs(pcm.readInt16LE(i)) / 32768;
    if (v > peak) peak = v;
  }
  return peak;
}

/**
 * Counts how many bytes across `chunks` contain active speech (20 ms frames whose RMS exceeds `thresholdDbfs`).
 * @param {Buffer | Buffer[]} chunks PCM16LE 16 kHz mono audio
 * @param {{ thresholdDbfs?: number }} [options]
 * @returns {number} active speech bytes
 */
export function activeSpeechBytes(chunks, { thresholdDbfs = -44 } = {}) {
  const pcm = Array.isArray(chunks) ? Buffer.concat(chunks) : chunks;
  if (!pcm?.length) return 0;
  const frameBytes = FRAME_SAMPLES * 2;
  let active = 0;
  for (let offset = 0; offset + 2 <= pcm.length; offset += frameBytes) {
    const end = Math.min(offset + frameBytes, pcm.length);
    if (rmsDbfs(pcm, offset, end) >= thresholdDbfs) active += end - offset;
  }
  return active;
}

/**
 * Gently boosts quiet child speech toward `targetPeakDbfs` without amplifying pure room silence or clipping loud voices.
 * Returns the original buffer unchanged when no boost is needed.
 */
export function normalizeLowVolumePcm(pcm, {
  targetPeakDbfs = -6,
  boostBelowPeakDbfs = -11,
  silenceFloorDbfs = -48,
  maxGain = 3.0
} = {}) {
  if (!Buffer.isBuffer(pcm) || pcm.length < 2) return pcm;
  const rms = rmsDbfs(pcm);
  if (rms < silenceFloorDbfs) return pcm; // pure background silence: do not amplify room hum
  const peak = peakAmplitude(pcm);
  if (peak <= 0) return pcm;
  const peakDbfs = 20 * Math.log10(peak);
  if (peakDbfs >= boostBelowPeakDbfs) return pcm;
  const targetPeak = Math.pow(10, targetPeakDbfs / 20);
  const gain = Math.min(maxGain, targetPeak / peak);
  if (gain <= 1.05) return pcm;
  const out = Buffer.allocUnsafe(pcm.length);
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const scaled = Math.round(pcm.readInt16LE(i) * gain);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, scaled)), i);
  }
  if (pcm.length % 2 === 1) out[pcm.length - 1] = pcm[pcm.length - 1];
  return out;
}
