import { TeacherAudio } from './audio.mjs';

/**
 * One voice-teacher conversation over `/v1/teacher` (protocol `littlebear.teacher.v1`, see `server/src/teacher.mjs`).
 *
 * The server streams a reply as segments: words to say plus whiteboard ops. A segment's ops are applied when
 * that segment starts playing, and the next segment starts when the last of its audio has been heard, so the
 * drawing follows the voice. Without server TTS a segment stays on screen for a time based on its length.
 *
 * Every sentence the child sends carries a `turn` number that the server echoes. A reply is shown only if it
 * answers the latest turn and the child has not interrupted since; anything else is cancelled by its id.
 *
 * Talking over the bear pauses it rather than cancelling: the reply is held while the child's words are recognized.
 * Once there are words the reply is cancelled; if nothing was said (a cough, a door, echo) the bear says the
 * interrupted segment again from its start and carries on.
 *
 * Where the page can take a photo (`start({canPhoto})`, inside the Android app), the teacher may ask to see the
 * child's paper with a segment marked `photo`. Once it has been heard the phase is `camera` and `onPhotoRequest` asks
 * the app for a photo; `sendPhoto` sends it up as `input.image` and the server has it read before the teacher answers.
 *
 * Voiceprint (声纹): when a parent turned on 只听孩子的声音 and the child has not enrolled yet, the conversation starts
 * with the child reading three sentences (phase `enrolling`, `state.enrollment`). After that the server drops sentences
 * in another voice (`input.rejected`) the way noise is dropped.
 */
/** No recognized words this long after the mic heard “speech”: it was noise, so stop listening to it. */
const NO_WORDS_MS = 4000;
/** How long enrollment waits for the server to start or to take a sentence before giving up. */
const ENROLL_WAIT_MS = 15_000;
/** Silence timings (Phase 2): gently encourage after thinking a while; say goodbye if nobody is there. */
const SILENCE_NUDGE_MS = 25_000;
const SILENCE_BYE_MS = 90_000;
/** Backoff delays (ms) when automatically reconnecting after an unexpected drop. */
const RECONNECT_DELAYS_MS = [500, 1200, 2500];

/** What the child is told after reading an enrollment sentence (`voiceprint.enroll.sample`). */
function sampleHint(event, allRead) {
  if (allRead) return '读完啦，小熊在记…';
  if (event.ok) return '很好！读下一句。';
  if (event.reason === 'short') return '没听完整，再读一遍这句吧。';
  return '没听清，再读一遍吧。';
}

/** The parent turned voiceprint on, but the child cannot enroll now: added to what is already said. */
const pendingEnrollment = earlier => [earlier, '家长打开了“只听你的声音”，要先录一下声音。麦克风能用了以后，再进来一次就能录。'].filter(Boolean).join('\n');

export class TeacherSession {
  /** phase: idle | connecting | enrolling | listening | hearing | thinking | speaking | camera | ended | failed.
   * `looking`: the photo has been sent and the teacher is reading it. */
  state = { phase: 'idle', failure: '', caption: '', heard: '', awaiting: false, voiceInput: false, notice: '', muted: false, looking: false,
    /** While `enrolling`: {sentences, needed, count, reading, checking, hint}. */
    enrollment: null };
  /** Called after every state change. */
  onChange = null;
  /** Called with a segment's whiteboard ops when that segment starts. */
  onBoard = null;
  /** Called with the mic level, 0…1. */
  onLevel = null;
  /** Called when the teacher has said goodbye and the conversation closed itself. */
  onEnded = null;
  /** Called when the teacher asked to see the child's paper (phase `camera`): take a photo, then `sendPhoto` or `cancelPhoto`. */
  onPhotoRequest = null;

