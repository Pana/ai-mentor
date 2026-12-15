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
// Run it against a server on this Mac (npm start, same .env as production, its own DATA_DIR), not the real one:
//   PARENT_BOOTSTRAP_TOKEN=… node eval/replay.mjs --setup http://127.0.0.1:8787
//     makes a device and a test child 回放测试 (voiceprint and recording off) and keeps them in <lab>/replay.json
//   node eval/replay.mjs [--lab ~/littlebear-voice-lab] [--kind pause] [--source prompted] [--limit 20] [--full]
//     (or REPLAY_TOKEN=… --child <id> --url ws://…/v1/teacher for another server and child)
//
// The report quotes what was said, so it is written to <lab>/reports, never to the repo.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { VoiceActivityDetector } from '../../web/teacher/vad.mjs';
import { CHUNK_MS, chunksOf, labSamples, levelOfChunk, percentile, PREROLL_CHUNKS, readWav, roomNoise, speechBounds } from './audio-tools.mjs';
import { cer, corpusCer, keywordHits } from './text-score.mjs';

const LEAD_MS = 600, TRAIL_MS = 2500;
const NO_WORDS_MS = 4000; // web/teacher/session.mjs: a sentence with no words after this long is dropped

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Sends one recording through a fresh conversation and reports what happened. Times are in the recording's own
 * milliseconds (`speed` > 1 sends faster than real time, for tests; latencies are then scaled back).
 */
export async function replayOne(sample, { url, token, childId, speed = 1, full = false, timeoutMs = 20_000 }) {
  const pcm = readWav(sample.path);
  const audio = Buffer.concat([roomNoise(LEAD_MS), pcm, roomNoise(TRAIL_MS, 7)]);
  const bounds = speechBounds(pcm);
  const speechEnd = bounds ? bounds.endMs + LEAD_MS : null;
  const out = { file: sample.file, source: sample.source, kind: sample.kind, speaker: sample.speaker, said: sample.said,
    seconds: +(pcm.length / 32_000).toFixed(2), utterances: 0, finals: [], empties: 0, cancels: 0, rejected: 0, ends: [], error: null };

  const ws = new WebSocket(url, ['littlebear.teacher.v1', `littlebear.token.${token}`]);
  ws.binaryType = 'arraybuffer';
  let started = 0;
  const now = () => (Date.now() - started) * speed;
  const events = [];
  // The reply that counts is the one to the last words heard: a sentence cut in two gets a reply to each piece.
  let firstAudio = null, replyDone = false, speechEndFromServer = false, latestResponse = null;
  ws.onmessage = ({ data }) => {
    if (typeof data !== 'string') {
      // Audio frames start with the reply's number (2 bytes, big-endian); an older reply's audio does not count.
      const response = new DataView(data).getUint16(0);
      if (latestResponse !== null && response === (latestResponse & 0xffff) && firstAudio === null) firstAudio = now();
      return;
    }
    const event = JSON.parse(data);
    events.push(event);
    if (event.type === 'input.speech_end') speechEndFromServer = true;
    else if (event.type === 'response.start') { latestResponse = event.response; firstAudio = null; replyDone = false; }
    else if (event.type === 'input.transcript.final') { out.finals.push({ turn: event.turn, text: event.text, at: now() }); latestResponse = null; firstAudio = null; replyDone = false; }
    else if (event.type === 'input.transcript.empty') out.empties += 1;
    else if (event.type === 'input.rejected') out.rejected += 1;
    else if ((event.type === 'response.done' && event.response === latestResponse) || (event.type === 'error' && out.finals.length)) replyDone = true;
    else if (event.type === 'error' && !out.error) out.error = event.code;
  };
  const until = async (predicate, ms) => { const end = Date.now() + ms; while (!predicate()) { if (Date.now() > end) return false; await sleep(5); } return true; };
  try {
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('could not connect')); ws.onclose = event => reject(new Error(`closed ${event.code}`)); });
    ws.send(JSON.stringify({ type: 'session.start', childId }));
    if (!await until(() => events.some(e => e.type === 'session.ready' || e.type === 'error'), 10_000) || !events.some(e => e.type === 'session.ready')) {
      throw new Error(`session did not start: ${events.find(e => e.type === 'error')?.code ?? 'timeout'}`);
    }

    const detector = new VoiceActivityDetector();
    const preroll = [];
    let speaking = false, turn = 0, startedAt = 0, heardWords = false, partials = 0, partialsBefore = 0;
    const endSentence = by => {
      speaking = false; turn += 1;
      out.ends.push({ turn, by, at: now() });
      ws.send(JSON.stringify({ type: 'input.audio.end', turn }));
    };
    started = Date.now();
    const chunks = chunksOf(audio);
    for (let i = 0; i < chunks.length; i++) {
      const due = started + ((i + 1) * CHUNK_MS) / speed; // a mic delivers a chunk once its 40 ms have passed
      if (due > Date.now()) await sleep(due - Date.now());
      const chunk = chunks[i];
      partials = events.filter(e => e.type === 'input.transcript.partial' && String(e.text ?? '').trim()).length;
      if (speaking && speechEndFromServer) { detector.reset(); preroll.length = 0; endSentence('asr'); }
      speechEndFromServer = false;
      const wasSpeaking = speaking;
      const event = detector.process(levelOfChunk(chunk), CHUNK_MS);
      if (event === 'start') {
        speaking = true; out.utterances += 1; startedAt = i * CHUNK_MS; partialsBefore = partials; heardWords = false;
        for (const earlier of preroll) ws.send(earlier);
        preroll.length = 0;
        ws.send(chunk);
      } else if (wasSpeaking && event !== 'end' && speaking) {
        ws.send(chunk);
        if (partials > partialsBefore) heardWords = true;
        if (!heardWords && i * CHUNK_MS - startedAt >= NO_WORDS_MS) { // no words: dropped like a cough
          ws.send(JSON.stringify({ type: 'input.audio.cancel' })); detector.reset(); speaking = false; out.cancels += 1;
        }
      } else if (event === 'end' && wasSpeaking) {
        endSentence('mic');
      } else {
        preroll.push(chunk);
        if (preroll.length > PREROLL_CHUNKS) preroll.shift();
      }
    }
    if (speaking) endSentence('mic');
    // Every sentence sent gets words or an empty answer; a reply is waited for until its first audio.
    await until(() => out.finals.length + out.empties >= out.ends.length, timeoutMs / speed);
    if (out.finals.length) {
      await until(() => firstAudio !== null || replyDone, timeoutMs / speed);
      if (!full) ws.send(JSON.stringify({ type: 'response.cancel' }));
      else await until(() => replyDone, 60_000);
    }
  } catch (error) {
    out.error = error.message;
  } finally {
    try { ws.close(); } catch { /* closed */ }
  }

  out.heard = out.finals.map(f => f.text).join('');
  const score = cer(sample.said, out.heard);
  Object.assign(out, { cer: score.cer, errors: score.errors, length: score.length, keywords: keywordHits(sample.keywords, out.heard) });
  const lastEnd = out.ends.at(-1), lastFinal = out.finals.at(-1);
  if (speechEnd !== null && lastEnd && lastFinal) {
    out.endpointMs = Math.round(lastEnd.at - speechEnd);
    out.endpointBy = lastEnd.by;
    out.asrMs = Math.round(lastFinal.at - lastEnd.at);
    if (firstAudio !== null) { out.feltMs = Math.round(firstAudio - speechEnd); out.replyMs = Math.round(firstAudio - lastFinal.at); }
  }
  out.pass = passes(out);
  return out;
}

