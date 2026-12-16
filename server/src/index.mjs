import { createGateway } from './gateway.mjs';
import { createApi, FILE_GRACE_MS } from './api.mjs';
import { createHanzi } from './hanzi.mjs';
import { createPoems } from './poems.mjs';
import { createVolcAsr } from './volc-asr.mjs';
import { createVolcTts } from './volc-tts.mjs';
import { createVoiceprint, DEFAULT_THRESHOLD, parseKey, speakerModelPath } from './voiceprint.mjs';
import { createRecordings } from './recordings.mjs';
import { join } from 'node:path';

const model = { apiUrl: process.env.MODEL_API_URL, apiKey: process.env.MODEL_API_KEY, model: process.env.MODEL_NAME,
  jsonMode: process.env.MODEL_JSON_MODE !== 'false' };
// 小熊老师 voiceprint (只听孩子的声音): off unless the speaker model is installed (scripts/fetch-speaker-model.sh) and
// VOICEPRINT_KEY is set. Says why it is off only when one of them was configured.
const voiceprint = await createVoiceprint({ modelPath: speakerModelPath(),
  key: parseKey(process.env.VOICEPRINT_KEY), threshold: Number(process.env.SPEAKER_THRESHOLD || DEFAULT_THRESHOLD),
  quiet: !process.env.SPEAKER_MODEL && !process.env.VOICEPRINT_KEY });
// Saved conversation audio (保存对话录音) for testing: off unless TEACHER_RECORDINGS_DAYS is set, and then only for a
// child whose parent turns it on. Kept that many days in TEACHER_RECORDINGS_DIR (default DATA_DIR/recordings), which
// backups of DATA_DIR should leave out: a deleted recording must not live on in a backup.
const recordings = createRecordings({ dir: process.env.TEACHER_RECORDINGS_DIR || join(process.env.DATA_DIR || './data', 'recordings'),
  days: Number(process.env.TEACHER_RECORDINGS_DAYS || 0),
  // All children together, in GB (default 10): past it no family's new sentences are saved until old ones go.
  ...(Number(process.env.TEACHER_RECORDINGS_MAX_GB) > 0 ? { maxTotalBytes: Number(process.env.TEACHER_RECORDINGS_MAX_GB) * 1024 ** 3 } : {}) });
if (recordings.enabled) console.log(`Teacher recordings: allowed per child, kept ${recordings.days} days`);
const api = createApi({ dataDir: process.env.DATA_DIR || './data', bootstrapToken: process.env.PARENT_BOOTSTRAP_TOKEN || '', model, voiceprint, recordings });
// Child deletions a stopped server left half done: finished, or undone if the database says the child is still there.
recordings.recover(api.childExists).catch(error => console.error('Teacher recording recovery failed:', error.message));
const asr = createVolcAsr({ apiKey: process.env.VOLC_ASR_API_KEY, resourceId: process.env.VOLC_ASR_RESOURCE_ID,
  url: process.env.VOLC_ASR_URL, streamUrl: process.env.VOLC_ASR_STREAM_URL });
const tts = createVolcTts({ apiKey: process.env.VOLC_TTS_API_KEY || process.env.VOLC_ASR_API_KEY,
  resourceId: process.env.VOLC_TTS_RESOURCE_ID, speaker: process.env.VOLC_TTS_SPEAKER, url: process.env.VOLC_TTS_URL,
  speechRate: Number(process.env.VOLC_TTS_SPEECH_RATE || 0) });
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
const server = createGateway({ updateDir: process.env.ANDROID_UPDATE_DIR || (process.env.DATA_DIR || './data') + '/android-updates', token: process.env.TUTOR_DEVICE_TOKEN, ...model,
  visionModel: process.env.MODEL_VISION_NAME || '', imagesSupported: process.env.MODEL_SUPPORTS_IMAGES !== 'false',
  voice: { token: process.env.TUTOR_DEVICE_TOKEN, mock: process.env.VOICE_MOCK === 'true' }, api, hanzi, poems,
  teacher: { asr, tts, model: { apiUrl: model.apiUrl, apiKey: model.apiKey, model: process.env.TEACHER_MODEL_NAME || model.model,
    thinking: process.env.TEACHER_MODEL_THINKING || 'disabled' }, vision: teacherVision(), log: process.env.TEACHER_LOG === '1', voiceprint } });
// Uploads nothing refers to (pictures of a save that failed half way) are removed after FILE_SWEEP_GRACE_HOURS, checked
// a minute after start and then every 6 hours. At least an hour, so a slow save is never cut short.
const graceHours = Number(process.env.FILE_SWEEP_GRACE_HOURS);
const fileGraceMs = Number.isFinite(graceHours) && graceHours > 0 ? Math.max(1, graceHours) * 3600_000 : FILE_GRACE_MS;
const sweepFiles = async () => {
  try {
    const { files, bytes } = api.sweepFiles({ graceMs: fileGraceMs });
    if (files) console.log(`Removed ${files} unused uploads (${Math.round(bytes / 1024)} KB)`);
  } catch (error) { console.error('Unused upload cleanup failed:', error.message); }
  try {
    const { files, bytes } = await recordings.sweep();
    if (files) console.log(`Removed ${files} old teacher recording files (${Math.round(bytes / 1024)} KB)`);
  } catch (error) { console.error('Teacher recording cleanup failed:', error.message); }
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
