#!/usr/bin/env node
// Replays the voice lab's recordings to a running teacher server, as a tablet would: in real time, 40 ms at a time,
// with the web client's own detector (web/teacher/vad.mjs) deciding when a sentence starts and ends, and ending it
// early when the server says the recognizer heard the end (`input.speech_end`). For each recording it measures:
//   - recognition: character error rate against what was really said (text-score.mjs), and the keywords that came through
//   - turns: a sentence with a thinking pause must stay one turn; noise must not become a turn; short answers must be heard
//   - latency: from the moment the speaker really stopped (from the audio level) to the first audio of the reply,
//     split into waiting for the end of the sentence, recognition, and the rest (model + speech synthesis)
// Each reply is cancelled once its first audio arrives (unless --full), so a run costs little model and TTS time.
//
// The server sends the audio to its speech recognizer (Volcengine) and the words to its model (DeepSeek), as it does
// when a child talks to 小熊: a replay uploads the recordings. It runs only with --upload, which says the families who
// recorded agreed to that (docs/releases/phase1.md has the wording).
//
// Run it against a server on this Mac (npm start, same .env as production, its own DATA_DIR), not the real one:
//   PARENT_BOOTSTRAP_TOKEN=… node eval/replay.mjs --setup http://127.0.0.1:8787
//     makes a device and a test child 回放测试 (voiceprint and recording off) and keeps them in <lab>/replay.json
//   node eval/replay.mjs --upload [--lab ~/littlebear-voice-lab] [--kind pause] [--source prompted] [--limit 20] [--full]
//     (or REPLAY_TOKEN=… --child <id> --url wss://…/v1/teacher for another server and child)
// Tokens and audio go over plain http:// or ws:// only to this Mac; any other server needs https:// or wss://.
//
// The report quotes what was said, so it is written to <lab>/reports, never to the repo.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { VoiceActivityDetector } from '../../web/teacher/vad.mjs';
import { NO_WORDS_MS } from '../../web/teacher/session.mjs';
import { TEACHER_PATH } from '../src/teacher.mjs';
import { CHUNK_MS, chunksOf, isMain, labSamples, levelOfChunk, percentile, plain, PREROLL_CHUNKS, readWav, roomNoise, speechBounds,
  writePrivateReport } from './audio-tools.mjs';
import { cer, corpusCer, keywordHits, normalize } from './text-score.mjs';

const LEAD_MS = 600, TRAIL_MS = 2500, OPEN_MS = 10_000;

/** Whether a URL may carry a token or a child's voice: encrypted, or to this machine only. */
export function safeTarget(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol === 'https:' || url.protocol === 'wss:') return true;
  return (url.protocol === 'http:' || url.protocol === 'ws:') && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, ms) => { const end = Date.now() + ms; while (!predicate()) { if (Date.now() > end) return false; await sleep(5); } return true; };
const hasWords = text => Boolean(String(text ?? '').trim());

/**
 * Sends one recording through a fresh conversation and reports what happened. Times are in the recording's own
 * milliseconds (`speed` > 1 sends faster than real time, for tests; latencies are then scaled back).
 * Each sentence sent is followed by turn number: its words (or an empty answer), the reply the server started for it,
 * and that reply's first audio. What did not come back in time is listed in `incomplete`, errors in `errors`.
 */
/** A recording that could not be replayed at all (unreadable, removed meanwhile): a failed row, not a stopped run. */
export function failedRow(sample, message) {
  return { file: sample.file, source: sample.source, kind: sample.kind, speaker: sample.speaker, said: sample.said,
    before: sample.before ?? [], after: sample.after ?? [], utterances: 0, finals: [], empties: 0, cancels: 0, rejected: 0,
    ends: [], errors: [], incomplete: [], error: message, heard: '', cer: 1, keywords: keywordHits(sample.keywords, ''), pass: false };
}