  audio = new TeacherAudio();
  #ws = null;
  #turn = 0; #minTurn = 0;
  #response = -1;
  #segments = new Map();
  #presenting = null; #nextIndex = 0; #outstanding = 0; #responseDone = false;
  #started = 0; // segments of this reply that began playing: what the child heard and saw
  #playToken = 0; #waitTimer = 0;
  /** Gives up on a “sentence” that has produced no words (noise the mic took for speech). */
  #wordsTimer = 0;
  /** A possible interruption; ASR must confirm words before playback is paused. */
  #candidatePhase = null;
  /** A reply paused because the child may be talking over it: `{turn}` of the reply, until words are heard. */
  #held = null;
  /** The parent turned on voiceprint and the child has not enrolled: enroll once the mic is up. */
  #wantsEnrollment = false;
  /** Whether voiceprint filtering is active in this session (enables immediate pause on speech start). */
  #voiceprintActive = false;
  /** Armed while enrollment waits on the server (to start, or to take a sentence): no answer means no enrollment. */
  #enrollTimer = null;
  /** Session id for automatic reconnect + resume on brief network drops. */
  #sessionId = '';
  #connectArgs = null;
  #reconnectAttempt = 0;
  #reconnectTimer = null;
  #fillerPlaying = false;
  /** Silence timers while listening: gentle hint if thinking long, warm goodbye if walked away. */
  #silenceTimer = null;
  #silenceStartedAt = 0;

