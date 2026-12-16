import { randomUUID } from 'node:crypto';
import { acceptWebSocket } from './websocket.mjs';
import { Board, describeLearner, extractHotwords, noPhotoPrompt, normalizeSegment, photoPrompt, segmentLine, teacherPrompt } from './board.mjs';
import { activeSpeechBytes } from './audio-utils.mjs';
import { createFillerBank } from './filler.mjs';
import { prepareForTts, stripTtsTags } from './tts-text.mjs';
import { isPhoto, lookAt } from './look.mjs';
import { ALERT_KINDS, checkExternalSafety, riskInChild, safeSegment, unsafeSpeech } from './safety.mjs';
import { answerGuard } from './answers.mjs';
import { checkAnswer, REVEAL_AFTER, skillById, skillsPrompt, tally, toldNumbers, verdictText } from './skills/index.mjs';
import { wrongClaims } from './verify.mjs';
import { writeMemory } from './memory.mjs';
import { average, CHECK_AFTER_SECONDS, consistency, cosine, ENROLL_MAX_SECONDS, ENROLL_MIN_SECONDS, ENROLL_SAMPLES,
  ENROLL_SENTENCES, MIN_CHECK_SECONDS, PCM_BYTES_PER_SECOND } from './voiceprint.mjs';

export const TEACHER_PATH = '/v1/teacher';
const PROTOCOL = 'littlebear.teacher.v1';
const tokenProtocol = /^littlebear\.token\.([A-Za-z0-9_-]{24,128})$/;

/**
 * The upgrade request with its credential in the Authorization header. Browsers cannot set headers on a
 * WebSocket, so the page offers the subprotocols `littlebear.teacher.v1, littlebear.token.<device token>`.
 */
function credentials(req) {
  const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(value => value.trim());
  const selected = offered.includes(PROTOCOL) ? PROTOCOL : undefined;
  if (req.headers.authorization) return { request: req, selected };
  const token = offered.map(value => tokenProtocol.exec(value)?.[1]).find(Boolean);
  return { request: { headers: { authorization: token ? `Bearer ${token}` : '' } }, selected };
}
const turnOf = event => (Number.isSafeInteger(event?.turn) ? event.turn : undefined);
const maxText = 1_000;
const maxHistory = 16;

/**
 * Voice teacher session (`littlebear.teacher.v1`), authenticated with a phase-1 device credential.
 *
 * Client → server: `session.start {childId, capabilities?}` (`["photo"]`: it can take a photo when the teacher asks); binary PCM16LE 16 kHz mono while the child speaks, then
 * `input.audio.end {turn}` (or `input.audio.cancel`); `input.text {text, turn}`; `response.cancel {response}` to
 * barge in; `input.image {image, turn}` (a base64 JPEG) after a `photo` segment. `turn` is the client's own counter, echoed on the transcript and `response.start`, so a client can
 * drop a reply to a sentence it has since moved on from; `response` limits a cancel to that reply.
 * A reply is generated much faster than it is spoken, so a cancel also says how many segments had started
 * playing (`played`): the history then keeps only what the child heard, and the board goes back to what they saw.
 * Server → client: `session.ready`, `input.transcript.partial|final|empty`, `input.speech_end` (the recognizer heard the
 * sentence end; the client then sends `input.audio.end` as if its own detector had), `response.start`, then per segment
 * `segment {index, speech, board, await, end?}` (`end`: the child said goodbye; the client closes the conversation
 * once this segment has been heard; `photo`: once it has been heard the client takes a photo and sends `input.image`, which a
 * vision model reads to text for the teacher, see look.mjs), binary audio frames (4-byte header: uint16 response, uint16 segment,
 * then PCM16LE at `audio.output.sample_rate`) and `segment.audio.done`, finally `response.done`.
 * The client applies a segment's board ops when that segment starts playing, so drawing follows the voice.
 * Before a segment is sent its words are checked (safety.mjs); one that breaks a rule is replaced and the reply stops.
 * When the child may be at risk (the model's `alert`, or the child's own words) the parent is alerted.
 * A segment may ask a question a skill can check (`ask`, skills/index.mjs): the child's next answer is checked by the
 * program, recorded in the mistake book, and the verdict is told to the model with the child's words.
 * When the connection closes, the teacher's memory of the child (profile, knowledge points, a summary of this
 * conversation) is updated from what was said (memory.mjs); the conversation itself is never stored.
 *
 * Voiceprint (声纹, voiceprint.mjs), when the server has the speaker model: `session.ready.voiceprint` is
 * `{enabled, enrolled}` (null without the model). `enabled` is the parent's switch. Enabled but not enrolled: the client
 * sends `voiceprint.enroll.start`, gets `voiceprint.enroll.ready {sentences, needed}`, and the child reads each sentence;
 * each is sent like speech (binary, then `input.audio.end`, or `input.audio.cancel`) and answered with
 * `voiceprint.enroll.sample {ok, count, needed, reason?}` (`short`). After the last one, `voiceprint.enroll.done`, or
 * `voiceprint.enroll.failed {reason}` (`inconsistent`: not one voice, start again; `off`: a parent turned it off).
 * `voiceprint.enroll.cancel` leaves enrollment. Enabled and enrolled: once a sentence has 1.5 s of audio its voice is
 * compared with the child's; partial transcripts wait for that. Another voice gets `input.rejected {reason: "speaker"}`
 * (the client drops the sentence with `input.audio.cancel`, as for noise) and the rest of it is ignored; a sentence
 * that ends first is checked at `input.audio.end` and answered `input.transcript.empty`. Under 0.8 s is not checked.
 * The parent's setting is read again before every sentence, so switching it off works during a conversation.
 *
 * @param {import('node:http').Server} server the gateway's HTTP server; the teacher answers its WebSocket upgrades on `TEACHER_PATH`
 * @param {object} options
 * @param {object} options.api the family API (api.mjs `createApi`): device credentials, learner context, memory, voiceprints
 * @param {{apiUrl?: string, apiKey?: string, model?: string, thinking?: string}} [options.model] the teacher's chat model
 * @param {{apiUrl?: string, apiKey?: string, model?: string}} [options.vision] the model that reads the child's photos
 * @param {object | null} [options.asr] streaming speech recognition (volc-asr.mjs); null: typing only
 * @param {object | null} [options.tts] speech synthesis (volc-tts.mjs); null: captions only
 * @param {boolean} [options.mock] without a model, answer with a fixed demonstration
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.idleMs] close a session after this long without input
 * @param {boolean} [options.log] `TEACHER_LOG`: trace what was heard and said
 * @param {object | null} [options.voiceprint] the voiceprint engine (voiceprint.mjs `createVoiceprint`), or null
 * @returns {void} sessions are handled on the server's `upgrade` events
 */