export async function replayOne(sample, { url, token, childId, speed = 1, full = false, timeoutMs = 20_000 }) {
  let pcm;
  try { pcm = readWav(sample.path); } catch (error) { return failedRow(sample, `读不了录音：${error.message}`); }
  const audio = Buffer.concat([roomNoise(LEAD_MS), pcm, roomNoise(TRAIL_MS, 7)]);
  const bounds = speechBounds(pcm);
  const speechEnd = bounds ? bounds.endMs + LEAD_MS : null;
  const out = { file: sample.file, source: sample.source, kind: sample.kind, speaker: sample.speaker, said: sample.said,
    before: sample.before ?? [], after: sample.after ?? [], seconds: +(pcm.length / 32_000).toFixed(2), utterances: 0, finals: [], empties: 0, cancels: 0,
    rejected: 0, ends: [], errors: [], incomplete: [], error: null };

  const ws = new WebSocket(url, ['littlebear.teacher.v1', `littlebear.token.${token}`]);
  ws.binaryType = 'arraybuffer';
  let started = 0;
  const now = () => (Date.now() - started) * speed;
  // Once the connection is gone nothing more is sent or waited for: the recording ends as an error, not a timeout.
  let lost = null;
  const send = value => { if (!lost) ws.send(JSON.stringify(value)); };
  const sendAudio = chunk => { if (!lost) ws.send(chunk); };
  let ready = false, sessionError = null;

  // The tablet's side: the detector, the sentence being sent, and what came back for each turn.
  const detector = new VoiceActivityDetector();
  const preroll = [];
  let speaking = false, turn = 0, startedAt = 0, wordsInSentence = false;
  /** @type {Map<number, {turn: number, by: string, at: number, final?: {text: string, at: number}, empty?: boolean, error?: string, response?: number, firstAudio?: number, done?: boolean, superseded?: boolean}>} */
  const turns = new Map();
  const responses = new Map(); // reply number (as in audio frames, 16 bits) → turn
  const endSentence = by => {
    speaking = false; turn += 1;
    const record = { turn, by, at: now(), from: startedAt };
    turns.set(turn, record); out.ends.push(record);
    send({ type: 'input.audio.end', turn });
  };
  /** Drops the sentence being heard, as the tablet does (`#cancelHearing`): the detector starts over. */
  const cancelSentence = () => {
    send({ type: 'input.audio.cancel' });
    detector.reset(); preroll.length = 0; speaking = false; out.cancels += 1;
  };
  const latestTurnWithWords = () => [...turns.values()].reverse().find(record => hasWords(record.final?.text));

  /** A frame the protocol does not allow: the recording fails as a lost connection, the run goes on. */
  const broken = what => { lost ??= `bad frame from the server (${what})`; try { ws.close(); } catch { /* closed */ } };
  ws.onmessage = ({ data }) => {
    if (typeof data !== 'string') {
      // Audio frames start with the reply's number (2 bytes, big-endian), then the segment's.
      if (!(data instanceof ArrayBuffer) || data.byteLength < 4) return broken('short audio');
      const response = new DataView(data).getUint16(0);
      const record = turns.get(responses.get(response));
      if (record && record.firstAudio === undefined) {
        record.firstAudio = now();
        // One frame is enough to time it. Nothing of it was heard (`played: 0`): the server forgets the reply and any
        // question in it, so the next piece of a split take is not taken as an answer to it.
        if (!full) send({ type: 'response.cancel', response: record.response, played: 0 });
      }
      return;
    }
    let event;
    try { event = JSON.parse(data); } catch { return broken('not JSON'); }
    if (event === null || typeof event !== 'object' || typeof event.type !== 'string') return broken('no type');
    switch (event.type) {
      // A server without a speech recognizer says so (no audio input): nothing it does with the audio means anything.
      case 'session.ready': if (event.audio?.input) ready = true; else sessionError = 'no speech recognizer on the server (audio.input is null)'; break;
      case 'input.transcript.partial': if (speaking && hasWords(event.text)) wordsInSentence = true; break;
      // The recognizer heard the end: the tablet ends the sentence at once, not at its next mic chunk.
      case 'input.speech_end': if (speaking) { detector.reset(); preroll.length = 0; endSentence('asr'); } break;
      // Another voice (voiceprint): the tablet drops the sentence and listens afresh.
      case 'input.rejected': out.rejected += 1; if (speaking) cancelSentence(); break;
      case 'input.transcript.final': {
        const record = turns.get(event.turn);
        const final = { turn: event.turn, text: event.text, at: now() };
        out.finals.push(final);
        if (record) record.final = final;
        break;
      }
      case 'input.transcript.empty': out.empties += 1; if (turns.has(event.turn)) turns.get(event.turn).empty = true; break;
      case 'response.start': {
        // A newer reply silently stops the one before: that one ends here, with no done and no error.
        for (const earlier of turns.values()) if (earlier.turn !== event.turn && earlier.response !== undefined && !earlier.done) earlier.superseded = true;
        const record = turns.get(event.turn);
        if (record) { record.response = event.response; responses.set(event.response & 0xffff, event.turn); }
        break;
      }
      case 'response.done': { const record = turns.get(responses.get(event.response & 0xffff)); if (record) record.done = true; break; }
      case 'error': {
        if (!ready) { sessionError = event.code; break; }
        // Recognition errors name their turn; a model error belongs to the latest reply.
        const record = turns.get(event.turn) ?? latestTurnWithWords();
        out.errors.push({ code: event.code, turn: record?.turn ?? null });
        if (record) record.error = event.code;
        break;
      }
      default: break;
    }
  };
  try {
    let finished = false;
    let opening;
    await new Promise((resolve, reject) => {
      // A server that takes the connection but never finishes the upgrade fails this recording, not the run.
      opening = setTimeout(() => { lost ??= 'connection did not open'; reject(new Error('connection did not open in time')); try { ws.close(); } catch { /* closed */ } }, OPEN_MS);
      ws.onopen = resolve;
      ws.onerror = () => { lost ??= 'connection error'; reject(new Error('could not connect')); };
      ws.onclose = event => { if (!finished) lost ??= `connection closed (${event.code})`; reject(new Error(`closed ${event.code}`)); };
    }).finally(() => clearTimeout(opening));
    const gone = () => { if (lost) throw new Error(lost); };
    send({ type: 'session.start', childId });
    await until(() => ready || sessionError || lost, 10_000);
    gone();
    if (!ready) throw new Error(`session did not start: ${sessionError ?? 'timeout'}`);

    started = Date.now();
    const chunks = chunksOf(audio);
    for (let i = 0; i < chunks.length; i++) {
      const due = started + ((i + 1) * CHUNK_MS) / speed; // a mic delivers a chunk once its 40 ms have passed
      if (due > Date.now()) await sleep(due - Date.now());
      gone();
      const chunk = chunks[i];
      const wasSpeaking = speaking;
      const event = detector.process(levelOfChunk(chunk), CHUNK_MS);
      if (event === 'start') {
        speaking = true; out.utterances += 1; startedAt = i * CHUNK_MS; wordsInSentence = false;
        for (const earlier of preroll) sendAudio(earlier);
        preroll.length = 0;
        sendAudio(chunk);
      } else if (wasSpeaking && speaking && event !== 'end') {
        sendAudio(chunk);
        if (!wordsInSentence && i * CHUNK_MS - startedAt >= NO_WORDS_MS) cancelSentence(); // no words: dropped like a cough
      } else if (event === 'end' && wasSpeaking && speaking) {
        endSentence('mic'); // the chunk that ended it is not sent
      } else if (!speaking) {
        preroll.push(chunk);
        if (preroll.length > PREROLL_CHUNKS) preroll.shift();
      }
    }
    if (speaking) endSentence('mic');

    // Every sentence sent gets words, an empty answer or an error.
    const answered = record => record.final || record.empty || record.error;
    const settled = await until(() => lost || [...turns.values()].every(answered), timeoutMs / speed);
    gone();
    if (!settled) {
      for (const record of turns.values()) if (!answered(record)) out.incomplete.push(`第 ${record.turn} 句没有识别结果`);
    }
    // Every sentence with words gets a reply: its first audio, or the reply ends (or fails) without any.
    const spoken = [...turns.values()].filter(record => hasWords(record.final?.text));
    // A reply stopped by a newer one is over too: only the newest reply is waited for to the end.
    const replied = record => record.firstAudio !== undefined || record.done || record.error || record.superseded;
    const answeredAll = await until(() => lost || spoken.every(replied), timeoutMs / speed);
    gone();
    if (!answeredAll) {
      for (const record of spoken) if (!replied(record)) out.incomplete.push(`第 ${record.turn} 句没有等到回复`);
    }
    for (const record of spoken) {
      if (record.done && record.firstAudio === undefined && !record.error && !record.superseded) out.incomplete.push(`第 ${record.turn} 句的回复没有声音`);
    }
    if (full) {
      const over = await until(() => lost || spoken.every(record => record.done || record.error || record.superseded), 60_000);
      gone();
      if (!over) out.incomplete.push('回复没有说完');
    }
    finished = true;
  } catch (error) {
    out.error = error.message;
  } finally {
    try { ws.close(); } catch { /* closed */ }
  }

  // In turn order: recognition of a later piece can come back first.
  out.finals.sort((a, b) => a.turn - b.turn);
  out.heard = out.finals.map(f => f.text).join('');
  const score = cer(sample.said, out.heard);
  Object.assign(out, { cer: score.cer, charErrors: score.errors, length: score.length, keywordList: sample.keywords ?? [],
    keywords: keywordHits(sample.keywords, out.heard) });
  // Latency belongs to the last sentence, and only when that sentence was heard, answered, and held the end of the
  // speech: a last word the detector never started on leaves an earlier sentence last, which would time too short.
  const last = out.ends.at(-1);
  const coversEnd = last && speechEnd !== null && last.from <= speechEnd && last.at >= speechEnd - 2 * CHUNK_MS;
  if (last && speechEnd !== null && !coversEnd) out.latencyNote = '最后说的话没有被送出，不计延迟';
  if (coversEnd && hasWords(last.final?.text)) {
    out.endpointMs = Math.round(last.at - speechEnd);
    out.endpointBy = last.by;
    out.asrMs = Math.round(last.final.at - last.at);
    if (last.firstAudio !== undefined) { out.feltMs = Math.round(last.firstAudio - speechEnd); out.replyMs = Math.round(last.firstAudio - last.final.at); }
  }
  out.ends = out.ends.map(({ turn: n, by, at, from }) => ({ turn: n, by, from, at }));
  out.pass = passes(out);
  return out;
}

