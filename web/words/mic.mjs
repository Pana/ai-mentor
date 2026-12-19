// 小熊背单词: the microphone, for 跟读 (play the child's voice back) and the 说单词 question (send it to be recognized).
// Records with the Web Audio API rather than MediaRecorder, so iPad Safari and Android WebViews behave the same.

const AudioContextImpl = window.AudioContext || window.webkitAudioContext;
export const canRecord = () => !!(navigator.mediaDevices?.getUserMedia && AudioContextImpl);

/**
 * Start recording. Resolves once the microphone is open (the first time the browser asks for permission) with
 * `{ stop }`: `stop()` closes the microphone and resolves with `{ samples, rate }` (mono, float). Recording stops by
 * itself after `maxMs`, and `onLevel(0–1)` reports how loud it is, for the button to show it is listening.
 */
export async function record({ maxMs = 4000, onLevel = () => {}, onAutoStop = () => {} } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContextImpl();
  await context.resume();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const silent = context.createGain(); silent.gain.value = 0;
  const chunks = [];
  processor.onaudioprocess = event => {
    const data = new Float32Array(event.inputBuffer.getChannelData(0));
    chunks.push(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    onLevel(Math.min(1, peak * 2));
  };
  source.connect(processor); processor.connect(silent); silent.connect(context.destination);
  let result = null;
  const stop = () => {
    if (result) return result;
    clearTimeout(timer);
    processor.onaudioprocess = null;
    processor.disconnect(); source.disconnect();
    stream.getTracks().forEach(track => track.stop());
    const rate = context.sampleRate;
    context.close().catch(() => {});
    const length = chunks.reduce((sum, c) => sum + c.length, 0);
    const samples = new Float32Array(length);
    let offset = 0;
    for (const c of chunks) { samples.set(c, offset); offset += c.length; }
    result = Promise.resolve({ samples, rate });
    return result;
  };
  const timer = setTimeout(() => { stop(); onAutoStop(); }, maxMs);
  return { stop };
}

/** The recording as 16 kHz 16-bit mono PCM, what speech recognition takes. */
export function pcm16({ samples, rate }, outputRate = 16_000) {
  const ratio = rate / outputRate;
  const output = new Int16Array(Math.max(0, Math.floor(samples.length / ratio)));
  for (let i = 0; i < output.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[Math.min(samples.length - 1, Math.floor(i * ratio))]));
    output[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return output.buffer;
}

/** Whether the recording has a voice in it at all (a peak above a quiet room). */
export const hasVoice = ({ samples }) => samples.some(v => Math.abs(v) > 0.05);

/** Play the recording; resolves when it has finished. */
export function play({ samples, rate }) {
  return new Promise(resolve => {
    if (!samples.length) return resolve();
    const context = new AudioContextImpl();
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel ? buffer.copyToChannel(samples, 0) : buffer.getChannelData(0).set(samples);
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    node.onended = () => { context.close().catch(() => {}); resolve(); };
    context.resume().then(() => node.start()).catch(() => resolve());
  });
}
