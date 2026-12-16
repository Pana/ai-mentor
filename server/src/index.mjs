import { createGateway } from './gateway.mjs';
import { createApi, FILE_GRACE_MS } from './api.mjs';
import { createHanzi } from './hanzi.mjs';
import { createPoems } from './poems.mjs';
import { createVolcAsr } from './volc-asr.mjs';
import { createVolcTts } from './volc-tts.mjs';
import { createVoiceprint, DEFAULT_THRESHOLD, parseKey } from './voiceprint.mjs';
import { join } from 'node:path';

const model = { apiUrl: process.env.MODEL_API_URL, apiKey: process.env.MODEL_API_KEY, model: process.env.MODEL_NAME,
  jsonMode: process.env.MODEL_JSON_MODE !== 'false' };
// 小熊老师 voiceprint (只听孩子的声音): off unless the speaker model is installed (scripts/fetch-speaker-model.sh) and
// VOICEPRINT_KEY is set. Says why it is off only when one of them was configured.
const voiceprint = await createVoiceprint({ modelPath: process.env.SPEAKER_MODEL || join(process.env.DATA_DIR || './data', 'models', 'speaker-campplus.onnx'),
  key: parseKey(process.env.VOICEPRINT_KEY), threshold: Number(process.env.SPEAKER_THRESHOLD || DEFAULT_THRESHOLD),
  quiet: !process.env.SPEAKER_MODEL && !process.env.VOICEPRINT_KEY });
const api = createApi({ dataDir: process.env.DATA_DIR || './data', bootstrapToken: process.env.PARENT_BOOTSTRAP_TOKEN || '', model, voiceprint });
const asr = createVolcAsr({ apiKey: process.env.VOLC_ASR_API_KEY, resourceId: process.env.VOLC_ASR_RESOURCE_ID,
  url: process.env.VOLC_ASR_URL, streamUrl: process.env.VOLC_ASR_STREAM_URL });
const tts = createVolcTts({ apiKey: process.env.VOLC_TTS_API_KEY || process.env.VOLC_ASR_API_KEY,
  resourceId: process.env.VOLC_TTS_RESOURCE_ID, speaker: process.env.VOLC_TTS_SPEAKER, url: process.env.VOLC_TTS_URL,
  speechRate: Number(process.env.VOLC_TTS_SPEECH_RATE || 0), enableLatexTn: process.env.VOLC_TTS_LATEX_TN === 'true' });
const hanzi = createHanzi({ token: process.env.TUTOR_DEVICE_TOKEN, dataDir: process.env.DATA_DIR || './data',
  model: { ...model, model: process.env.HANZI_MODEL_NAME || model.model, thinking: process.env.HANZI_MODEL_THINKING || 'disabled' }, asr });
// 读诗用同一个火山语音账号，存成 mp3；声音和语速可以和小熊老师分开设，默认读得慢一点。
const poemsTts = createVolcTts({ apiKey: process.env.VOLC_TTS_API_KEY || process.env.VOLC_ASR_API_KEY,
  resourceId: process.env.VOLC_TTS_RESOURCE_ID, speaker: process.env.POEMS_TTS_SPEAKER || process.env.VOLC_TTS_SPEAKER,
  url: process.env.VOLC_TTS_URL, speechRate: Number(process.env.POEMS_TTS_SPEECH_RATE ?? -15), format: 'mp3' });
const poems = createPoems({ token: process.env.TUTOR_DEVICE_TOKEN, dataDir: process.env.DATA_DIR || './data',
  libraryPath: process.env.POEMS_DB || undefined, tts: poemsTts, coverBase: process.env.POEMS_COVER_BASE || '', artBase: process.env.POEMS_ART_BASE || '',
  model: { ...model, model: process.env.POEMS_MODEL_NAME || model.model, thinking: process.env.POEMS_MODEL_THINKING || 'disabled' } });