/**
 * Recordings that should produce no words: noise, and a captured sentence labelled blank (the lab's "nobody spoke").
 * A captured sentence labelled 嗯 was speech, even though scoring drops the filler.
 */
const silent = result => result.kind === 'noise' || (result.source === 'captured' && !String(result.said ?? '').trim());

/** What a heard recording must contain to pass, by kind; missing ones are listed in the report. */
export function required(result) {
  if (result.kind === 'pause') return [...(result.before ?? []), ...(result.after ?? [])];
  if (result.kind === 'asr' && result.source === 'prompted') return result.keywordList ?? [];
  return [];
}

/**
 * A prompted short answer is heard right when one sentence was heard and it is the answer itself, whole: 十六 is not
 * 十五, and 不对 is not 对.
 */
const shortAnswer = result => result.kind === 'short' && result.source === 'prompted';
const heardShort = result => {
  const spoken = result.finals.filter(f => hasWords(f.text));
  return result.ends.length === 1 && spoken.length === 1 && normalize(spoken[0].text) === normalize(result.said);
};
/** A recognition prompt without keywords (an older lab index) passes on its character error rate instead. */
export const MAX_CER = 0.3;

/** Whether a recording did what its kind is for; one that did not finish (error, timeout) never passes. */
export function passes(result) {
  if (result.error || result.errors.length || result.incomplete.length) return false;
  const words = result.finals.filter(f => hasWords(f.text)).length;
  // Nobody spoke: nothing may be sent as a sentence at all, even one the recognizer then found empty.
  if (silent(result)) return result.ends.length === 0 && words === 0;
  if (words < 1) return false;
  if (shortAnswer(result)) return heardShort(result);
  // A pause must stay one turn, holding words from both sides of it.
  if (result.kind === 'pause' && (result.ends.length !== 1 || words !== 1)) return false;
  if (result.kind === 'asr' && result.source === 'prompted' && !required(result).length) return result.cer <= MAX_CER;
  return keywordHits(required(result), result.heard).missed.length === 0;
}