/** Whether a recording did what its kind is for. */
export function passes(result) {
  if (result.error) return false;
  const words = result.finals.filter(f => String(f.text ?? '').trim()).length;
  switch (result.kind) {
    case 'noise': return words === 0;
    case 'pause': return result.ends.length === 1 && words === 1;
    default: return words >= 1;
  }
}

const ms = value => (value === null || value === undefined ? '—' : `${(value / 1000).toFixed(2)} s`);
const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(0)}%` : '—');
const KIND_NAMES = { asr: '识别', pause: '停顿', short: '短答', noise: '噪音', voice: '声纹句', captured: '真实对话' };

/** The report: one table by kind, latency percentiles, then each recording that failed. */
export function summarize(results, { title = '语音回放评测' } = {}) {
  const lines = [`# ${title}`, '', `共 ${results.length} 条录音。`, '', '## 按类别', '',
    '| 类别 | 条数 | 通过 | 字错误率 | 关键词 | 一句被切成几句 | 当成一句话的噪音 |', '|---|---|---|---|---|---|---|'];
  const kinds = [...new Set(results.map(r => r.kind))];
  for (const kind of kinds) {
    const group = results.filter(r => r.kind === kind);
    const spoken = group.filter(r => r.kind !== 'noise');
    const keywords = spoken.flatMap(r => [...(r.keywords?.found ?? []).map(() => 1), ...(r.keywords?.missed ?? []).map(() => 0)]);
    const split = spoken.filter(r => r.ends.length > 1).length;
    const noiseTurns = kind === 'noise' ? group.filter(r => r.finals.some(f => String(f.text ?? '').trim())).length : null;
    lines.push(`| ${KIND_NAMES[kind] ?? kind} | ${group.length} | ${pct(group.filter(r => r.pass).length, group.length)} | ${spoken.length ? `${(corpusCer(spoken.map(r => ({ said: r.said, heard: r.heard }))) * 100).toFixed(1)}%` : '—'} | ${keywords.length ? pct(keywords.filter(Boolean).length, keywords.length) : '—'} | ${spoken.length ? `${split} / ${spoken.length}` : '—'} | ${noiseTurns === null ? '—' : `${noiseTurns} / ${group.length}`} |`);
  }
  const timed = results.filter(r => r.feltMs !== undefined);
  lines.push('', '## 延迟（从真正说完算起）', '', `有回复声音的 ${timed.length} 条。说完判断由麦克风还是识别服务做出：${timed.filter(r => r.endpointBy === 'mic').length} / ${timed.filter(r => r.endpointBy === 'asr').length}。`, '',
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
      lines.push(`| ${r.file} | ${KIND_NAMES[r.kind] ?? r.kind} | ${r.said || '（无）'} | ${r.finals.map(f => f.text).join(' / ') || '（无）'} | ${r.ends.length} | ${r.error ?? (r.rejected ? '声纹拒绝' : r.cancels ? '没有字被丢掉' : '')} |`);
    }
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { lab: { type: 'string' }, url: { type: 'string' }, setup: { type: 'string' },
    child: { type: 'string' }, kind: { type: 'string' }, source: { type: 'string' }, limit: { type: 'string' }, full: { type: 'boolean', default: false } } });
  const root = resolve((values.lab ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
  const saved = join(root, 'replay.json');
  if (values.setup) {
    const base = values.setup.replace(/\/$/, '');
    const call = async (method, path, token, body) => {
      const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${answer.error ?? ''}`);
      return answer;
    };
    const { deviceToken } = await call('POST', '/v1/devices/bootstrap', null, { token: process.env.PARENT_BOOTSTRAP_TOKEN ?? '', deviceId: randomUUID(), name: '回放评测' });
    const childId = randomUUID();
    await call('PUT', `/v1/children/${childId}`, deviceToken, { name: '回放测试', grade: 2 });
    mkdirSync(root, { recursive: true });
    writeFileSync(saved, `${JSON.stringify({ url: `${base.replace(/^http/, 'ws')}/v1/teacher`, token: deviceToken, childId }, null, 2)}\n`, { mode: 0o600 });
    console.log(`Ready: ${saved}. Now run: node eval/replay.mjs`);
    process.exit(0);
  }
  const stored = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : {};
  const token = process.env.REPLAY_TOKEN ?? stored.token, childId = values.child ?? stored.childId;
  values.url ??= stored.url ?? 'ws://127.0.0.1:8787/v1/teacher';
  if (!token || !childId) { console.error('Run --setup http://127.0.0.1:8787 first, or set REPLAY_TOKEN and --child.'); process.exit(2); }
  let samples = labSamples(root).filter(s => (!values.kind || s.kind === values.kind) && (!values.source || s.source === values.source));
  samples = samples.filter(s => s.source === 'prompted' || s.speaker === 'child'); // another person's captured sentence is for the voiceprint
  if (values.limit) samples = samples.slice(0, Number(values.limit));
  if (!samples.length) { console.error(`No recordings with a transcript in ${root}.`); process.exit(1); }
  console.log(`Replaying ${samples.length} recordings to ${values.url} (about ${Math.round(samples.reduce((n, s) => n + 6, 0) / 60)} min)…`);
  const results = [];
  for (const [i, sample] of samples.entries()) {
    const result = await replayOne(sample, { url: values.url, token, childId, full: values.full });
    results.push(result);
    console.log(`${i + 1}/${samples.length} ${result.pass ? 'ok  ' : 'FAIL'} ${sample.kind.padEnd(8)} cer ${(result.cer * 100).toFixed(0).padStart(3)}%  felt ${ms(result.feltMs)}${result.error ? `  ${result.error}` : ''}`);
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  mkdirSync(join(root, 'reports'), { recursive: true });
  const report = summarize(results);
  writeFileSync(join(root, 'reports', `replay-${stamp}.md`), `${report}\n`);
  writeFileSync(join(root, 'reports', `replay-${stamp}.jsonl`), results.map(r => JSON.stringify(r)).join('\n') + '\n');
  console.log(`\n${report.split('\n## 没通过的')[0]}\n\nFull report (quotes what was said): ${join(root, 'reports', `replay-${stamp}.md`)}`);
}
