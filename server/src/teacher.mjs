import { randomUUID } from 'node:crypto';
import { acceptWebSocket } from './websocket.mjs';
import { Board, describeLearner, noPhotoPrompt, normalizeSegment, photoPrompt, segmentLine, teacherPrompt } from './board.mjs';
import { isPhoto, lookAt } from './look.mjs';
import { ALERT_KINDS, riskInChild, safeSegment, unsafeSpeech } from './safety.mjs';
import { checkAnswer, skillById, skillsPrompt, verdictText } from './skills/index.mjs';
import { reminderSpeech, reminderLeft, roundLeftText, roundOverText } from './skills/round.mjs';
import { wrongClaims } from './verify.mjs';
import { writeCard } from './memory.mjs';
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
 * When the child has heard something is estimated by playing the audio sent in the server's head (the client plays
 * segments back to back as they arrive): a timed round starts when its first question has been heard, and an
 * answer's time is counted from there. The estimate is late by the network, the client's buffer and its voice
 * detector, so this much is allowed for.
 */
const timingAllowanceMs = 800;
/** A segment without audio stays up as long as the client shows it for reading (web/teacher/session.mjs). */
const readingMs = speech => Math.max(1500, speech.length * 220);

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
 * When the connection closes, the teacher's notes about the child are rewritten from what was said (memory.mjs);
 * the conversation itself is never stored.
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
  idleMs = 600_000, log = false, voiceprint = null, roundScale = 1 } = {}) {
  /** Development trace (`TEACHER_LOG=1`): what was heard, said and drawn. Off by default: it prints the child's words. */
  const trace = log ? (...parts) => console.log('[teacher]', ...parts) : () => {};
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
      marks ??= skill.marks(api.practiceByPoint(learner.child.id));
      return { ...el, marks };
    };
    const sessionID = randomUUID(), board = new Board({ decorate }), history = [];
    let learner = null, closed = false, generation = 0, controller = null, utterance = null, inputTimes = [], idleTimer;
    let connection = null, canPhoto = false;
    // Voiceprint: whether a parent turned it on, the child's stored voice, the voice to compare with (stored and on),
    // and enrollment in progress (`{embeddings, chunks, bytes, queue, waiting}`: the sentences read so far, the audio of
    // the one being read, the sentences still being turned into embeddings and how many of those there are).
    let voiceprintOn = false, enrolled = null, speaker = null, enrolling = null;
    // The question the last reply waits on (`ask` of a segment the child heard): {ask, response, index, heardAt}.
    // `heardAt`: when the child will have heard it (estimated). `playhead`: when the child's playback will end.
    // `lastTurn`: the client's latest turn, which a reply the server starts itself carries, so the client plays it.
    let pending = null, lastTurn, playhead = 0;
    // A timed round (skills/round.mjs): {skill, limit, endAt, remindAt, reminded, ended, asked, right, response, index}.
    let round = null, roundTimer = null;
    // This conversation's checked answers per skill ({asked, right}), told to the bear so it can sum up a round.
    const tallies = new Map();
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

    // What was said this session, as the child heard it; kept in memory only, for the note written when it ends.
    const turns = [];
    /** After the conversation: rewrite the teacher's notes about this child. The conversation itself is not stored. */
    async function remember() {
      if (!learner || !modelReady || !api?.saveTeacherMemory || turns.length < 2) return;
      const heard = turns.map(({ child, record }) => ({ child,
        teacher: (record.played === null ? record.spoken : record.spoken.slice(0, record.played)).join('') }));
      try {
        const card = await writeCard({ model, fetchImpl, learner, turns: heard });
        if (card && card !== learner.memory) api.saveTeacherMemory(ctx.familyId, learner.child.id, card);
        trace(card ? `记下了：\n${card}` : '这次没有要记的');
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

    /**
     * Says `speech` as segment `index` of reply `response`: the audio frames, moving the playhead on. Returns whether
     * there was audio, or null when the reply went stale meanwhile.
     */
    async function speak(speech, response, index, signal, stale) {
      let audio = false;
      if (tts && speech) {
        try {
          let odd = null; // a sample split across two chunks: frames always carry whole 16-bit samples
          for await (const chunk of tts.synthesize(speech, { signal })) {
            if (stale()) return null;
            let pcm = odd ? Buffer.concat([odd, chunk]) : chunk;
            odd = pcm.length % 2 ? pcm.subarray(pcm.length - 1) : null;
            if (odd) pcm = pcm.subarray(0, pcm.length - 1);
            if (!pcm.length) continue;
            const header = Buffer.alloc(4);
            header.writeUInt16BE(response & 0xffff, 0); header.writeUInt16BE(index & 0xffff, 2);
            connection.sendBinary(Buffer.concat([header, pcm]));
            playhead = Math.max(playhead, Date.now()) + (pcm.length / 2 / tts.sampleRate) * 1000;
            audio = true;
          }
        } catch (error) {
          if (stale()) return null;
          console.error('teacher tts error', error?.message);
        }
      }
      if (!audio) playhead = Math.max(playhead, Date.now()) + readingMs(speech);
      return audio;
    }

    /**
     * A short reply the server says itself, without the model (the round's reminder): it must come on time, and
     * the question the child is answering stays open.
     */
    async function announce(speech) {
      cancelResponse();
      const response = generation, abort = new AbortController(), signal = abort.signal;
      controller = abort;
      const stale = () => closed || signal.aborted || response !== generation;
      send({ type: 'response.start', response, turn: lastTurn });
      playhead = Date.now();
      send({ type: 'segment', response, index: 0, speech, board: [], await: true });
      try {
        const audio = await speak(speech, response, 0, signal, stale);
        if (audio === null) return;
        send({ type: 'segment.audio.done', response, index: 0, audio });
        send({ type: 'response.done', response });
        if (latest?.entry) latest.entry.content += `\n（系统替你提醒了孩子：${speech}）`;
      } finally { if (response === generation) controller = null; }
    }

    /** The round's clock: once the reminder is due, once the time is up. */
    function scheduleRound() {
      clearTimeout(roundTimer);
      if (!round || round.ended) return;
      roundTimer = setTimeout(roundTick, Math.max(0, (round.reminded ? round.endAt : round.remindAt) - Date.now()));
    }
    /** Neither cuts the child or the bear off: both wait while the child talks or the bear is still answering or speaking. */
    function roundTick() {
      if (closed || !round || round.ended) return;
      const now = Date.now(), busy = Boolean(utterance?.stream) || Boolean(controller) || now < playhead;
      if (busy) { roundTimer = setTimeout(roundTick, 300); return; }
      if (now >= round.endAt - 500) {
        trace(`  限时 ${round.limit} 秒到了`);
        respond(null, lastTurn, { roundOver: true });
        return;
      }
      round.reminded = true;
      const left = Math.round((round.endAt - now) / roundScale / 5000) * 5;
      if (left >= 5) { trace(`  提醒：还剩 ${left} 秒`); announce(reminderSpeech(left)); }
      scheduleRound();
    }
    /** The first question of a timed round has been heard (at `heardAt`): the clock starts. */
    function startRound(ask, heardAt, response, index) {
      // `roundScale` (tests only) shortens a round's clock: a round is at least 30 s.
      const endAt = heardAt + ask.limit * 1000 * roundScale;
      round = { skill: ask.skill, limit: ask.limit, endAt, remindAt: endAt - reminderLeft(ask.limit) * 1000 * roundScale, reminded: false,
        ended: false, asked: 0, right: 0, unanswered: false, response, index };
      trace(`  限时开始：${ask.limit} 秒`);
      scheduleRound();
    }

    /**
     * A reply to what the child said (`text`), or to the photo they took (`image`), or to the end of a timed round
     * (`roundOver`). `startedAt`: when the child started saying it (the first audio), for the timing.
     */
    async function respond(text, turn, { image, roundOver = false, startedAt = Date.now() } = {}) {
      inputTimes = inputTimes.filter(time => Date.now() - time < 60_000);
      if (inputTimes.length >= 20) return send({ type: 'error', code: 'rate_limited', turn });
      inputTimes.push(Date.now());
      cancelResponse();
      const response = generation, abort = new AbortController(), signal = abort.signal;
      controller = abort;
      const stale = () => closed || signal.aborted || response !== generation;
      send({ type: 'response.start', response, turn });
      const record = { spoken: [], lines: [], boards: [], before: structuredClone(board.elements), played: null, entry: null };
      records.set(response, record);
      for (const id of records.keys()) if (records.size > 4) records.delete(id);
      latest = record;
      let index = 0;
      playhead = Date.now(); // the client drops what it was playing
      // The answer to the question the bear asked, checked by its skill before the model hears it.
      const waited = pending; pending = null;
      const asked = roundOver ? null : waited?.ask;
      let verdict = '', refresh = [];
      if (image) text = '（孩子拍了照片）';
      else {
        if (roundOver) text = '（限时到了）';
        else { const risk = riskInChild(text); if (risk) alertParent(risk, text); }
        let result = asked ? checkAnswer(asked, text) : null;
        if (result?.answered) {
          if (waited.heardAt != null) result = { ...result, ms: Math.max(0, startedAt - waited.heardAt - timingAllowanceMs) };
          const tally = tallies.get(result.skill) ?? { asked: 0, right: 0 };
          tally.asked += 1; if (result.correct) tally.right += 1;
          tallies.set(result.skill, tally);
          // An answer started after the time was up still goes into the mistake book, but not into the round's count.
          if (round && !round.ended && round.skill === result.skill && startedAt <= round.endAt + timingAllowanceMs) {
            round.asked += 1; if (result.correct) round.right += 1;
          }
          verdict = verdictText(result, tally);
          trace(`  核对：${verdict}`);
          try {
            if (api?.recordPractice?.(ctx.familyId, learner.child.id, result)) {
              marks = null;
              refresh = board.elements.filter(el => skillById(el.type)?.marks).map(el => board.refresh(el.id)).filter(Boolean);
            }
          } catch (error) { console.error('teacher practice error', error?.message); }
        }
        if (round && !round.ended) {
          if (roundOver || Date.now() >= round.endAt) {
            round.unanswered = Boolean(waited?.ask) && !result?.answered;
            round.ended = true; clearTimeout(roundTimer);
            verdict += roundOverText(round);
          } else if (result?.answered && round.skill === result.skill) verdict += roundLeftText(round, Date.now());
        }
      }
      try {
        if (image && (modelReady || mock)) {
          text = await photoMessage(image, signal);
          if (stale()) return;
        }
        const source = modelReady ? modelSegments(text, signal, { photo: Boolean(image) || roundOver, verdict }) : mock ? mockSegments(text) : null;
        if (!source) return send({ type: 'error', code: 'teacher_model_not_configured' });
        for await (const item of source) {
          if (stale()) return;
          let raw = item, last = false;
          if (ALERT_KINDS.includes(raw?.alert)) alertParent(raw.alert, text);
          const blocked = unsafeSpeech(`${raw?.speech ?? ''}\n${JSON.stringify(raw?.board ?? [])}`);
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
          // New practice marks show with the first thing the bear says about the answer.
          if (refresh.length) { segment.board.unshift(...refresh); refresh = []; }
          if (segment.ask) pending = { ask: segment.ask, response, index, heardAt: null };
          send({ type: 'segment', response, index, ...segment });
          record.spoken.push(segment.speech);
          record.lines.push(segmentLine(segment));
          record.boards.push(structuredClone(board.elements));
          const audio = await speak(segment.speech, response, index, signal, stale);
          if (audio === null) return;
          if (pending?.response === response && pending.index === index) {
            pending.heardAt = playhead;
            if (pending.ask.limit && !(round && !round.ended)) startRound(pending.ask, playhead, response, index);
          }
          send({ type: 'segment.audio.done', response, index, audio });
          index += 1;
          if (last) break;
        }
        if (stale()) return;
        if (!index) return send({ type: 'error', code: 'teacher_model_unavailable' });
        send({ type: 'response.done', response });
      } catch (error) {
        if (!stale()) { console.error('teacher model error', error?.message); send({ type: 'error', code: 'teacher_model_unavailable' }); }
      } finally {
        // Keep what the child actually heard, even after a barge-in, so the next turn continues from there.
        record.entry = { role: 'assistant', content: said(record) };
        history.push({ role: 'user', content: verdict ? `${text}\n${verdict}` : text }, record.entry);
        turns.push({ child: text, record });
        if (turns.length > 80) turns.shift();
        history.splice(0, Math.max(0, history.length - maxHistory));
        if (response === generation) controller = null;
      }
    }

    async function* modelSegments(text, signal, { photo = false, verdict = '' } = {}) {
      const messages = [
        { role: 'system', content: `${teacherPrompt}\n\n${skillsPrompt}\n\n${canPhoto ? photoPrompt : noPhotoPrompt}` },
        { role: 'system', content: `学情资料：\n${describeLearner(learner)}` },
        ...history,
        { role: 'user', content: `当前白板：${JSON.stringify(board.elements)}\n${photo ? '' : '孩子说：'}${text}${verdict ? `\n${verdict}` : ''}` }
      ];
      yield* checkedSegments(messages, (body, upstreamSignal) => fetchImpl(model.apiUrl, { method: 'POST', redirect: 'error',
        signal: upstreamSignal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` },
        body: JSON.stringify(body) }), model, signal);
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
          const stream = asr.stream({
            onText: text => {
              // Only audio of the child's voice reaches the recognizer (see `release`), so its words can be shown.
              if (utterance?.stream === stream) send({ type: 'input.transcript.partial', text });
            },
            // The recognizer heard the sentence end: the client ends the turn as if its own detector had.
            onEndpoint: () => { if (utterance?.stream === stream) { trace('识别服务判定说完'); send({ type: 'input.speech_end' }); } }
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
        canPhoto = Array.isArray(event.capabilities) && event.capabilities.includes('photo');
        refreshVoiceprint();
        trace(`会话开始：${learner.child.name}${canPhoto ? '（能拍照）' : ''}${speaker ? '（只听孩子的声音）' : voiceprintOn ? '（要先录声纹）' : ''}`);
        // `enrolled`: a voiceprint is stored that opens, whether or not it is on (as the parent API reports it).
        return send({ type: 'session.ready', session_id: sessionID, child: { name: learner.child.name, grade: learner.child.grade },
          voiceprint: voiceprint ? { enabled: voiceprintOn, enrolled: Boolean(enrolled) } : null,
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
            // Nor did the round's clock start: its first question was cut off.
            if (round && !round.ended && round.response === event.response && event.played <= round.index) { round = null; clearTimeout(roundTimer); }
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
          const current = utterance, turn = turnOf(event); utterance = null; lastTurn = turn;
          if (current?.started) trace(`录音 ${(current.bytes / 32_000).toFixed(1)} 秒，开口后 ${((Date.now() - current.started) / 1000).toFixed(1)} 秒才收到“说完了”`);
          if (current) current.ended = true;
          if (!current || current.unsupported || current.rejected) return send({ type: 'input.transcript.empty', turn });
          if (current.waiting && !current.verdict) {
            if (current.bytes >= MIN_CHECK_SECONDS * PCM_BYTES_PER_SECOND) checkSpeaker(current);
            else { trace('太短，不查声纹'); release(current); }
          }
          // A check still running (started mid-sentence, or just now) decides first; another voice is not heard.
          if (current.verdict && !(await current.verdict)) return send({ type: 'input.transcript.empty', turn });
          if (closed) return;
          let text = '';
          try { text = (await current.stream.end()).text.trim().slice(0, maxText); }
          catch (error) { if (!closed) { console.error('teacher asr error', error?.message); send({ type: 'error', code: 'asr_unavailable', turn }); } return; }
          if (closed) return;
          if (!text) return send({ type: 'input.transcript.empty', turn });
          send({ type: 'input.transcript.final', text, turn });
          trace(`孩子：${JSON.stringify(text)}`);
          return respond(text, turn, { startedAt: current.started });
        }
        case 'input.text': {
          const text = typeof event.text === 'string' ? event.text.trim().slice(0, maxText) : '';
          if (!text) return send({ type: 'error', code: 'empty_input' });
          dropUtterance(); // typing replaces a sentence that was still being heard
          const turn = turnOf(event); lastTurn = turn;
          send({ type: 'input.transcript.final', text, turn });
          trace(`孩子：${JSON.stringify(text)}`);
          return respond(text, turn);
        }
        case 'input.image': {
          const turn = turnOf(event); lastTurn = turn;
          if (!canPhoto || !isPhoto(event.image)) return send({ type: 'error', code: 'invalid_image', turn });
          dropUtterance();
          trace(`孩子拍了照片：${Math.round(event.image.length * 0.75 / 1024)} KB`);
          return respond(null, turn, { image: event.image });
        }
        default: return undefined;
      }
    }, () => { closed = true; enrolling = null; clearTimeout(idleTimer); clearTimeout(roundTimer); cancelResponse(); dropUtterance(); remember(); }, { protocol: selected });
    if (!connection) return;
    touch();
    connection.sendJSON({ type: 'hello', protocol: PROTOCOL });
  });
  return server;
}

/** The chat-completion request body for the teacher; the eval script sends exactly this. */
export function teacherRequestBody(model, messages) {
  return { model: model.model, messages, stream: true, max_tokens: 1500, temperature: 0.5,
    // DeepSeek thinks before answering unless told not to: about 1 s more before the first word is spoken.
    ...(['disabled', 'enabled'].includes(model.thinking) ? { thinking: { type: model.thinking } } : {}) };
}

const correctionLimit = 1;
const checkFallback = { speech: '这一步小熊想再算一遍，我们一起慢慢算，好吗？', board: [], await: true };

/**
 * Model segments with their spoken and written arithmetic checked (see verify.mjs). A segment with a wrong result
 * is never sent: the reply stops there and the model is asked once to go on from what was already said, told the
 * right result. If it is wrong again the reply ends with a question instead, so the child never hears a wrong sum.
 * The reply also ends at the first segment that waits for the child (`await`), even if the model went on.
 * `post(body, signal)` sends the request; `onCheck` (optional) sees each correction, for logs and the eval.
 */
export async function* checkedSegments(messages, post, model, signal, { onCheck } = {}) {
  const said = [];
  let request = messages;
  for (let attempt = 0; ; attempt++) {
    const upstream = new AbortController();
    const stop = () => upstream.abort();
    signal?.addEventListener('abort', stop, { once: true });
    let wrong = null;
    try {
      const response = await post(teacherRequestBody(model, request), upstream.signal);
      if (!response.ok) throw new Error(`model_http_${response.status}`);
      for await (const raw of segmentsFromStream(response.body)) {
        const claims = wrongClaims(raw);
        if (claims.length) { wrong = claims; break; }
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
    const correcting = attempt < correctionLimit;
    onCheck?.({ wrong, corrected: correcting });
    console.warn('teacher check', JSON.stringify(wrong.map(({ claim, expected }) => ({ claim, expected }))), correcting ? 'retry' : 'gave up');
    if (!correcting) { yield checkFallback; return; }
    const fix = wrong.map(({ claim, expected }) => `${claim} 算错了，正确结果是 ${expected}`).join('；');
    request = [...messages,
      ...(said.length ? [{ role: 'assistant', content: said.map(segment => JSON.stringify(segment)).join('\n') }] : []),
      { role: 'user', content: `（系统核对，不是孩子说的）你接下来要说的内容里 ${fix}。请从已经说过的地方接着讲，不要重复已经说过的话，不要提到核对或算错，格式不变。` }];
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