/** Text from a label or the recognizer as one Markdown table cell, shown as itself (audio-tools.mjs `plain`). */
export const cell = plain;

/** Why a recording failed, for the report: errors first, then a rejected voice, then a sentence dropped for having no words. */
function failureNote(result) {
  if (result.error) return result.error;
  if (result.errors.length) return result.errors.map(e => e.code).join('，');
  if (result.incomplete.length) return result.incomplete.join('；');
  if (result.rejected) return '声纹拒绝';
  if (result.cancels) return '没有字被丢掉';
  if ((result.kind === 'pause' || shortAnswer(result)) && result.ends.length > 1) return `一句被切成了 ${result.ends.length} 句`;
  if (silent(result)) {
    if (result.finals.some(f => hasWords(f.text))) return '没人说话却识别出了字';
    if (result.ends.length) return `没人说话却送出了 ${result.ends.length} 句`;
    return '';
  }
  if (!result.finals.some(f => hasWords(f.text))) return '没识别出字';
  if (shortAnswer(result) && !heardShort(result)) return `答案不对：应为“${result.said}”`;
  const missed = keywordHits(required(result), result.heard).missed;
  if (missed.length) return `缺了：${missed.join('、')}`;
  if (result.kind === 'asr' && result.source === 'prompted' && !required(result).length) return `字错误率 ${(result.cer * 100).toFixed(0)}%`;
  return '';
}