export function attachTeacher(server, { api, model = {}, vision = {}, asr = null, tts = null, mock = false, fetchImpl = fetch,
  idleMs = 600_000, log = false, voiceprint = null, asrEndWindowMs = 800, fillerDelayMs = 1000, resumeTtlMs = 180_000,
  fillers = null, requireConsent = false, safetyApi = null, timing = record => console.log(timingLine(record)) } = {}) {
  /** Development trace (`TEACHER_LOG=1`): what was heard, said and drawn. Off by default: it prints the child's words. */
  const trace = log ? (...parts) => console.log('[teacher]', ...parts) : () => {};
  const fillerBank = fillers ?? (tts && fillerDelayMs > 0 ? createFillerBank(tts) : null);
  /** Short-lived snapshots of unexpectedly dropped sessions, so a client reconnecting after a Wi-Fi blip carries on. */
  const resumable = new Map();
  server.on('close', () => { for (const entry of resumable.values()) clearTimeout(entry.timer); resumable.clear(); });
  /**
   * One record per turn of how long each step took (see timingLine). Always on: it holds numbers only, never words.
   * A clock starts when the server has the child's whole turn (`input.audio.end`, `input.text` or `input.image`).
   */
  const turnClock = (kind, at = Date.now()) => ({ kind, at, retries: 0, ttsErrors: 0, segments: 0 });
  const report = (clock, result) => {
    if (!timing || clock.reported) return;
    clock.reported = true;
    const { at, reported, ...record } = clock;
    try { timing({ ...record, total: Date.now() - at, result }); } catch (error) { console.error('teacher timing error', error?.message); }
  };
  const modelReady = Boolean(model.apiUrl && model.apiKey && model.model);
  const visionReady = Boolean(vision.apiUrl && vision.apiKey && vision.model);
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== TEACHER_PATH) return;
    const { request, selected } = credentials(req);
    const ctx = api?.deviceFor(request);
    if (!ctx) { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }

    // Elements a skill decorates (the times table's marks) get the child's practice record when they are placed.
    let marks = null;
    const decorate = el => {
      const skill = skillById(el.type);
      if (!skill?.marks || !learner || !api?.practiceByPoint) return el;
      marks ??= skill.marks(api.practiceByPoint(learner.child.id, skill.id));
      return { ...el, marks };
    };
    const sessionID = randomUUID(), board = new Board({ decorate }), history = [];
    let learner = null, closed = false, generation = 0, controller = null, utterance = null, inputTimes = [], idleTimer;
    let connection = null, canPhoto = false, endedCleanly = false, silentNudges = 0;
    let sessionStartMs = 0, compliance = null, restReminded = false;
    // Voiceprint: whether a parent turned it on, the child's stored voice, the voice to compare with (stored and on),
    // and enrollment in progress (`{embeddings, chunks, bytes, queue, waiting}`: the sentences read so far, the audio of
    // the one being read, the sentences still being turned into embeddings and how many of those there are).
    let voiceprintOn = false, enrolled = null, speaker = null, enrolling = null;
    // The question the last reply waits on (`ask` of a segment the child heard): {ask, response, index}.
    let pending = null;
    // Misses in a row in each skill's practice (skills/index.mjs `tally`): the answer is told after REVEAL_AFTER.
    const misses = new Map();
    const touch = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => connection?.close(true, 1000, 'idle'), idleMs); };
    const send = value => { if (!closed) connection?.sendJSON(value); };

    const cancelResponse = () => { generation += 1; controller?.abort(); controller = null; };
    // Per reply: each segment as the model wrote it (words and drawing) and the board after it, so an interrupted
    // reply can be cut back. The history keeps the drawing too: a history of words alone teaches the model to stop drawing.
    const records = new Map();
    let latest = null;
    const said = record => {
      if (record.played === null) return record.lines.join('\n') || '（没有说完）';
      const heard = record.lines.slice(0, record.played).join('\n');
      return heard ? `${heard}\n（说到这里被孩子打断了）` : '（还没开口就被孩子打断了）';
    };
    function cutBack(record, played) {
      record.played = Math.min(played, record.spoken.length);
      if (record.entry) record.entry.content = said(record);
      if (record === latest) board.elements = structuredClone(record.played ? record.boards[record.played - 1] : record.before);
    }
    const dropUtterance = () => { if (utterance) { utterance.dropped = true; utterance.stream?.abort(); } utterance = null; };

    /**
     * The parent's voiceprint setting as it is now: read again before each sentence and each enrollment, so turning it
     * off or forgetting the voice in the parent app takes effect during an open conversation.
     */
    function refreshVoiceprint() {
      if (!voiceprint || !api?.voiceprintFor || !learner) return;
      const saved = api.voiceprintFor(learner.child.id);
      voiceprintOn = saved.enabled;
      enrolled = saved.embedding?.length === voiceprint.dim ? saved.embedding : null; // another model: enroll again
      speaker = voiceprintOn ? enrolled : null;
    }

    /**
     * While the voice is not yet known, the sentence's audio waits here (`current.waiting`) and the recognition service
     * gets none of it: another person's words never leave the server. Once the voice is the child's, it all goes on.
     */
    function release(current) {
      for (const chunk of current.waiting) current.stream.write(chunk);
      current.waiting = null;
    }

    /**
     * Whether the sentence being heard is the child's voice (`current.waiting`, the audio so far), judged once per
     * sentence on the model's worker thread. Another voice is dropped like noise: recognition stops and, if the
     * sentence is still going, the client is told (`input.rejected`). Fails open: if the model errs, the sentence is heard.
     * @returns {Promise<boolean>} whether it is the child's voice (the same promise on every call for one sentence)
     */
    function checkSpeaker(current) {
      if (current.verdict) return current.verdict;
      const chunks = current.waiting.slice(), reference = speaker, seconds = current.bytes / PCM_BYTES_PER_SECOND;
      current.verdict = (async () => {
        let score = 1;
        try { score = cosine(await voiceprint.embed(chunks), reference); } catch (error) { console.error('teacher voiceprint error', error?.message); }
        const ok = score >= voiceprint.threshold;
        trace(`声纹 ${score.toFixed(2)}（${seconds.toFixed(1)} 秒）${ok ? '是孩子' : '不是孩子的声音，不听'}`);
        if (closed || current.dropped) return ok;
        if (ok) { release(current); return true; }
        current.rejected = true;
        current.waiting = null;
        current.stream.abort();
        if (!current.ended) send({ type: 'input.rejected', reason: 'speaker' });
        return false;
      })();
      return current.verdict;
    }

    /**
     * One enrollment sentence has been read (`input.audio.end` while enrolling). Sentences are handled one after
     * another, in the order read; a result that arrives after the child skipped or a new enrollment began is dropped.
     */
    function enrollSentence() {
      const run = enrolling, { chunks, bytes } = run;
      run.chunks = []; run.bytes = 0;
      // At most the sentences still needed wait their turn; more is a client misbehaving, not a child reading.
      if (run.waiting >= ENROLL_SAMPLES) return undefined;
      run.waiting += 1;
      run.queue = run.queue.then(async () => {
        run.waiting -= 1;
        const sample = (ok, reason) => send({ type: 'voiceprint.enroll.sample', ok, count: run.embeddings.length,
          needed: ENROLL_SAMPLES, ...(reason ? { reason } : {}) });
        if (enrolling !== run) return;
        if (bytes < ENROLL_MIN_SECONDS * PCM_BYTES_PER_SECOND) return sample(false, 'short');
        let vector;
        try { vector = await voiceprint.embed(chunks); }
        catch (error) { console.error('teacher voiceprint error', error?.message); return enrolling === run && sample(false, 'error'); }
        if (enrolling !== run || closed) return;
        run.embeddings.push(vector);
        sample(true);
        if (run.embeddings.length < ENROLL_SAMPLES) return;
        const embeddings = run.embeddings, agree = consistency(embeddings);
        trace(`声纹录入：三句一致度 ${agree.toFixed(2)}`);
        if (agree < voiceprint.threshold) { run.embeddings = []; return send({ type: 'voiceprint.enroll.failed', reason: 'inconsistent' }); }
        enrolling = null;
        if (!api.saveVoiceprint(ctx.familyId, learner.child.id, average(embeddings))) {
          voiceprintOn = false;
          return send({ type: 'voiceprint.enroll.failed', reason: 'off' });
        }
        refreshVoiceprint();
        send({ type: 'voiceprint.enroll.done' });
      });
    }

    // What was said this session, as the child heard it; kept in memory only, for the memory written when it ends.
    const turns = [];
    let startedAt = null;
    /** After the conversation: update the teacher's memory of this child (memory.mjs). The conversation itself is not stored. */
    async function remember() {
      if (!learner || !modelReady || !api?.saveTeacherMemory || turns.length < 2) return;
      const heard = turns.map(({ child, record }) => ({ child,
        teacher: (record.played === null ? record.spoken : record.spoken.slice(0, record.played)).join('') }));
      try {
        const update = await writeMemory({ model, fetchImpl, learner, turns: heard });
        const worth = update && (update.profile || update.points.length || update.session);
        if (worth) api.saveTeacherMemory(ctx.familyId, learner.child.id, update, { startedAt, turns: heard.length });
        trace(worth ? `记下了：${JSON.stringify(update)}` : '这次没有要记的');
      } catch (error) { console.error('teacher memory error', error?.message); }
    }

    /** The photo as a message for the teacher: what is on it, or why the teacher cannot tell. */
    async function photoMessage(image, signal) {
      if (!visionReady) return '（孩子拍了照片，但是服务器还没有配置看图的模型，你看不到照片。）告诉孩子照片收到了，但你现在还看不了照片，请孩子把题念给你听。';
      const started = Date.now();
      try {
        const reading = await lookAt({ vision, image, fetchImpl, signal });
        trace(`看照片 ${((Date.now() - started) / 1000).toFixed(1)} 秒：\n${reading}`);
        return `（孩子拍了照片）照片上的内容：\n${reading}`;
      } catch (error) {
        if (signal.aborted) throw error;
        console.error('teacher vision error', error?.message);
        return '（孩子拍了照片，但是这次没能看清。）请孩子再拍一张，或者把题念给你听。';
      }
    }

    /** The parent's phone hears about it: once per kind of risk every 10 minutes of a conversation. */
    const alerted = new Map();
    function alertParent(kind, words) {
      if (!ALERT_KINDS.includes(kind) || Date.now() - (alerted.get(kind) ?? 0) < 600_000) return;
      alerted.set(kind, Date.now());
      console.warn('teacher alert', kind);
      trace(`⚠️ 通知家长：${kind} ${JSON.stringify(words)}`);
      try { api?.saveTeacherAlert?.(ctx.familyId, learner.child.id, kind, String(words).slice(0, 300)); }
      catch (error) { console.error('teacher alert error', error?.message); }
    }

    /** A reply to what the child said (`text`), or to the photo they took (`image`). */
    async function respond(text, turn, { image, clock = turnClock(image ? 'photo' : 'text') } = {}) {
      inputTimes = inputTimes.filter(time => Date.now() - time < 60_000);
      if (inputTimes.length >= 20) { report(clock, 'rate_limited'); return send({ type: 'error', code: 'rate_limited', turn }); }
      inputTimes.push(Date.now());
      cancelResponse();
      const response = generation, abort = new AbortController(), signal = abort.signal;
      controller = abort;
      const stale = () => closed || signal.aborted || response !== generation;
      send({ type: 'response.start', response, turn });
      if (compliance && sessionStartMs) {
        const elapsedSec = Math.floor((Date.now() - sessionStartMs) / 1000);
        if (compliance.usedSecondsToday + elapsedSec >= compliance.dailyLimitMinutes * 60) {
          endedCleanly = true;
          const bye = { speech: `今天和小熊已经学满 ${compliance.dailyLimitMinutes} 分钟啦，保护眼睛休息一下，明天再一起学哦，再见！`, board: [], await: false, end: true };
          send({ type: 'segment', response, index: 0, ...bye });
          let audio = false;
          if (tts) {
            try {
              for await (const chunk of tts.synthesize(bye.speech, { signal })) {
                if (stale()) return;
                const header = Buffer.alloc(4);
                header.writeUInt16BE(response & 0xffff, 0); header.writeUInt16BE(0, 2);
                connection.sendBinary(Buffer.concat([header, chunk]));
                audio = true;
              }
            } catch (error) { console.error('teacher limit tts error', error?.message); }
          }
          send({ type: 'segment.audio.done', response, index: 0, audio });
          send({ type: 'response.done', response });
          report(clock, 'daily_limit');
          return;
        }
      }
      const record = { spoken: [], lines: [], boards: [], before: structuredClone(board.elements), played: null, entry: null };
      records.set(response, record);
      for (const id of records.keys()) if (records.size > 4) records.delete(id);
      latest = record;
      let index = 0;
      // The answer to the question the bear asked, checked by its skill before the model hears it.
      const asked = pending?.ask; pending = null;
      let verdict = '', refresh = [], allow = [], stuck = false;
      if (image) text = '（孩子拍了照片）';
      else {
        const risk = riskInChild(text); if (risk) alertParent(risk, text);
        if (safetyApi?.apiUrl && !risk) {
          const ext = await checkExternalSafety(text, { ...safetyApi, role: 'user', fetchImpl, signal });
          if (ext.risk) alertParent(ext.risk, text);
        }
        const result = asked ? checkAnswer(asked, text) : null;
        if (result?.answered) {
          const count = tally(misses, result);
          verdict = verdictText(result, count);
          if (count >= REVEAL_AFTER) allow = toldNumbers(result); else stuck = !result.correct;
          trace(`  核对：${verdict}`);
          try {
            if (api?.recordPractice?.(ctx.familyId, learner.child.id, result)) {
              marks = null;
              refresh = board.elements.filter(el => skillById(el.type)?.marks).map(el => board.refresh(el.id)).filter(Boolean);
            }
          } catch (error) { console.error('teacher practice error', error?.message); }
        }
      }
      let result = null;
      let fillerTimer = null;
      let firstSent = false;
      const clearFiller = () => { if (fillerTimer) { clearTimeout(fillerTimer); fillerTimer = null; } };
      const playFiller = async kind => {
        if (!fillerBank || stale() || firstSent) return;
        const chosen = await fillerBank.next(kind);
        if (!chosen?.speech || stale() || firstSent) return;
        send({ type: 'filler', response, speech: chosen.speech });
        if (chosen.pcm?.length && !stale() && !firstSent) {
          const header = Buffer.alloc(4);
          header.writeUInt16BE(response & 0xffff, 0); header.writeUInt16BE(0xffff, 2);
          connection.sendBinary(Buffer.concat([header, chosen.pcm]));
          clock.filler = true;
        }
      };
      try {
        if (image && (modelReady || mock)) {
          if (fillerBank) playFiller('photo');
          const looking = Date.now();
          text = await photoMessage(image, signal);
          clock.vision = Date.now() - looking;
          if (stale()) return;
        }
        // Built after the photo is read: its text is the child's paper, with the problems on it.
        const guard = answerGuard({ history, board, child: text, ask: asked, allow, stuck });
        const source = modelReady ? modelSegments(text, signal, { photo: Boolean(image), verdict, guard, clock }) : mock ? mockSegments(text) : null;
        if (!source) { result = 'model_not_configured'; return send({ type: 'error', code: 'teacher_model_not_configured' }); }
        if (!image && fillerBank && fillerDelayMs > 0) {
          fillerTimer = setTimeout(() => { playFiller('think'); }, fillerDelayMs);
          fillerTimer.unref?.();
        }
        const asking = Date.now();
        for await (const item of source) {
          clearFiller();
          if (stale()) return;
          clock.model ??= Date.now() - asking;
          let raw = item, last = false;
          if (typeof raw?.speech === 'string') raw = { ...raw, speech: stripTtsTags(raw.speech) };
          if (ALERT_KINDS.includes(raw?.alert)) alertParent(raw.alert, text);
          const candidateText = `${raw?.speech ?? ''}\n${JSON.stringify(raw?.board ?? [])}`;
          let blocked = unsafeSpeech(candidateText);
          if (!blocked && safetyApi?.apiUrl && raw?.speech) {
            const ext = await checkExternalSafety(raw.speech, { ...safetyApi, role: 'assistant', fetchImpl, signal });
            if (ext.blocked) blocked = ext.category;
          }
          if (blocked) {
            console.warn('teacher safety', blocked);
            trace(`  拦下（${blocked}）：${JSON.stringify(raw?.speech ?? '')}`);
            raw = safeSegment; last = true;
          }
          const segment = normalizeSegment(raw, board, { canPhoto });
          const rawOps = Array.isArray(raw?.board) ? raw.board : [];
          trace(`  段${index} ${JSON.stringify(segment?.speech ?? '')}${segment?.await ? ' ⏸' : ''}${segment?.photo ? ' 📷拍照' : ''}${segment?.end ? ' ⏹结束' : ''} 画 ${segment?.board.length ?? 0}/${rawOps.length}`,
            rawOps.length !== (segment?.board.length ?? 0) ? `丢弃：${JSON.stringify(rawOps)}` : '');
          if (!segment) continue;
          firstSent = true;
          if (segment.end) endedCleanly = true;
          // New practice marks show with the first thing the bear says about the answer.
          if (refresh.length) { segment.board.unshift(...refresh); refresh = []; }
          if (segment.ask) pending = { ask: segment.ask, response, index };
          send({ type: 'segment', response, index, ...segment });
          clock.segments += 1;
          const sentAt = Date.now();
          record.spoken.push(segment.speech);
          record.lines.push(segmentLine(segment));
          record.boards.push(structuredClone(board.elements));
          let audio = false;
          if (tts && segment.speech) {
            try {
              const ttsInput = prepareForTts(segment.speech);
              clock.ttsChars = (clock.ttsChars ?? 0) + [...ttsInput].length;
              let odd = null; // a sample split across two chunks: frames always carry whole 16-bit samples
              for await (const chunk of tts.synthesize(ttsInput, { signal })) {
                if (stale()) return;
                let pcm = odd ? Buffer.concat([odd, chunk]) : chunk;
                odd = pcm.length % 2 ? pcm.subarray(pcm.length - 1) : null;
                if (odd) pcm = pcm.subarray(0, pcm.length - 1);
                if (!pcm.length) continue;
                const header = Buffer.alloc(4);
                header.writeUInt16BE(response & 0xffff, 0); header.writeUInt16BE(index & 0xffff, 2);
                connection.sendBinary(Buffer.concat([header, pcm]));
                if (!audio && clock.tts === undefined) clock.tts = Date.now() - sentAt;
                clock.first ??= Date.now() - clock.at;
                audio = true;
              }
            } catch (error) {
              if (stale()) return;
              clock.ttsErrors += 1;
              console.error('teacher tts error', error?.message);
            }
          }
          // Without audio the child gets the words as captions: they have it when the segment is sent.
          if (!audio) clock.first ??= sentAt - clock.at;
          send({ type: 'segment.audio.done', response, index, audio });
          index += 1;
          if (last) break;
        }
        if (stale()) return;
        if (!index) { result = 'empty_reply'; return send({ type: 'error', code: 'teacher_model_unavailable' }); }
        result = 'done';
        send({ type: 'response.done', response });
      } catch (error) {
        if (!stale()) { result = 'model_error'; console.error('teacher model error', error?.message); send({ type: 'error', code: 'teacher_model_unavailable' }); }
      } finally {
        clearFiller();
        report(clock, result ?? (closed ? 'closed' : 'cancelled'));
        // Keep what the child actually heard, even after a barge-in, so the next turn continues from there.
        record.entry = { role: 'assistant', content: said(record) };
        history.push({ role: 'user', content: verdict ? `${text}\n${verdict}` : text }, record.entry);
        turns.push({ child: text, record });
        if (turns.length > 80) turns.shift();
        history.splice(0, Math.max(0, history.length - maxHistory));
        if (response === generation) controller = null;
      }
    }

    async function* modelSegments(text, signal, { photo = false, verdict = '', guard = null, clock } = {}) {
      let restNote = '';
      if (compliance && sessionStartMs) {
        const elapsedSec = Math.floor((Date.now() - sessionStartMs) / 1000);
        if (!restReminded && elapsedSec >= compliance.restRemindMinutes * 60) {
          restReminded = true;
          restNote = `\n（系统提醒：孩子已经连续学了约 ${Math.round(elapsedSec / 60)} 分钟，请在这一轮顺口温和地提醒他保护眼睛、休息一会儿。）`;
        }
      }
      const messages = [
        { role: 'system', content: `${teacherPrompt}\n\n${skillsPrompt}\n\n${canPhoto ? photoPrompt : noPhotoPrompt}` },
        { role: 'system', content: `学情资料：\n${describeLearner(learner)}` },
        ...history,
        { role: 'user', content: `当前白板：${JSON.stringify(board.elements)}\n${photo ? '' : '孩子说：'}${text}${verdict ? `\n${verdict}` : ''}${restNote}` }
      ];
      if (clock) { clock.prompt = messages.reduce((sum, message) => sum + message.content.length, 0); clock.history = history.length; }
      yield* checkedSegments(messages, (body, upstreamSignal) => fetchImpl(model.apiUrl, { method: 'POST', redirect: 'error',
        signal: upstreamSignal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` },
        body: JSON.stringify(body) }), model, signal, { guard, onCheck: ({ corrected }) => { if (clock && corrected) clock.retries += 1; } });
    }

    connection = acceptWebSocket(req, socket, head, async (message, binary, ws) => {
      connection ??= ws;
      if (closed) return;
      touch();
      if (binary) {
        if (!learner) return;
        if (enrolling) {
          if (enrolling.bytes < ENROLL_MAX_SECONDS * PCM_BYTES_PER_SECOND) { enrolling.chunks.push(Buffer.from(message)); enrolling.bytes += message.length; }
          return;
        }
        if (utterance?.rejected) return; // another person's voice: ignored until the client ends or cancels the sentence
        if (!asr) {
          if (!utterance) { utterance = { unsupported: true }; send({ type: 'error', code: 'asr_not_configured' }); }
          return;
        }
        if (!utterance) {
          refreshVoiceprint(); // a parent may have turned it off, or on, since the last sentence
          const reciting = board.elements.some(el => el.type === 'pinyin' || el.type === 'times_table');
          const endWindowMs = reciting ? Math.max(asrEndWindowMs, 1100) : asrEndWindowMs;
          const stream = asr.stream({
            endWindowMs,
            hotwords: extractHotwords(learner, board.elements),
            onText: text => {
              // Only audio of the child's voice reaches the recognizer (see `release`), so its words can be shown.
              if (utterance?.stream === stream) send({ type: 'input.transcript.partial', text });
            },
            // The recognizer heard the sentence end: the client ends the turn as if its own detector had.
            onEndpoint: () => {
              if (utterance?.stream !== stream) return;
              utterance.endpointed = true;
              trace('识别服务判定说完'); send({ type: 'input.speech_end' });
            }
          });
          utterance = { stream, started: Date.now(), bytes: 0, waiting: speaker ? [] : null };
        }
        utterance.bytes += message.length;
        if (!utterance.waiting) return utterance.stream.write(message);
        utterance.waiting.push(Buffer.from(message));
        if (utterance.bytes >= CHECK_AFTER_SECONDS * PCM_BYTES_PER_SECOND) checkSpeaker(utterance);
        return undefined;
      }
      let event; try { event = JSON.parse(message); } catch { return send({ type: 'error', code: 'invalid_json' }); }
      if (event?.type === 'session.start') {
        if (learner) return send({ type: 'error', code: 'session_already_started' });
        learner = typeof event.childId === 'string' ? api.learnerContext(ctx.familyId, event.childId.toLowerCase()) : null;
        if (!learner) return send({ type: 'error', code: 'child_not_found' });
        const settings = api?.teacherSettingsFor?.(ctx.familyId, learner.child.id) ?? null;
        if (requireConsent && settings && !settings.consent) {
          learner = null;
          return send({ type: 'error', code: 'guardian_consent_required' });
        }
        if (settings && settings.usedSecondsToday >= settings.dailyLimitMinutes * 60) {
          learner = null;
          return send({ type: 'error', code: 'daily_limit_reached' });
        }
        compliance = settings ? {
          aiDisclosure: true,
          consent: settings.consent,
          dailyLimitMinutes: settings.dailyLimitMinutes,
          restRemindMinutes: settings.restRemindMinutes,
          usedSecondsToday: settings.usedSecondsToday,
          usedMinutesToday: settings.usedMinutesToday
        } : null;
        sessionStartMs = Date.now();
        startedAt = new Date().toISOString();
        canPhoto = Array.isArray(event.capabilities) && event.capabilities.includes('photo');
        let resumed = false;
        const resumeId = typeof event.resumeSessionId === 'string' ? event.resumeSessionId : '';
        const saved = resumeId ? resumable.get(resumeId) : null;
        if (saved && saved.familyId === ctx.familyId && saved.childId === learner.child.id) {
          clearTimeout(saved.timer);
          resumable.delete(resumeId);
          history.push(...saved.history);
          board.elements = structuredClone(saved.boardElements);
          pending = saved.pending;
          for (const [k, v] of saved.misses) misses.set(k, v);
          resumed = true;
        }
        refreshVoiceprint();
        trace(`会话开始：${learner.child.name}${resumed ? '（断线重连）' : ''}${canPhoto ? '（能拍照）' : ''}${speaker ? '（只听孩子的声音）' : voiceprintOn ? '（要先录声纹）' : ''}`);
        // `enrolled`: a voiceprint is stored that opens, whether or not it is on (as the parent API reports it).
        return send({ type: 'session.ready', session_id: sessionID, child: { name: learner.child.name, grade: learner.child.grade },
          voiceprint: voiceprint ? { enabled: voiceprintOn, enrolled: Boolean(enrolled) } : null,
          ...(compliance ? { compliance } : {}),
          ...(resumed ? { resumed: true, board: board.elements } : {}),
          audio: { input: asr ? { format: 'pcm_s16le', sample_rate: 16_000, channels: 1 } : null,
            output: tts ? { format: 'pcm_s16le', sample_rate: tts.sampleRate, channels: 1 } : null } });
      }
      if (!learner) return send({ type: 'error', code: 'session_not_started' });
      switch (event?.type) {
        case 'response.cancel':
          // A cancel naming a reply only stops that one: a late cancel must not kill the reply to a newer sentence.
          if (event.response === undefined || event.response === generation) cancelResponse();
          if (records.has(event.response) && Number.isInteger(event.played) && event.played >= 0) {
            cutBack(records.get(event.response), event.played);
            // The question was never heard: what the child says next is not its answer.
            if (pending?.response === event.response && event.played <= pending.index) pending = null;
          }
          return send({ type: 'response.cancelled' });
        case 'voiceprint.enroll.start':
          refreshVoiceprint();
          if (!voiceprint || !voiceprintOn || !api?.saveVoiceprint) return send({ type: 'error', code: 'voiceprint_unavailable' });
          dropUtterance();
          enrolling = { embeddings: [], chunks: [], bytes: 0, queue: Promise.resolve(), waiting: 0 };
          return send({ type: 'voiceprint.enroll.ready', sentences: ENROLL_SENTENCES, needed: ENROLL_SAMPLES });
        case 'voiceprint.enroll.cancel': enrolling = null; return undefined;
        case 'input.audio.cancel':
          if (enrolling) { enrolling.chunks = []; enrolling.bytes = 0; return undefined; }
          return dropUtterance();
        case 'input.audio.end': {
          if (enrolling) return enrollSentence();
          const current = utterance, turn = turnOf(event); utterance = null;
          if (current?.started) trace(`录音 ${(current.bytes / 32_000).toFixed(1)} 秒，开口后 ${((Date.now() - current.started) / 1000).toFixed(1)} 秒才收到“说完了”`);
          if (current) current.ended = true;
          if (!current || current.unsupported || current.rejected) return send({ type: 'input.transcript.empty', turn });
          const clock = turnClock('voice');
          clock.speech = Math.round(current.bytes / 32); // ms of PCM16 at 16 kHz mono
          clock.endpoint = current.endpointed ? 'asr' : 'mic';
          if (current.waiting && !current.verdict) {
            const speechBytes = activeSpeechBytes(current.waiting);
            if (speechBytes >= MIN_CHECK_SECONDS * PCM_BYTES_PER_SECOND) checkSpeaker(current);
            else { trace(`有效语音仅 ${(speechBytes / PCM_BYTES_PER_SECOND).toFixed(2)} 秒，不查声纹`); release(current); }
          }
          // A check still running (started mid-sentence, or just now) decides first; another voice is not heard.
          if (current.verdict) {
            const heard = await current.verdict;
            clock.voiceprint = Date.now() - clock.at;
            if (!heard) { report(clock, 'other_voice'); return send({ type: 'input.transcript.empty', turn }); }
          }
          if (closed) return;
          let text = '';
          const recognizing = Date.now();
          try { text = (await current.stream.end()).text.trim().slice(0, maxText); }
          catch (error) {
            if (!closed) { report(clock, 'asr_error'); console.error('teacher asr error', error?.message); send({ type: 'error', code: 'asr_unavailable', turn }); }
            return;
          }
          if (closed) return;
          clock.asr = Date.now() - recognizing;
          if (!text) { report(clock, 'heard_nothing'); return send({ type: 'input.transcript.empty', turn }); }
          send({ type: 'input.transcript.final', text, turn });
          trace(`孩子：${JSON.stringify(text)}`);
          silentNudges = 0;
          return respond(text, turn, { clock });
        }
        case 'input.text': {
          const text = typeof event.text === 'string' ? event.text.trim().slice(0, maxText) : '';
          if (!text) return send({ type: 'error', code: 'empty_input' });
          dropUtterance(); // typing replaces a sentence that was still being heard
          const turn = turnOf(event);
          send({ type: 'input.transcript.final', text, turn });
          trace(`孩子：${JSON.stringify(text)}`);
          silentNudges = 0;
          return respond(text, turn);
        }
        case 'input.image': {
          const turn = turnOf(event);
          if (!canPhoto || !isPhoto(event.image)) return send({ type: 'error', code: 'invalid_image', turn });
          dropUtterance();
          trace(`孩子拍了照片：${Math.round(event.image.length * 0.75 / 1024)} KB`);
          silentNudges = 0;
          return respond(null, turn, { image: event.image });
        }
        case 'input.silence': {
          const turn = turnOf(event);
          const waited = Number(event.seconds) || 0;
          if (controller) return undefined; // already answering
          if (waited >= 90 || silentNudges >= 2) {
            endedCleanly = true;
            const response = ++generation;
            const bye = { speech: '看起来你先去忙别的事啦，小熊先休息，想学的时候再叫我哦，再见！', board: [], await: false, end: true };
            send({ type: 'response.start', response, turn });
            send({ type: 'segment', response, index: 0, ...bye });
            let audio = false;
            if (tts) {
              try {
                for await (const chunk of tts.synthesize(bye.speech)) {
                  if (closed) return undefined;
                  const header = Buffer.alloc(4);
                  header.writeUInt16BE(response & 0xffff, 0); header.writeUInt16BE(0, 2);
                  connection.sendBinary(Buffer.concat([header, chunk]));
                  audio = true;
                }
              } catch (error) { console.error('teacher silence tts error', error?.message); }
            }
            send({ type: 'segment.audio.done', response, index: 0, audio });
            send({ type: 'response.done', response });
            return undefined;
          }
          silentNudges += 1;
          return respond('（孩子沉默想了一会儿，还没有回答。不要催促，温和地鼓励一句或给一个小提示，再耐心等他。）', turn);
        }
        default: return undefined;
      }
    }, () => {
      closed = true; enrolling = null; clearTimeout(idleTimer); cancelResponse(); dropUtterance();
      if (learner && sessionStartMs) {
        const elapsed = Math.floor((Date.now() - sessionStartMs) / 1000);
        try { api?.recordTeacherUsage?.(ctx.familyId, learner.child.id, elapsed); } catch { /* ignore */ }
      }
      if (learner && history.length && !endedCleanly && resumeTtlMs > 0) {
        const timer = setTimeout(() => resumable.delete(sessionID), resumeTtlMs);
        timer.unref?.();
        resumable.set(sessionID, { familyId: ctx.familyId, childId: learner.child.id,
          history: structuredClone(history), boardElements: structuredClone(board.elements),
          pending: pending ? structuredClone(pending) : null, misses: new Map(misses), timer });
      }
      remember();
    }, { protocol: selected });
    if (!connection) return;
    touch();
    connection.sendJSON({ type: 'hello', protocol: PROTOCOL });
  });
  return server;
}

const seconds = ms => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
const timingKinds = { voice: '语音', text: '打字', photo: '拍照' };

/**
 * One log line for a turn's timing record. Times are measured on the server from the moment it has the child's
 * whole turn, so `开口` leaves out the silence the client waits for before it ends the turn and the way back to the
 * device. 说话: audio received (it ends with that silence), and who decided the sentence was over. 识别: last packet to
 * final text, after any voiceprint wait (声纹: until the check said whose voice it was). 看照片: the vision model. 模型首段: request to the first whole segment (words and drawing). 合成首段: that
 * segment sent to its first audio. 开口: turn received to the first audio sent. 提示: characters sent to the model.
 */
export function timingLine(record) {
  const parts = [timingKinds[record.kind] ?? record.kind];
  if (record.speech !== undefined) parts.push(`说话 ${seconds(record.speech)}（${record.endpoint === 'asr' ? '识别服务' : '麦克风'}判定说完）`);
  if (record.voiceprint !== undefined) parts.push(`声纹 ${seconds(record.voiceprint)}`);
  if (record.asr !== undefined) parts.push(`识别 ${seconds(record.asr)}`);
  if (record.vision !== undefined) parts.push(`看照片 ${seconds(record.vision)}`);
  if (record.model !== undefined) parts.push(`模型首段 ${seconds(record.model)}`);
  if (record.tts !== undefined) parts.push(`合成首段 ${seconds(record.tts)}`);
  if (record.first !== undefined) parts.push(`开口 ${seconds(record.first)}`);
  parts.push(`全部 ${seconds(record.total)}`, `${record.segments}段`);
  if (record.retries) parts.push(`核对重试 ${record.retries}`);
  if (record.ttsErrors) parts.push(`合成失败 ${record.ttsErrors}`);
  if (record.ttsChars) parts.push(`合成 ${record.ttsChars}字`);
  if (record.prompt !== undefined) parts.push(`提示 ${(record.prompt / 1000).toFixed(1)}k字 历史 ${record.history}条`);
  parts.push(record.result);
  return `[teacher timing] ${parts.join(' | ')}`;
}

/** The chat-completion request body for the teacher; the eval script sends exactly this. */
export function teacherRequestBody(model, messages) {
  return { model: model.model, messages, stream: true, max_tokens: 1500, temperature: 0.5,
    // DeepSeek thinks before answering unless told not to: about 1 s more before the first word is spoken.
    ...(['disabled', 'enabled'].includes(model.thinking) ? { thinking: { type: model.thinking } } : {}) };
}

// Retries after a wrong sum, and after a given-away answer: the model often reaches for the answer again on the first
// retry when the child is stuck, and the fallback question helps less than a real hint.
const correctionLimit = 1, leakLimit = 2;
const checkFallback = { speech: '这一步小熊想再算一遍，我们一起慢慢算，好吗？', board: [], await: true };
const leakFallback = { speech: '没关系，我们一小步一小步来。这一步你先试试，说说你是怎么想的？', board: [], await: true };

/**
 * Model segments with their spoken and written arithmetic checked (see verify.mjs), and, with a `guard`
 * (answers.mjs), with nothing given away that the child has not said yet. A segment with a wrong result or a given-away
 * answer is never sent: the reply stops there and the model is asked to go on from what was already said, told the
 * right result (once) or what not to say (up to twice). If it still fails the reply ends with a question, so the child
 * never hears a wrong sum or an answer. The guard also holds back drawing that would show an answer (`guard.board`).
 * The reply also ends at the first segment that waits for the child (`await`), even if the model went on.
 * `post(body, signal)` sends the request; `onCheck` (optional) sees each correction, for logs and the eval.
 */
export async function* checkedSegments(messages, post, model, signal, { onCheck, guard } = {}) {
  const said = [];
  let request = messages;
  for (let attempt = 0; ; attempt++) {
    const upstream = new AbortController();
    const stop = () => upstream.abort();
    signal?.addEventListener('abort', stop, { once: true });
    let wrong = null, leaked = [];
    try {
      const response = await post(teacherRequestBody(model, request), upstream.signal);
      if (!response.ok) throw new Error(`model_http_${response.status}`);
      for await (const item of segmentsFromStream(response.body)) {
        const raw = guard ? guard.board(item) : item;
        const claims = wrongClaims(raw), given = guard ? guard.leaks(raw) : [];
        if (claims.length || given.length) { wrong = claims; leaked = given; break; }
        said.push(raw);
        yield raw;
        // A question waits for the child: anything after it would answer the question for them.
        // A goodbye ends the conversation: nothing comes after it. A photo request waits for the photo.
        if (raw?.await === true || raw?.end === true || raw?.photo === true) return;
      }
    } finally {
      upstream.abort();
      signal?.removeEventListener('abort', stop);
    }
    if (!wrong) return;
    // A wrong sum whose right result is the child's to find: the model is not told it either.
    const secret = wrong.filter(({ expected }) => guard?.hidden(expected));
    const correcting = attempt < (leaked.length || secret.length ? leakLimit : correctionLimit);
    onCheck?.({ wrong, leaked, corrected: correcting });
    console.warn('teacher check', JSON.stringify({ wrong: wrong.map(({ claim, expected }) => ({ claim, expected })), leaked }), correcting ? 'retry' : 'gave up');
    if (!correcting) { yield leaked.length || secret.length ? leakFallback : checkFallback; return; }
    const fix = [...wrong.map(({ claim, expected }) => (secret.some(w => w.claim === claim)
        ? `${claim} 算错了，这个结果要留给孩子自己算，不要说出来` : `${claim} 算错了，正确结果是 ${expected}`)),
      ...leaked.map(n => `${n} 孩子还没有自己说出来，你不能说出、写出或替孩子数到它`)].join('；');
    const next = leaked.length || secret.length ? '换成更小的一步提示，结果留给孩子自己说。' : '';
    request = [...messages,
      ...(said.length ? [{ role: 'assistant', content: said.map(segment => JSON.stringify(segment)).join('\n') }] : []),
      { role: 'user', content: `（系统核对，不是孩子说的）你接下来要说的内容里 ${fix}。${next}请从已经说过的地方接着讲，不要重复已经说过的话，不要提到核对、算错或不能说，格式不变。` }];
  }
}

/**
 * Parses an OpenAI-compatible SSE completion into segment objects, one JSON object per output line.
 * Falls back to a whole-reply JSON array/object, or to plain sentences, when the model ignores the line format.
 */
export async function* segmentsFromStream(body) {
  const decoder = new TextDecoder();
  let sse = '', text = '', all = '', yielded = 0, done = false;
  function* lines(final) {
    let index;
    while ((index = text.indexOf('\n')) >= 0) {
      const segment = parseLine(text.slice(0, index));
      text = text.slice(index + 1);
      if (segment) { yielded++; yield segment; }
    }
    if (final) {
      const segment = parseLine(text); text = '';
      if (segment) { yielded++; yield segment; }
    }
  }
  for await (const chunk of body) {
    sse += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = sse.indexOf('\n')) >= 0) {
      const line = sse.slice(0, index).trim(); sse = sse.slice(index + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') { done = true; break; }
      let delta = '';
      try { delta = JSON.parse(payload).choices?.[0]?.delta?.content ?? ''; } catch { continue; }
      text += delta; all += delta;
      if (all.length > 20_000) throw new Error('model_reply_too_long');
      yield* lines(false);
    }
    if (done) break;
  }
  yield* lines(true);
  if (yielded) return;
  yield* fallbackSegments(all);
}

function parseLine(line) {
  const trimmed = line.trim().replace(/,$/, '');
  if (!trimmed.startsWith('{')) return null;
  try { const value = JSON.parse(trimmed); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch { return null; }
}

function* fallbackSegments(all) {
  const cleaned = all.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  if (!cleaned) return;
  try {
    const value = JSON.parse(cleaned);
    const list = Array.isArray(value) ? value : Array.isArray(value?.segments) ? value.segments : [value];
    for (const item of list) if (item && typeof item === 'object') yield item;
    return;
  } catch { /* plain text */ }
  if (cleaned.startsWith('{') || cleaned.startsWith('[')) return;
  for (const sentence of cleaned.match(/[^。！？!?\n]+[。！？!?]?/gu) ?? []) {
    if (sentence.trim()) yield { speech: sentence.trim(), board: [] };
  }
}

/** Deterministic lesson for UI work without a model (`VOICE_MOCK=true`). */
export async function* mockSegments(text) {
  if (/再见|拜拜/.test(text)) { yield { speech: '好的，下次见！记得把今天的作业做完哦。', board: [] }; return; }
  yield { speech: '好呀，我们一起来算三十八加二十七。', board: [{ op: 'clear' }, { op: 'add', el: { id: 't1', type: 'text', text: '38 + 27 = ?', style: 'title' } }] };
  yield { speech: '先把它写成竖式，个位对齐个位，十位对齐十位。', board: [{ op: 'add', el: { id: 'v1', type: 'vertical', a: 38, b: 27, operator: '+', reveal: 0, focus: 0 } }] };
  yield { speech: '个位上八加七等于十五，满十要向十位进一。', board: [{ op: 'update', id: 'v1', set: { reveal: 1, focus: 0 } }] };
  yield { speech: '你来试试：十位上三加二，再加上进的一，等于几呀？', board: [{ op: 'update', id: 'v1', set: { focus: 1 } }], await: true };
}