  constructor() {
    this.audio.onSpeechStart = () => this.#speechStarted();
    this.audio.onAudio = bytes => {
      if (this.state.voiceInput && (this.state.phase === 'hearing' || (this.state.phase === 'enrolling' && this.state.enrollment?.reading))) this.#ws?.send(bytes);
    };
    this.audio.onSpeechEnd = () => this.#speechEnded();
    this.audio.onLevel = level => this.onLevel?.(level);
    this.audio.onCaptureLost = () => {
      if (this.state.phase === 'hearing') this.#cancelHearing();
      const wasEnrolling = this.state.phase === 'enrolling';
      if (wasEnrolling) { this.#send({ type: 'voiceprint.enroll.cancel' }); this.#finishEnrollment(''); }
      const lost = '麦克风断开了，可以先打字，或者刷新页面再试。';
      this.#set({ voiceInput: false, notice: wasEnrolling ? pendingEnrollment(lost) : lost });
    };
  }

  get canTalk() { return Boolean(this.#ws) && !['idle', 'connecting', 'enrolling', 'ended', 'failed'].includes(this.state.phase); }

  #set(patch) {
    Object.assign(this.state, patch);
    this.#syncSilenceTimer();
    this.onChange?.(this.state);
  }

  #clearSilenceTimer() {
    clearTimeout(this.#silenceTimer);
    this.#silenceTimer = null;
  }

  #syncSilenceTimer() {
    if (this.state.phase !== 'listening' || !this.#ws) {
      this.#clearSilenceTimer();
      this.#silenceStartedAt = 0;
      return;
    }
    if (this.#silenceTimer) return;
    if (!this.#silenceStartedAt) this.#silenceStartedAt = Date.now();
    const waitMs = this.state.awaiting ? SILENCE_NUDGE_MS : SILENCE_BYE_MS;
    this.#silenceTimer = setTimeout(() => {
      this.#silenceTimer = null;
      if (this.state.phase !== 'listening' || !this.#ws) return;
      const elapsedSec = Math.round((Date.now() - this.#silenceStartedAt) / 1000);
      this.#turn += 1;
      this.#set({ phase: 'thinking' });
      this.#send({ type: 'input.silence', seconds: Math.max(elapsedSec, Math.round(waitMs / 1000)), turn: this.#turn });
    }, waitMs);
  }

  // ---------- lifecycle ----------

  /** Call from a tap, so the browser lets the page make sound. */
  start({ token, childId, canPhoto = false }) {
    this.stop();
    this.audio.unlock();
    this.#connectArgs = { token, childId, canPhoto };
    this.#sessionId = '';
    this.#reconnectAttempt = 0;
    this.#openSocket({ token, childId, canPhoto, resumeSessionId: '' });
  }

  #openSocket({ token, childId, canPhoto, resumeSessionId }) {
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    this.#wantsEnrollment = false;
    this.#voiceprintActive = false;
    this.#awaitEnrollment(false);
    this.#set({ phase: 'connecting', failure: '', caption: '', heard: '',
      notice: resumeSessionId ? '网络闪了一下，正在帮小熊连回来…' : '', awaiting: false, looking: false, enrollment: null });
    const url = new URL('/v1/teacher', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try { ws = new WebSocket(url, ['littlebear.teacher.v1', `littlebear.token.${token}`]); }
    catch { this.#fail('连不上小熊老师，请检查网络。'); return; }
    ws.binaryType = 'arraybuffer';
    this.#ws = ws;
    ws.onopen = () => this.#send({
      type: 'session.start', childId,
      ...(canPhoto ? { capabilities: ['photo'] } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {})
    });
    ws.onmessage = event => {
      if (this.#ws !== ws) return;
      if (typeof event.data === 'string') { let value; try { value = JSON.parse(event.data); } catch { return; } this.#handle(value); }
      else this.#handleAudio(new Uint8Array(event.data));
    };
    ws.onclose = () => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      const canRetry = Boolean(this.#sessionId && this.#connectArgs && this.#reconnectAttempt < RECONNECT_DELAYS_MS.length);
      if (canRetry) {
        const delay = RECONNECT_DELAYS_MS[this.#reconnectAttempt++];
        this.#resetPresentation();
        this.#set({ phase: 'connecting', notice: '网络闪了一下，正在帮小熊连回来…' });
        this.#reconnectTimer = setTimeout(() => {
          this.#reconnectTimer = null;
          if (!this.#connectArgs) return;
          this.#openSocket({ ...this.#connectArgs, resumeSessionId: this.#sessionId });
        }, delay);
        return;
      }
      this.#fail(this.state.phase === 'connecting' && !this.#sessionId ? '连不上小熊老师，请检查网络。' : '和小熊老师的连接断开了。');
    };
  }

  stop() {
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    this.#clearSilenceTimer();
    this.#connectArgs = null;
    this.#sessionId = '';
    const ws = this.#ws;
    this.#ws = null;
    try { ws?.close(); } catch { /* already closed */ }
    this.#resetPresentation();
    this.audio.stop();
    if (this.state.phase !== 'idle') this.#set({ phase: 'ended' });
  }

  /** Typed input, or a suggestion the child tapped. */
  say(text) {
    const value = String(text).trim().slice(0, 1000);
    if (!value || !this.canTalk) return false;
    // The server drops a sentence it was still hearing when typed text arrives.
    if (this.state.phase === 'hearing') this.audio.resetDetection();
    this.#interruptIfNeeded();
    this.#turn += 1;
    this.#set({ heard: value, notice: '', looking: false, phase: 'thinking' });
    this.#send({ type: 'input.text', text: value, turn: this.#turn });
    return true;
  }

  /** The photo the teacher asked for, a base64 JPEG: the teacher looks at it and answers. */
  sendPhoto(image) {
    if (this.state.phase !== 'camera' || !this.#ws || typeof image !== 'string' || !image) return false;
    this.#resetPresentation();
    this.audio.resetDetection();
    this.#turn += 1;
    this.#set({ heard: '拍了一张照片', notice: '', caption: '', looking: true, phase: 'thinking' });
    this.#send({ type: 'input.image', image, turn: this.#turn });
    return true;
  }

  /** The child closed the camera without taking a photo, or no photo could be taken. */
  cancelPhoto(notice = '不拍啦。想让小熊看的时候，再说“帮我拍一下”。') {
    if (this.state.phase !== 'camera') return;
    this.audio.resetDetection();
    this.#set({ notice, caption: '', phase: 'listening' });
  }

  /** The child tapped the bear while it was talking or thinking: stop and listen. */
  interrupt() {
    if (!['speaking', 'thinking'].includes(this.state.phase)) return;
    this.#interruptIfNeeded();
    this.#minTurn = this.#turn + 1; // also drops the reply to a sentence that is still being recognized
    this.#set({ phase: 'listening' });
  }

  setMuted(muted) {
    this.audio.muted = muted;
    if (muted && this.state.phase === 'hearing') this.#cancelHearing();
    if (muted && this.state.enrollment?.reading) { this.#send({ type: 'input.audio.cancel' }); this.#enroll({ reading: false }); }
    this.#set({ muted });
  }

  // ---------- voiceprint enrollment ----------

  #enroll(patch) { if (this.state.enrollment) this.#set({ enrollment: { ...this.state.enrollment, ...patch } }); }

  #beginEnrollment() {
    this.#set({ phase: 'enrolling', enrollment: { sentences: [], needed: 3, count: 0, reading: false, checking: false, hint: '' } });
    this.#send({ type: 'voiceprint.enroll.start' });
    this.#awaitEnrollment(true);
  }

  /** Waits at most ENROLL_WAIT_MS for the server; then enrollment is given up and the conversation goes on. */
  #awaitEnrollment(waiting) {
    clearTimeout(this.#enrollTimer);
    this.#enrollTimer = null;
    if (!waiting) return;
    this.#enrollTimer = setTimeout(() => {
      this.#enrollTimer = null;
      if (this.state.phase !== 'enrolling') return;
      this.#send({ type: 'voiceprint.enroll.cancel' });
      this.#finishEnrollment('这次没录好声音，先直接聊吧。下次进来再录。');
    }, ENROLL_WAIT_MS);
  }

  /** The child would rather not read now: this conversation hears everyone; the tablet asks again next time. */
  skipEnrollment() {
    if (this.state.phase !== 'enrolling') return;
    this.#send({ type: 'voiceprint.enroll.cancel' });
    this.#finishEnrollment('这次先不录。旁边有人说话，小熊也会听到。');
  }

  #finishEnrollment(notice) {
    this.#awaitEnrollment(false);
    this.#wantsEnrollment = false;
    this.audio.resetDetection();
    this.#set({ enrollment: null, notice, ...(this.state.phase === 'enrolling' ? { phase: 'listening' } : {}) });
  }

  // ---------- mic events ----------

  #speechStarted() {
    if (this.state.phase === 'enrolling') {
      const enrollment = this.state.enrollment;
      if (enrollment && !enrollment.checking && enrollment.sentences.length) this.#enroll({ reading: true, hint: '' });
      return;
    }
    // While the camera counts down the child is arranging the paper, not talking to the bear.
    if (!this.state.voiceInput || !this.canTalk || this.state.phase === 'camera') return;
    const phase = this.state.phase;
    // VAD alone is not enough: coughs, doors and other speakers can cross its level threshold.
    this.#candidatePhase = this.#response >= 0 && ['speaking', 'thinking'].includes(phase) ? phase : null;
    if (this.#candidatePhase && this.#voiceprintActive && phase === 'speaking') {
      // With voiceprint on, pause playback immediately instead of waiting 1.5 s; if rejected as another voice, `#resume()` replays.
      this.#hold();
      this.#candidatePhase = null;
    } else if (!this.#candidatePhase) {
      this.#interruptIfNeeded();
    }
    this.#set({ heard: '', notice: '', phase: 'hearing' });
    clearTimeout(this.#wordsTimer);
    this.#wordsTimer = setTimeout(() => {
      if (this.state.phase === 'hearing' && !this.state.heard.trim()) this.#cancelHearing();
    }, NO_WORDS_MS);
  }

  /** Pauses the reply while the child may be talking; `#confirmInterrupt` or `#resume` follows. */
  #hold() {
    this.#held = { turn: this.#turn };
    this.#playToken += 1; // ended callbacks of what was playing no longer count
    clearTimeout(this.#waitTimer);
    this.audio.stopPlayback();
    this.audio.strict = false;
    this.#outstanding = 0;
    this.state.caption = '';
  }

  /** Words were heard: the held reply is cancelled, as a tap on the bear would. */
  #confirmInterrupt() {
    if (!this.#held) return;
    this.#held = null;
    this.#interruptIfNeeded();
  }

  /** Nothing was said after all: the bear repeats the segment it was on and goes on with the reply. */
  #resume() {
    if (!this.#held) return;
    this.#held = null;
    const index = this.#presenting, segment = index === null ? null : this.#segments.get(index);
    if (!segment) {
      this.#set({ phase: 'thinking' });
      this.#presentNextIfReady();
      return;
    }
    this.audio.strict = true;
    Object.assign(segment, { played: false, waiting: false, waited: false, chunks: [] });
    this.#set({ phase: 'speaking', caption: segment.speech, awaiting: segment.awaits });
    for (const chunk of segment.all) this.#schedule(chunk, segment);
    this.#finishIfPlayed();
  }

  #speechEnded() {
    if (this.state.phase === 'enrolling') {
      if (!this.state.enrollment?.reading) return;
      this.#enroll({ reading: false, checking: true });
      this.#send({ type: 'input.audio.end' });
      this.#awaitEnrollment(true);
      return;
    }
    if (!this.state.voiceInput || this.state.phase !== 'hearing') return;
    clearTimeout(this.#wordsTimer);
    this.#turn += 1;
    this.#send({ type: 'input.audio.end', turn: this.#turn });
    // Wait for the recognizer to return words or an empty result before pausing the teacher.
    if (!this.#candidatePhase) this.#set({ phase: 'thinking' });
  }

  /** Drops the sentence being heard (muted mid-sentence, or the mic went away). */
  #cancelHearing() {
    this.#send({ type: 'input.audio.cancel' });
    this.audio.resetDetection();
    const prior = this.#candidatePhase;
    this.#candidatePhase = null;
    this.#set({ heard: '', phase: prior ?? 'listening' });
    if (!prior) this.#resume();
  }

  #interruptIfNeeded() {
    // The server has usually generated the whole reply already; tell it how far the child actually got.
    if (this.#response >= 0) this.#send({ type: 'response.cancel', response: this.#response, played: this.#started });
    this.#resetPresentation();
    this.state.caption = '';
  }

  // ---------- server events ----------

  #handle(event) {
    const phase = this.state.phase;
    /** This event is about the latest sentence, and the child has not interrupted or started talking since. */
    const wanted = (event.turn === this.#turn && this.#turn >= this.#minTurn && phase !== 'hearing')
      || (this.#held !== null && event.turn === this.#held.turn); // the reply on hold keeps arriving
    switch (event.type) {
      case 'session.ready':
        this.#sessionId = typeof event.session_id === 'string' ? event.session_id : '';
        this.#reconnectAttempt = 0;
        this.#wantsEnrollment = event.voiceprint?.enabled === true && event.voiceprint?.enrolled !== true;
        this.#voiceprintActive = event.voiceprint?.enabled === true && event.voiceprint?.enrolled === true;
        if (event.resumed && Array.isArray(event.board)) {
          this.onBoard?.([{ op: 'clear' }, ...event.board.map(el => ({ op: 'add', el }))]);
        }
        this.#startAudio(Boolean(event.audio?.input), event.audio?.output?.sample_rate ?? 24000, event.resumed === true);
        break;
      case 'filler':
        if (event.response !== this.#response || this.#presenting !== null || this.#held) break;
        if (typeof event.speech === 'string' && event.speech) {
          this.#fillerPlaying = true;
          this.#set({ caption: event.speech });
        }
        break;
      case 'voiceprint.enroll.ready':
        if (phase !== 'enrolling') break;
        this.#awaitEnrollment(false);
        const sentences = Array.isArray(event.sentences) ? event.sentences.filter(text => typeof text === 'string' && text) : [];
        // Nothing to read means nothing can be enrolled: talk now rather than wait on a sentence that never comes.
        if (!sentences.length) {
          this.#send({ type: 'voiceprint.enroll.cancel' });
          this.#finishEnrollment('这次没录好声音，先直接聊吧。下次进来再录。');
          break;
        }
        this.#enroll({ sentences, needed: Number.isInteger(event.needed) ? Math.min(Math.max(event.needed, 1), 10) : 3 });
        break;
      case 'voiceprint.enroll.sample': {
        if (phase !== 'enrolling') break;
        const count = Number.isInteger(event.count) ? event.count : this.state.enrollment?.count ?? 0;
        const needed = this.state.enrollment?.needed ?? 3;
        const allRead = Boolean(event.ok) && count >= needed;
        this.#enroll({ checking: false, count, hint: sampleHint(event, allRead) });
        this.#awaitEnrollment(allRead); // all read: the voiceprint is being saved, `done` or `failed` comes next
        break;
      }
      case 'voiceprint.enroll.failed':
        if (phase !== 'enrolling') break;
        this.#awaitEnrollment(false);
        if (event.reason === 'inconsistent') this.#enroll({ checking: false, count: 0, hint: '要你自己读哦，旁边别人别说话。我们从第一句再来一遍。' });
        else this.#finishEnrollment('');
        break;
      case 'voiceprint.enroll.done':
        // Only for the enrollment on screen: a late one after 先跳过 or a lost mic must not claim filtering is on.
        if (phase !== 'enrolling' || !this.state.enrollment) break;
        this.#finishEnrollment('小熊记住你的声音啦！现在只听你说话。');
        break;
      case 'input.rejected':
        // Another person's voice (voiceprint): dropped like noise; the bear carries on.
        if (phase === 'hearing') this.#cancelHearing();
        break;
      case 'input.transcript.partial':
        if (phase === 'hearing' && typeof event.text === 'string') {
          if (event.text.trim()) {
            if (this.#candidatePhase) { this.#hold(); this.#candidatePhase = null; }
            this.#confirmInterrupt();
          }
          this.#set({ heard: event.text });
        }
        break;
      case 'input.speech_end':
        // The recognizer heard the sentence end, often before the mic level drops (a noisy room, a quiet voice).
        if (phase === 'hearing') { this.audio.resetDetection(); this.#speechEnded(); }
        break;
      case 'input.transcript.final':
        if (phase === 'hearing' && event.turn === this.#turn && String(event.text ?? '').trim()) {
          if (this.#candidatePhase) { this.#hold(); this.#candidatePhase = null; }
          this.#confirmInterrupt();
          this.#set({ heard: event.text ?? '', phase: 'thinking' });
          break;
        }
        if (this.#held && event.turn === this.#turn) this.#confirmInterrupt(); // words, though no partial came first
        if (event.turn === this.#turn && this.#turn >= this.#minTurn && phase !== 'hearing') this.#set({ heard: event.text ?? this.state.heard, phase: 'thinking' });
        break;
      case 'input.transcript.empty':
        if (event.turn !== this.#turn) break;
        if (phase === 'hearing' && this.#candidatePhase) {
          const prior = this.#candidatePhase;
          this.#candidatePhase = null;
          this.#set({ phase: prior });
          break;
        }
        if (phase !== 'thinking') break;
        if (this.#held) this.#resume(); else this.#set({ phase: 'listening' });
        break;
      case 'response.start':
        if (!Number.isInteger(event.response)) break;
        if (!wanted) { this.#send({ type: 'response.cancel', response: event.response, played: 0 }); break; }
        if (this.#held) { this.#response = event.response; break; } // keep the reply, but the child is still talking
        this.#resetPresentation();
        this.#response = event.response;
        this.#set({ phase: 'thinking', looking: false });
        break;
      case 'segment':
        if (event.response !== this.#response || !Number.isInteger(event.index)) break;
        this.#segments.set(event.index, { speech: event.speech ?? '', ops: Array.isArray(event.board) ? event.board : [],
          awaits: event.await === true, ends: event.end === true, photo: event.photo === true, chunks: [], all: [], audioDone: false, hasAudio: false, played: false, waiting: false, waited: false });
        this.#presentNextIfReady();
        break;
      case 'segment.audio.done': {
        const segment = event.response === this.#response ? this.#segments.get(event.index) : null;
        if (!segment) break;
        segment.audioDone = true;
        segment.hasAudio = event.audio === true;
        if (this.#presenting === event.index) this.#finishIfPlayed();
        break;
      }
      case 'response.done':
        if (event.response !== this.#response) break;
        this.#responseDone = true;
        if (this.#presenting === null) this.#presentNextIfReady();
        break;
      case 'error':
        if (event.turn !== undefined && event.turn !== this.#turn) break; // about a sentence the child has moved on from
        this.#handleError(event.code);
        break;
      default: break;
    }
  }

  #handleAudio(frame) {
    if (frame.byteLength <= 4 || this.#response < 0) return;
    const response = (frame[0] << 8) | frame[1], index = (frame[2] << 8) | frame[3];
    if (response !== (this.#response & 0xffff)) return;
    const pcm = frame.subarray(4);
    if (index === 0xffff) {
      if (this.#presenting === null && !this.#held) {
        this.#fillerPlaying = true;
        this.audio.play(pcm, () => { this.#fillerPlaying = false; });
      }
      return;
    }
    const segment = this.#segments.get(index);
    if (!segment) return;
    segment.all.push(pcm); // kept so a paused segment can be said again
    if (this.#presenting === index && !this.#held) this.#schedule(pcm, segment); else segment.chunks.push(pcm);
  }

  #handleError(code) {
    switch (code) {
      case 'child_not_found': case 'session_not_started':
        this.#fail('找不到这个孩子的资料，请家长检查设置。'); break;
      case 'guardian_consent_required':
        this.#fail('请先让爸爸妈妈在家长端开启并同意使用小熊老师。'); break;
      case 'daily_limit_reached':
        this.#fail('今天和小熊一起学够时间啦，保护眼睛休息一下，明天再来吧！'); break;
      case 'teacher_model_not_configured':
        this.#fail('服务器还没有配置小熊老师的 AI 模型。'); break;
      case 'asr_not_configured':
        this.audio.resetDetection();
        this.#set({ voiceInput: false, notice: '服务器还没有配置语音识别，可以先打字和小熊说话。', phase: 'listening' }); break;
      case 'rate_limited': this.#recoverable('说得太快啦，休息一下再问。'); break;
      case 'asr_unavailable': this.#recoverable('刚才没听清，再说一遍好吗？'); break;
      case 'invalid_image': this.#recoverable('这张照片没传好，再说一次“帮我拍一下”吧。'); break;
      case 'voiceprint_unavailable': this.#finishEnrollment(''); break;
      default: this.#recoverable('小熊刚才走神了，再说一遍吧。');
    }
  }

  #fail(message) {
    const ws = this.#ws;
    this.#ws = null;
    try { ws?.close(); } catch { /* already closed */ }
    this.#resetPresentation();
    this.audio.stop();
    this.#set({ phase: 'failed', failure: message, awaiting: false, voiceInput: false, looking: false });
  }

  /** Shows a hint and goes back to listening, unless the child is already saying the next sentence. */
  #recoverable(message) {
    if (this.state.phase === 'hearing') { this.#set({ notice: message }); return; }
    this.#resetPresentation();
    this.#set({ notice: message, looking: false, phase: 'listening' });
  }

  async #startAudio(serverHears, outputRate, resumed = false) {
    const ws = this.#ws;
    let voiceInput = serverHears, notice = resumed ? '连回来啦，我们接着讲！' : '';
    if (serverHears && !TeacherAudio.captureSupported) {
      voiceInput = false;
      notice = window.isSecureContext ? '这个浏览器不支持麦克风，可以先打字。' : '这个地址不是 HTTPS，浏览器不让用麦克风，可以先打字。';
    }
    try {
      await this.audio.start({ capture: voiceInput, outputRate });
    } catch (error) {
      voiceInput = false;
      notice = error?.name === 'NotAllowedError' ? '没有麦克风权限，可以先打字。家长可以在浏览器的网站设置里打开。' : '麦克风启动失败，可以先打字和小熊说话。';
    }
    if (this.#ws !== ws || !ws) return; // closed while the permission prompt was up
    this.audio.muted = this.state.muted;
    const connecting = this.state.phase === 'connecting';
    // The parent turned voiceprint on but the child cannot enroll without a mic: say so rather than skip it silently.
    if (connecting && serverHears && !voiceInput && this.#wantsEnrollment) notice = pendingEnrollment(notice);
    this.#set({ voiceInput, notice, phase: connecting ? 'listening' : this.state.phase });
    if (connecting && voiceInput && this.#wantsEnrollment) this.#beginEnrollment();
  }

  // ---------- presentation ----------

  #presentNextIfReady() {
    if (this.#presenting !== null || this.#held) return;
    const index = this.#nextIndex, segment = this.#segments.get(index);
    if (!segment) {
      if (this.#responseDone) {
        this.#response = -1;
        this.audio.strict = false;
        if (['speaking', 'thinking'].includes(this.state.phase)) this.#set({ phase: 'listening' });
      }
      return;
    }
    if (this.#fillerPlaying) {
      this.#fillerPlaying = false;
      this.audio.stopPlayback();
    }
    this.#presenting = index;
    this.#started = index + 1;
    this.audio.strict = true;
    this.#set({ phase: 'speaking', caption: segment.speech, awaiting: segment.awaits });
    if (segment.ops.length) this.onBoard?.(segment.ops);
    const chunks = segment.chunks;
    segment.chunks = [];
    for (const chunk of chunks) this.#schedule(chunk, segment);
    this.#finishIfPlayed();
  }

  #schedule(pcm, segment) {
    const token = this.#playToken;
    const queued = this.audio.play(pcm, () => {
      if (token !== this.#playToken) return;
      this.#outstanding -= 1;
      this.#finishIfPlayed();
    });
    if (queued) { this.#outstanding += 1; segment.played = true; }
  }

  #finishIfPlayed() {
    if (this.#held) return;
    const index = this.#presenting, segment = this.#segments.get(index);
    if (index === null || !segment || !segment.audioDone || this.#outstanding > 0) return;
    if (!(segment.hasAudio && segment.played) && !segment.waited) {
      // Nothing was heard for this segment (no TTS, or sound is blocked): leave it up long enough to read.
      if (segment.waiting) return;
      segment.waiting = true;
      const token = this.#playToken;
      this.#waitTimer = setTimeout(() => {
        if (token !== this.#playToken) return;
        segment.waited = true;
        this.#finishIfPlayed();
      }, Math.max(1500, segment.speech.length * 220));
      return;
    }
    this.#segments.delete(index);
    this.#presenting = null;
    this.#nextIndex = index + 1;
    if (segment.ends) { // the goodbye has been heard: the conversation is over
      this.stop();
      this.onEnded?.();
      return;
    }
    if (segment.photo) { // the teacher asked to see the paper: nothing comes after this segment
      this.#resetPresentation();
      this.audio.resetDetection();
      this.#set({ phase: 'camera', caption: segment.speech });
      this.onPhotoRequest?.();
      return;
    }
    this.#presentNextIfReady();
  }

  #resetPresentation() {
    this.#playToken += 1;
    clearTimeout(this.#waitTimer);
    this.audio.stopPlayback();
    this.audio.strict = false;
    this.#response = -1;
    this.#segments.clear();
    this.#presenting = null; this.#nextIndex = 0; this.#outstanding = 0; this.#responseDone = false; this.#started = 0;
    this.#held = null;
    this.state.awaiting = false;
  }

  #send(value) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(value));
  }
}