/**
 * The same, as a fixed category for the terminal: what was said and what was expected stay in the private report.
 */
function failureKind(result) {
  if (result.error || result.errors.length) return '出错';
  if (result.incomplete.length) return '没等到结果';
  if (result.rejected) return '声纹拒绝';
  if (result.cancels) return '没有字被丢掉';
  if (result.ends.length > 1 && !silent(result) && (result.kind === 'pause' || shortAnswer(result))) return '被切成几句';
  if (silent(result)) return '没人说话却有句子';
  if (!result.finals.some(f => hasWords(f.text))) return '没识别出字';
  if (shortAnswer(result)) return '答案不对';
  return '缺了要的字';
}

const ms = value => (value === null || value === undefined ? '—' : `${(value / 1000).toFixed(2)} s`);
const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(0)}%` : '—');
const KIND_NAMES = { asr: '识别', pause: '停顿', short: '短答', noise: '噪音', voice: '声纹句', captured: '真实对话' };

/** The report: one table by kind, latency percentiles, then each recording that failed. */
export function summarize(results, { title = '语音回放评测' } = {}) {
  const lines = [`# ${title}`, '', `共 ${results.length} 条录音。`, '', '## 按类别', '',
    '| 类别 | 条数 | 通过 | 字错误率 | 关键词 | 一句被切成几句 | 没人说话却送出句子 | 没人说话却识别出字 |', '|---|---|---|---|---|---|---|---|'];
  const kinds = [...new Set(results.map(r => r.kind))];
  for (const kind of kinds) {
    const group = results.filter(r => r.kind === kind);
    const spoken = group.filter(r => !silent(r));
    const keywords = spoken.flatMap(r => [...(r.keywords?.found ?? []).map(() => 1), ...(r.keywords?.missed ?? []).map(() => 0)]);
    const split = spoken.filter(r => r.ends.length > 1).length;
    const quiet = group.filter(silent);
    const noiseSent = quiet.length ? quiet.filter(r => r.ends.length > 0).length : null;
    const noiseWords = quiet.length ? quiet.filter(r => r.finals.some(f => hasWords(f.text))).length : null;
    lines.push(`| ${KIND_NAMES[kind] ?? plain(kind)} | ${group.length} | ${pct(group.filter(r => r.pass).length, group.length)} | ${spoken.length ? `${(corpusCer(spoken.map(r => ({ said: r.said, heard: r.heard }))) * 100).toFixed(1)}%` : '—'} | ${keywords.length ? pct(keywords.filter(Boolean).length, keywords.length) : '—'} | ${spoken.length ? `${split} / ${spoken.length}` : '—'} | ${noiseSent === null ? '—' : `${noiseSent} / ${quiet.length}`} | ${noiseWords === null ? '—' : `${noiseWords} / ${quiet.length}`} |`);
  }
  const timed = results.filter(r => r.feltMs !== undefined);
  lines.push('', '## 延迟（从真正说完算起）', '', `有回复声音的 ${timed.length} 条。说完判断由麦克风还是识别服务做出：${timed.filter(r => r.endpointBy === 'mic').length} / ${timed.filter(r => r.endpointBy === 'asr').length}。${results.some(r => r.latencyNote) ? `最后说的话没被送出、不计延迟的：${results.filter(r => r.latencyNote).length} 条。` : ''}`, '',
    '| | P50 | P90 | 最大 |', '|---|---|---|---|');
  for (const [name, key] of [['等说完', 'endpointMs'], ['识别出结果', 'asrMs'], ['模型和合成到第一段声音', 'replyMs'], ['孩子感受到的', 'feltMs']]) {
    const values = timed.map(r => r[key]);
    lines.push(`| ${name} | ${ms(percentile(values, 50))} | ${ms(percentile(values, 90))} | ${ms(values.length ? Math.max(...values) : null)} |`);
  }
  const over = timed.filter(r => r.feltMs > 2000).length;
  lines.push('', `感受超过 2 秒：${over} 条（${pct(over, timed.length)}）。`);
  const failed = results.filter(r => !r.pass);
  if (failed.length) {
    lines.push('', '## 没通过的', '', '| 录音 | 类别 | 实际说的 | 识别出的 | 分成几句 | 说明 |', '|---|---|---|---|---|---|');
    for (const r of failed) {
      lines.push(`| ${cell(r.file)} | ${KIND_NAMES[r.kind] ?? plain(r.kind)} | ${cell(r.said) || '（无）'} | ${cell(r.finals.map(f => f.text).join(' / ')) || '（无）'} | ${r.ends.length} | ${cell(failureNote(r))} |`);
    }
  }
  return lines.join('\n');
}