/**
 * The model that reads the photo a child takes for 小熊老师. Its own vendor (TEACHER_VISION_API_URL + _API_KEY), or the
 * main vendor with MODEL_VISION_NAME, or the main model itself unless MODEL_SUPPORTS_IMAGES=false. The main key is
 * only ever sent to the main vendor's address.
 */
function teacherVision() {
  const env = process.env;
  if (env.TEACHER_VISION_API_URL) return { apiUrl: env.TEACHER_VISION_API_URL, apiKey: env.TEACHER_VISION_API_KEY, model: env.TEACHER_VISION_MODEL,
    thinking: env.TEACHER_VISION_THINKING || 'disabled' };
  const name = env.TEACHER_VISION_MODEL || env.MODEL_VISION_NAME || (env.MODEL_SUPPORTS_IMAGES === 'false' ? '' : model.model);
  return { apiUrl: model.apiUrl, apiKey: model.apiKey, model: name, thinking: env.TEACHER_VISION_THINKING || 'disabled' };
}
let teacherLog = process.env.TEACHER_LOG === '1';
if (teacherLog && process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_TEACHER_LOG !== '1') {
  console.warn('[COMPLIANCE WARNING] TEACHER_LOG=1 is disabled in production to prevent logging children\'s speech. Set ALLOW_PROD_TEACHER_LOG=1 only for short-lived debugging.');
  teacherLog = false;
}
const safetyApi = process.env.SAFETY_API_URL ? { apiUrl: process.env.SAFETY_API_URL, apiKey: process.env.SAFETY_API_KEY || '' } : null;
const server = createGateway({ updateDir: process.env.ANDROID_UPDATE_DIR || (process.env.DATA_DIR || './data') + '/android-updates', token: process.env.TUTOR_DEVICE_TOKEN, ...model,
  visionModel: process.env.MODEL_VISION_NAME || '', imagesSupported: process.env.MODEL_SUPPORTS_IMAGES !== 'false',
  voice: { token: process.env.TUTOR_DEVICE_TOKEN, mock: process.env.VOICE_MOCK === 'true' }, api, hanzi, poems,
  teacher: { asr, tts, model: { apiUrl: model.apiUrl, apiKey: model.apiKey, model: process.env.TEACHER_MODEL_NAME || model.model,
    thinking: process.env.TEACHER_MODEL_THINKING || 'disabled' }, vision: teacherVision(),
    asrEndWindowMs: Number(process.env.VOLC_ASR_END_WINDOW_MS || 800),
    fillerDelayMs: process.env.TEACHER_FILLER_DELAY_MS === undefined ? 1000 : Number(process.env.TEACHER_FILLER_DELAY_MS),
    requireConsent: process.env.REQUIRE_GUARDIAN_CONSENT === '1',
    safetyApi,
    log: teacherLog, voiceprint } });
// Uploads nothing refers to (pictures of a save that failed half way) are removed after FILE_SWEEP_GRACE_HOURS, checked
// a minute after start and then every 6 hours. At least an hour, so a slow save is never cut short.
const graceHours = Number(process.env.FILE_SWEEP_GRACE_HOURS);
const fileGraceMs = Number.isFinite(graceHours) && graceHours > 0 ? Math.max(1, graceHours) * 3600_000 : FILE_GRACE_MS;
const sweepFiles = () => {
  try {
    const { files, bytes } = api.sweepFiles({ graceMs: fileGraceMs });
    if (files) console.log(`Removed ${files} unused uploads (${Math.round(bytes / 1024)} KB)`);
  } catch (error) { console.error('Unused upload cleanup failed:', error.message); }
};
setTimeout(sweepFiles, 60_000).unref();
setInterval(sweepFiles, 6 * 3600_000).unref();
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8787);
server.listen(port, host, () => console.log(`LittleBear gateway listening on ${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  const exit = () => { try { api.close(); hanzi.close(); poems.close(); } catch { /* already closed */ } process.exit(0); };
  server.close(exit);
  // An open voice session (WebSocket) keeps the server from ever closing; give requests a moment, then stop.
  setTimeout(exit, 2000).unref();
});