if (isMain(import.meta)) {
  const { values } = parseArgs({ options: { lab: { type: 'string' }, url: { type: 'string' }, setup: { type: 'string' },
    child: { type: 'string' }, kind: { type: 'string' }, source: { type: 'string' }, limit: { type: 'string' }, full: { type: 'boolean', default: false },
    upload: { type: 'boolean', default: false } } });
  const root = resolve((values.lab ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
  const saved = join(root, 'replay.json');
  if (values.setup) {
    const base = values.setup.replace(/\/$/, '');
    if (!safeTarget(base)) { console.error('The bootstrap token goes over http:// only to this Mac (localhost); use https:// for another server.'); process.exit(2); }
    const call = async (method, path, token, body) => {
      // `redirect: 'error'`: the bootstrap token in the body must not follow a redirect to another host.
      const response = await fetch(`${base}${path}`, { method, redirect: 'error', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${answer.error ?? ''}`);
      return answer;
    };
    const { deviceToken } = await call('POST', '/v1/devices/bootstrap', null, { token: process.env.PARENT_BOOTSTRAP_TOKEN ?? '', deviceId: randomUUID(), name: '回放评测' });
    const childId = randomUUID();
    await call('PUT', `/v1/children/${childId}`, deviceToken, { name: '回放测试', grade: 2 });
    mkdirSync(root, { recursive: true, mode: 0o700 });
    // A new 0600 file renamed over the old one: an existing replay.json's looser permissions never get the token.
    const temporary = `${saved}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify({ url: `${base.replace(/^http/, 'ws')}${TEACHER_PATH}`, token: deviceToken, childId }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, saved);
    } finally { rmSync(temporary, { force: true }); }
    console.log(`Ready: ${saved}.\nOnce the families whose recordings you replay agreed to the upload: npm run eval:replay -- --upload`);
    process.exit(0);
  }
  if (!values.upload) {
    console.error(['回放会把录音发给服务器配置的语音识别（火山引擎），把识别出的文字发给模型（DeepSeek），和孩子平时用小熊老师时一样。',
      '只回放家长同意过这一点的录音（同意书的写法见 docs/releases/phase1.md）。确认后加 --upload 再运行（npm run eval:replay -- --upload）。'].join('\n'));
    process.exit(2);
  }
  const stored = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : {};
  // The saved token belongs to the server it was made on: another server gets it only from REPLAY_TOKEN.
  const origin = value => { try { return new URL(value).origin; } catch { return null; } };
  if (values.url && stored.url && origin(values.url) !== origin(stored.url) && !process.env.REPLAY_TOKEN) {
    console.error(`${saved} is for ${origin(stored.url)}. For ${origin(values.url)}, set REPLAY_TOKEN (and --child).`);
    process.exit(2);
  }
  const token = process.env.REPLAY_TOKEN ?? stored.token, childId = values.child ?? stored.childId;
  values.url ??= stored.url ?? `ws://127.0.0.1:8787${TEACHER_PATH}`;
  if (!safeTarget(values.url)) { console.error(`${values.url}: a child's voice and the token go over ws:// only to this Mac; use wss:// for another server.`); process.exit(2); }
  if (!token || !childId) { console.error('Run --setup http://127.0.0.1:8787 first, or set REPLAY_TOKEN and --child.'); process.exit(2); }
  let samples = labSamples(root).filter(s => (!values.kind || s.kind === values.kind) && (!values.source || s.source === values.source));
  samples = samples.filter(s => s.source === 'prompted' || s.speaker === 'child'); // another person's captured sentence is for the voiceprint
  if (values.limit) samples = samples.slice(0, Number(values.limit));
  if (!samples.length) { console.error(`No recordings with a transcript in ${root}.`); process.exit(1); }
  console.log(`Replaying ${samples.length} recordings to ${values.url} (about ${Math.round(samples.reduce((n, s) => n + 6, 0) / 60)} min)…`);
  const results = [];
  for (const [i, sample] of samples.entries()) {
    let result;
    try { result = await replayOne(sample, { url: values.url, token, childId, full: values.full }); }
    catch (error) { result = failedRow(sample, error.message); } // one bad recording does not lose the others
    results.push(result);
    console.log(`${i + 1}/${samples.length} ${result.pass ? 'ok  ' : 'FAIL'} ${sample.kind.padEnd(8)} cer ${(result.cer * 100).toFixed(0).padStart(3)}%  felt ${ms(result.feltMs)}${result.pass ? '' : `  ${failureKind(result)}`}`);
  }
  const report = summarize(results);
  const written = writePrivateReport(root, 'replay', { md: `${report}\n`, jsonl: results.map(r => JSON.stringify(r)).join('\n') + '\n' });
  console.log(`\n${report.split('\n## 没通过的')[0]}\n\nFull report (quotes what was said): ${written.md}`);
}
