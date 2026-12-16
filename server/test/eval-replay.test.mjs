import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/api.mjs';
import { createGateway } from '../src/gateway.mjs';
import { wavHeader } from '../src/recordings.mjs';
import { labSamples, readWav, speechBounds, vadSegments, writePrivateReport } from '../eval/audio-tools.mjs';
import { REPLAY_CHILD, cell, failedRow, passes, replayOne, safeTarget, summarize } from '../eval/replay.mjs';
import { checkedPart, curve, curveReport, scoreTrials, sentencesOf } from '../eval/voiceprint-curve.mjs';

const bootstrapToken = 'bootstrap-token-for-tests-0123456789';
const tutorToken = 'tutor-token-for-tests-0123456789abcdef';

/**
 * Speech stand-in: `[ms, loud]` pieces, a tone for loud (true: about -15 dBFS, or a number: that amplitude), near
 * silence otherwise. `pitch` marks the speaker.
 */
function audio(pieces, pitch = 8) {
  const parts = pieces.map(([ms, loud]) => {
    const pcm = Buffer.alloc(Math.round(ms * 32));
    let amplitude = 0;
    if (loud === true) amplitude = 8000;
    else if (typeof loud === 'number') amplitude = loud;
    for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(amplitude ? Math.round(amplitude * Math.sin(i / pitch)) : (i % 7) - 3, i * 2);
    return pcm;
  });
  return Buffer.concat(parts);
}

function lab(t, rows) {
  const root = mkdtempSync(join(tmpdir(), 'littlebear-lab-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const index = [];
  for (const row of rows) {
    const file = join('prompted', row.speaker, `${row.prompt}.wav`);
    mkdirSync(join(root, 'prompted', row.speaker), { recursive: true });
    writeFileSync(join(root, file), Buffer.concat([wavHeader(row.pcm.length), row.pcm]));
    index.push(JSON.stringify({ file, speaker: row.speaker, role: row.role ?? 'child', prompt: row.prompt, kind: row.kind, said: row.said ?? '', keywords: row.keywords ?? [] }));
  }
  writeFileSync(join(root, 'prompted', 'index.jsonl'), `${index.join('\n')}\n`);
  return root;
}

test('audio tools: speech bounds and the sentences the client detector would send', t => {
  const pcm = audio([[500, false], [1000, true], [400, false], [600, true], [1500, false], [800, true], [1200, false]]);
  const bounds = speechBounds(pcm);
  assert.equal(bounds.startMs, 480); // chunks are 40 ms: the first one with speech in it
  assert.equal(bounds.endMs, 4800);
  // A 0.4 s pause stays inside the sentence; 1.5 s ends it (the detector waits 0.8 s).
  const segments = vadSegments(pcm);
  assert.equal(segments.length, 2);
  assert.ok(segments[0].from < 500 * 32 && segments[0].to > 2500 * 32 && segments[0].to < 4000 * 32);
  assert.equal(vadSegments(audio([[1000, false], [100, true], [1000, false]])).length, 0, 'a click is too short to start a sentence');

  const root = lab(t, [{ speaker: 'kid1', prompt: 'asr-01', kind: 'asr', pcm, said: '三十八加二十七' }]);
  const [sample] = labSamples(root);
  assert.deepEqual([sample.source, sample.kind, sample.speaker, sample.said], ['prompted', 'asr', 'kid1', '三十八加二十七']);
  assert.equal(readWav(sample.path).length, pcm.length);
  // The client keeps sending until 0.8 s of quiet has passed, so even a 0.4 s answer reaches the server as more than
  // 0.8 s of audio and is checked (the server's "too short to check" rarely applies to a sentence the mic ended).
  const [answer] = sentencesOf(audio([[300, false], [400, true], [1000, false]]));
  assert.ok(answer.length > 1.2 * 32_000 && checkedPart(answer).length === answer.length);
  assert.ok(sentencesOf(audio([[300, false], [300, true]]))[0].length > 0.8 * 32_000, 'a recording that stops right after the word is padded like a live mic');
  assert.deepEqual(sentencesOf(pcm).map(sentence => checkedPart(sentence).length), [1.52 * 32_000, 1.52 * 32_000],
    'checked once 1.5 s has arrived, in whole 40 ms messages');
  assert.equal(checkedPart(Buffer.alloc(0.7 * 32_000)), null, 'under 0.8 s the server lets it through');
  assert.deepEqual(sentencesOf(audio([[1000, false]])), [], 'nothing for the detector: nothing sent');

  // Metadata is read only from regular files in the lab: a link or a pipe stops it instead of reading elsewhere or hanging.
  const outside = mkdtempSync(join(tmpdir(), 'littlebear-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'labels.json'), '{}');
  symlinkSync(join(outside, 'labels.json'), join(root, 'labels.json'));
  assert.throws(() => labSamples(root), /a link/);
  rmSync(join(root, 'labels.json'));
  execFileSync('mkfifo', [join(root, 'labels.json')]);
  assert.throws(() => labSamples(root), /not a regular file/);
  rmSync(join(root, 'labels.json'));
  renameSync(join(root, 'prompted', 'index.jsonl'), join(outside, 'index.jsonl'));
  symlinkSync(join(outside, 'index.jsonl'), join(root, 'prompted', 'index.jsonl'));
  assert.throws(() => labSamples(root), /a link/);
});

test('replay: a sentence is sent as a tablet would, scored, and timed from the real end of speech', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-replay-'));
  const api = createApi({ dataDir, bootstrapToken });
  // Recognition hears loud audio as one fixed sentence, quiet audio as nothing, and never answers very loud audio.
  const asr = { stream({ onText }) {
    let peak = 0;
    return { write(pcm) {
      const was = peak;
      for (const v of new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1)) peak = Math.max(peak, Math.abs(v));
      if (was <= 1000 && peak > 1000) onText('三十八加二十七');
    },
    end() {
      if (peak > 15_000) return new Promise(() => {}); // never answers
      return Promise.resolve({ text: peak > 1000 ? '三十八加二十七' : '' });
    },
    abort() {} };
  } };
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: '{"speech":"我们来算一算"}\n' } }] })}\n\ndata: [DONE]\n\n`;
  const fetchImpl = async (url, init) => (JSON.parse(init.body).stream ? new Response(sse) : Response.json({ choices: [{ message: { content: '' } }] }));
  const tts = { sampleRate: 24000, async *synthesize() { yield Buffer.alloc(480); } };
  const server = createGateway({ token: tutorToken, api, voice: {},
    teacher: { asr, tts, model: { apiUrl: 'https://model.test/v1/chat/completions', apiKey: 'k', model: 'm' } } }, { fetchImpl });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }); }));
  const base = `127.0.0.1:${server.address().port}`;
  const call = async (method, path, token, body) => (await fetch(`http://${base}${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const token = (await call('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: 'iPhone' })).deviceToken;
  const childId = randomUUID();
  await call('PUT', `/v1/children/${childId}`, token, { name: '林林', grade: 2 });

  const root = lab(t, [
    { speaker: 'kid1', prompt: 'asr-01', kind: 'asr', pcm: audio([[300, false], [1200, true], [300, false]]), said: '三十八加二十七等于多少', keywords: ['38', '27'] },
    { speaker: 'kid1', prompt: 'pause-01', kind: 'pause', pcm: audio([[300, false], [800, true], [1600, false], [700, true], [300, false]]), said: '三十八加二十七' },
    { speaker: 'kid1', prompt: 'noise-01', kind: 'noise', pcm: audio([[300, false], [100, true], [500, false]]) },
    // A short pause stays one turn, but the words after it were not recognized.
    { speaker: 'kid1', prompt: 'pause-02', kind: 'pause', pcm: audio([[300, false], [800, true], [400, false], [700, true], [300, false]]), said: '这个字是燕子的燕' },
    // The second piece is too quiet to recognize: no latency from the first piece's reply.
    { speaker: 'kid2', prompt: 'pause-01', kind: 'pause', pcm: audio([[300, false], [800, true], [1600, false], [700, 600], [300, false]]), said: '三十八加二十七等于六十五' },
    { speaker: 'kid3', prompt: 'asr-01', kind: 'asr', pcm: audio([[300, false], [800, 20_000], [300, false]]), said: '三十八加二十七等于多少' },
  ]);
  const options = { url: `ws://${base}/v1/teacher`, token, childId, speed: 4 };
  const byFile = Object.fromEntries(labSamples(root).map(sample => [sample.file.replace(/\\/g, '/'), sample]));
  const [asrSample, noiseSample, pauseSample] = ['prompted/kid1/asr-01.wav', 'prompted/kid1/noise-01.wav', 'prompted/kid1/pause-01.wav'].map(file => byFile[file]);

  const heard = await replayOne(asrSample, options);
  assert.equal(heard.error, null);
  assert.equal(heard.pass, true);
  assert.equal(heard.heard, '三十八加二十七');
  assert.equal(heard.ends.length, 1);
  assert.equal(heard.endpointBy, 'mic');
  assert.ok(heard.endpointMs >= 760 && heard.endpointMs < 1300, `the mic waits 0.8 s of quiet: ${heard.endpointMs}`);
  assert.ok(Number.isFinite(heard.feltMs) && heard.feltMs >= heard.endpointMs, 'felt latency counts from the real end of speech');
  assert.deepEqual(heard.keywords, { found: ['38', '27'], missed: [] });
  assert.ok(heard.cer > 0 && heard.cer < 0.5, '等于多少 was not heard');

  const noise = await replayOne(noiseSample, options);
  assert.deepEqual([noise.pass, noise.utterances, noise.finals.length], [true, 0, 0]);

  // Today's 0.8 s end-of-speech cuts a 1.6 s thinking pause into two turns: replay shows it as a failure.
  const pause = await replayOne(pauseSample, options);
  assert.equal(pause.ends.length, 2);
  assert.equal(pause.pass, false);
  assert.equal(pause.finals.length, 2);
  assert.ok(pause.feltMs > 0, `timed by the reply to the last piece, after the speaker stopped: ${pause.feltMs}`);

  const report = summarize([heard, noise, pause]);
  assert.match(report, /\| 识别 \| 1 \| 100% \|/);
  assert.match(report, /\| 停顿 \| 1 \| 0% \|.*\| 1 \/ 1 \|/);
  assert.match(report, /\| 噪音 \| 1 \| 100% \|.*\| 0 \/ 1 \|/);
  assert.match(report, /## 没通过的[\s\S]*pause-01.*一句被切成了 2 句/);

  const lost = await replayOne(byFile['prompted/kid1/pause-02.wav'], options);
  assert.deepEqual([lost.ends.length, lost.pass], [1, false], 'one turn, but 燕子的燕 never came through');

  const quietEnd = await replayOne(byFile['prompted/kid2/pause-01.wav'], options);
  assert.equal(quietEnd.ends.length, 2);
  assert.equal(quietEnd.finals.length, 1);
  assert.equal(quietEnd.empties, 1);
  assert.equal(quietEnd.feltMs, undefined, 'the last sentence got no words: no latency is made up from the first one');
  assert.equal(quietEnd.asrMs, undefined);

  const hung = await replayOne(byFile['prompted/kid3/asr-01.wav'], { ...options, timeoutMs: 2000 });
  assert.equal(hung.pass, false);
  assert.deepEqual(hung.incomplete, ['第 1 句没有识别结果'], 'a timeout is not a result');

  // The connection drops while the recording is being sent: an error at once, not a timeout or a pass.
  // Cut 300 ms after this connection exists, however long the upgrade took.
  server.once('upgrade', (req, socket) => setTimeout(() => socket.destroy(), 300));
  const cutOff = await replayOne(noiseSample, { ...options, timeoutMs: 60_000 });
  assert.match(cutOff.error ?? '', /connection/);
  assert.equal(cutOff.pass, false);
});

test('audio tools: only whole PCM WAVs inside the lab are read; the preroll never reaches into the last sentence', t => {
  const root = lab(t, [{ speaker: 'kid1', prompt: 'asr-01', kind: 'asr', pcm: audio([[300, false], [800, true], [300, false]]), said: '三十八' }]);
  const outside = mkdtempSync(join(tmpdir(), 'littlebear-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const pcm = audio([[1000, true]]);
  writeFileSync(join(outside, 'x.wav'), Buffer.concat([wavHeader(pcm.length), pcm]));
  mkdirSync(join(root, 'prompted', 'kid2'));
  symlinkSync(join(outside, 'x.wav'), join(root, 'prompted', 'kid2', 'asr-01.wav'));
  appendFileSync(join(root, 'prompted', 'index.jsonl'), [
    { file: relative(root, join(outside, 'x.wav')), speaker: 'kid3', prompt: 'asr-01', kind: 'asr' }, // ../… really reaching it
    { file: join(outside, 'x.wav'), speaker: 'kid4', prompt: 'asr-01', kind: 'asr' },
    { file: join('prompted', 'kid2', 'asr-01.wav'), speaker: 'kid2', prompt: 'asr-01', kind: 'asr' },
  ].map(row => `${JSON.stringify(row)}\n`).join(''));
  assert.deepEqual(labSamples(root).map(sample => sample.speaker), ['kid1'], 'paths and links out of the lab are skipped');

  const good = Buffer.concat([wavHeader(pcm.length), pcm]);
  const bad = join(root, 'bad.wav');
  for (const [name, bytes] of [['cut short', good.subarray(0, good.length - 100)], ['not PCM', Buffer.from(good).fill(3, 20, 21)],
    ['half a sample', Buffer.concat([wavHeader(pcm.length + 1), pcm, Buffer.alloc(1)])]]) {
    writeFileSync(bad, bytes);
    assert.throws(() => readWav(bad), undefined, name);
  }
  assert.equal(readWav(join(root, 'prompted', 'kid1', 'asr-01.wav')).length, 1400 * 32);

  // Speech again 0.1 s after a sentence ended: the next sentence's preroll starts after that end, not inside it.
  const close = audio([[300, false], [1000, true], [900, false], [800, true], [1000, false]]);
  const [first, second] = vadSegments(close);
  assert.ok(second.from > first.to, `${second.from} > ${first.to}`);
});

test('replay: a recording that cannot be read is a failed row; report cells stay in their column', () => {
  const row = failedRow({ file: 'prompted/kid1/x.wav', source: 'prompted', kind: 'asr', said: '对', keywords: ['对'] }, '读不了录音：cut short');
  assert.equal(row.pass, false);
  assert.match(summarize([row]), /## 没通过的[\s\S]*读不了录音/);
  assert.equal(cell('a|b\nc'), 'a\\|b c');
  assert.equal(cell('<img src=x>[a](b)'), '&lt;img src=x&gt;\\[a\\]\\(b\\)', 'no HTML or link in a report');
});

test('replay: what each kind must contain to pass', () => {
  const result = (fields, heard) => ({ source: 'prompted', error: null, errors: [], incomplete: [], ends: [{ turn: 1 }],
    finals: heard === '' ? [] : [{ turn: 1, text: heard }], heard, ...fields });
  assert.equal(passes(result({ kind: 'short', said: '十五' }, '十五')), true);
  assert.equal(passes(result({ kind: 'short', said: '十五' }, '十六')), false, 'a wrong short answer is not heard right');
  assert.equal(passes(result({ kind: 'asr', said: '三十八加二十七', keywordList: ['38', '27'] }, '三十八加十七')), false);
  const pause = { kind: 'pause', said: '三十八加二十七等于六十五', before: ['38', '27'], after: ['65'] };
  assert.equal(passes(result(pause, '三十八加二十七等于六十五')), true);
  assert.equal(passes(result(pause, '六十五')), false, 'the words before the pause were lost');
  assert.equal(passes(result(pause, '三十八加二十七等于')), false, 'the words after the pause were lost');
  assert.equal(passes({ ...result({ kind: 'asr', source: 'captured', said: '' }, ''), ends: [] }), true, 'labelled blank: nobody spoke, nothing sent');
  assert.equal(passes(result({ kind: 'asr', source: 'captured', said: '' }, '')), false, 'nobody spoke, yet a sentence was sent');
  assert.equal(passes(result({ kind: 'short', said: '对' }, '不对')), false, '不对 is not 对');
  assert.equal(passes({ ...result({ kind: 'short', said: '十五' }, '十五'), finals: [{ turn: 1, text: '十' }, { turn: 2, text: '五' }], heard: '十五' }), false,
    'an answer split over two sentences');
  assert.equal(passes({ ...result({ kind: 'short', said: '十五' }, '十五'), ends: [{ turn: 1 }, { turn: 2 }] }), false,
    'split, the other piece heard as nothing');
  assert.equal(passes({ ...result({ kind: 'asr', said: '为什么天是蓝色的', keywordList: [] }, '为什么天是蓝色的'), cer: 0 }), true);
  assert.equal(passes({ ...result({ kind: 'asr', said: '为什么天是蓝色的', keywordList: [] }, '今天吃什么'), cer: 0.9 }), false,
    'no keywords: judged on the error rate, not on hearing anything');
  assert.equal(passes(result({ kind: 'asr', source: 'captured', said: '' }, '嗯')), false);
  assert.equal(passes(result({ kind: 'asr', source: 'captured', said: '嗯' }, '嗯')), true, 'a spoken 嗯 is speech');
});

test('voiceprint curve: enroll each child from three sentences, score everyone else', async t => {
  const sentence = pitch => audio([[200, false], [2000, true], [900, false]], pitch);
  const rows = [];
  for (const [speaker, role, pitch] of [['kid1', 'child', 8], ['mom', 'adult', 20]]) {
    for (const n of [1, 2, 3, 4]) rows.push({ speaker, role, prompt: `voice-0${n}`, kind: 'voice', pcm: sentence(pitch) });
  }
  // A take too short to enroll with comes first (0.3 s of voice plus the 0.8 s of quiet a mic sends: under 1.5 s):
  // enrollment skips it, as the server would refuse it.
  rows.unshift({ speaker: 'kid1', role: 'child', prompt: 'voice-00', kind: 'voice', pcm: audio([[200, false], [300, true], [900, false]], 8) });
  rows.push({ speaker: 'kid1', prompt: 'short-01', kind: 'short', pcm: audio([[200, false], [400, true], [900, false]], 8) });
  rows.push({ speaker: 'kid1', prompt: 'asr-01', kind: 'asr', pcm: sentence(9) });
  // Split by a long pause: two sentences, each checked; and a take the detector never starts on.
  rows.push({ speaker: 'kid1', prompt: 'pause-01', kind: 'pause', pcm: audio([[200, false], [1000, true], [1600, false], [1000, true], [900, false]], 8) });
  rows.push({ speaker: 'mom', role: 'adult', prompt: 'noise-01', kind: 'voice', pcm: audio([[1500, false]]) });
  const root = lab(t, rows);
  // Captured sentences are scored as the server got them: a: 0.6 s, let through unchecked; b: the server saved how
  // much it checked (1 s of the child, then mom); c: labelled as nobody speaking, so not a speaker trial.
  const childId = randomUUID();
  const day = join(root, 'captured', childId, '2026-12-16');
  mkdirSync(day, { recursive: true });
  const captured = { a: [audio([[600, true]], 20), {}], b: [Buffer.concat([audio([[1000, true]], 8), audio([[2000, true]], 20)]), { checkedBytes: 32_000 }],
    c: [audio([[1200, true]], 20), {}] };
  for (const [name, [pcm, meta]] of Object.entries(captured)) {
    writeFileSync(join(day, `${name}.wav`), Buffer.concat([wavHeader(pcm.length), pcm]));
    writeFileSync(join(day, `${name}.json`), JSON.stringify(meta));
  }
  const labelOf = name => join('captured', childId, '2026-12-16', `${name}.wav`);
  writeFileSync(join(root, 'labels.json'), JSON.stringify({ [labelOf('a')]: { said: '对', speaker: 'other' },
    [labelOf('b')]: { said: '我会了', speaker: 'child' }, [labelOf('c')]: { said: '', speaker: 'other' } }));
  // A stand-in model: the embedding is the tone's pitch, so a nearby pitch is a similar voice.
  const embed = async pcm => {
    // How fast the tone moves relative to how loud it is: 1/pitch, from the voice only, not the room.
    let change = 0, size = 0;
    for (let i = 2; i < pcm.length; i += 2) {
      const a = pcm.readInt16LE(i - 2), b = pcm.readInt16LE(i);
      if (Math.max(Math.abs(a), Math.abs(b)) < 1000) continue;
      change += Math.abs(b - a); size += Math.abs(a);
    }
    const rate = change / Math.max(1, size);
    return Float32Array.from([Math.cos(rate * 20), Math.sin(rate * 20)]);
  };
  const result = await scoreTrials(labSamples(root), embed, { kid1: childId });
  assert.deepEqual(result.children, ['kid1'], 'only child readers are enrolled');
  assert.deepEqual(result.enrolled.kid1.files.map(file => file.split(/[\\/]/).at(-1)), ['voice-01.wav', 'voice-02.wav', 'voice-03.wav']);
  assert.ok(result.enrolled.kid1.consistency > 0.99);
  const genuine = result.trials.filter(t => t.genuine), impostor = result.trials.filter(t => !t.genuine);
  assert.equal(genuine.length, 7); // voice-00, voice-04, short-01, asr-01, pause-01 as two sentences, captured b
  assert.deepEqual(genuine.filter(t => t.file.includes('pause-01')).map(t => [t.piece, t.pieces, t.checked]), [[1, 2, true], [2, 2, true]]);
  assert.equal(impostor.length, 5, "mom's four sentences and captured a; the silent take and blank-labelled c are not trials");
  assert.deepEqual(result.undetected.map(file => file.split(/[\\/]/).at(-1)), ['noise-01.wav']);
  assert.deepEqual(result.silent, [labelOf('c')]);
  const unchecked = impostor.find(t => t.file === labelOf('a'));
  assert.deepEqual([unchecked.checked, unchecked.score, unchecked.approximate], [false, null, 'legacy'], 'the server let it through unchecked');
  const saved = genuine.find(t => t.file === labelOf('b'));
  assert.ok(saved.score > 0.99 && !saved.approximate, "exactly the second the server checked: the child's, not mom's after it");
  const points = curve(result.trials);
  const at = threshold => points.find(p => p.threshold === threshold);
  assert.equal(at(0.5).frr, 0);
  assert.equal(at(0.5).far, 1 / 5, 'only the unchecked short sentence gets through');
  const report = curveReport(result, 0.524);
  assert.match(report, /\| 0\.524（现在） \|/, 'the threshold in use is scored exactly, even off the grid');
  assert.match(report, /判停根本没起来.*1 段/);
  assert.match(report, /没人说话.*1 段/);
  assert.match(report, /旧版服务器存的/);
  assert.match(report, /一致度：kid1 /);
  // A reader named __proto__ is a reader like any other.
  const protoRoot = lab(t, [1, 2, 3].map(n => ({ speaker: '__proto__', role: 'child', prompt: `voice-0${n}`, kind: 'voice', pcm: sentence(8) }))
    .concat([{ speaker: 'mom', role: 'adult', prompt: 'voice-01', kind: 'voice', pcm: sentence(20) }]));
  const proto = await scoreTrials(labSamples(protoRoot), embed);
  assert.deepEqual(proto.children, ['__proto__']);
  assert.equal(proto.trials.length, 1);
  assert.match(curveReport(proto), /一致度：\\_\\_proto\\_\\_ /);
  // Nobody else recorded: no FAR, and the report asks for other voices instead of blaming enrollment.
  const alone = curveReport({ ...result, trials: result.trials.filter(t => t.genuine) });
  assert.match(alone, /没有别人的录音/);
  assert.doesNotMatch(alone, /录入的三句彼此就不像|SPEAKER_THRESHOLD=/);
  // Three enrollment sentences that agree only 0.6: thresholds above that would refuse enrollment and are not recommended.
  const loose = curveReport({ ...result, enrolled: { kid1: { ...result.enrolled.kid1, consistency: 0.6 } } }, 0.5);
  assert.match(loose, /\| 0\.60 \|.*\| 能通过 \|/);
  assert.match(loose, /\| 0\.65 \|.*\| 会失败 \|/);
  assert.doesNotMatch(loose, /SPEAKER_THRESHOLD=0\.(6[5-9]|[7-9])/);
});

test('replay and lab files: plain connections only to this Mac; odd metadata and linked folders are not trusted', async t => {
  assert.deepEqual(['ws://127.0.0.1:8787/v1/teacher', 'http://localhost:8787', 'wss://example.test/v1/teacher', 'ws://192.0.2.1/v1/teacher',
    'http://example.test', 'nonsense'].map(safeTarget), [true, true, true, false, false, false]);

  const root = lab(t, [{ speaker: 'kid1', prompt: 'noise-01', kind: 'noise', pcm: audio([[300, false]]) }]);
  const child = randomUUID();
  mkdirSync(join(root, 'captured', child, '2026-12-01'), { recursive: true });
  const pcm = audio([[1000, true]]);
  const labels = {};
  for (const [name, meta] of [['a', { checkedBytes: 31_999 }], ['b', { checkedBytes: 10 ** 9 }], ['c', null], ['d', { checkedBytes: 3200, speakerCheck: 'checked' }], ['e', { speakerCheck: 'not_reached' }]]) {
    const file = join('captured', child, '2026-12-01', `${name}.wav`);
    writeFileSync(join(root, file), Buffer.concat([wavHeader(pcm.length), pcm]));
    writeFileSync(join(root, file.replace('.wav', '.json')), JSON.stringify(meta));
    labels[file] = { speaker: 'child', said: '我会了' };
  }
  labels['captured/nothing.wav'] = null;
  writeFileSync(join(root, 'labels.json'), JSON.stringify(labels));
  const samples = labSamples(root).filter(s => s.source === 'captured');
  assert.deepEqual(samples.map(s => [s.file.slice(-5), s.checkedBytes ?? null, s.speakerCheck ?? null]),
    [['a.wav', null, null], ['b.wav', null, null], ['c.wav', null, null], ['d.wav', 3200, 'checked'], ['e.wav', null, 'not_reached']],
    'only a whole-sample count inside the audio is used; whether the check ran is kept');
  assert.ok(samples.every(s => s.path.startsWith(root)), 'the path read is the one checked');
  writeFileSync(join(root, 'labels.json'), 'null');
  assert.deepEqual(labSamples(root).filter(s => s.source === 'captured').length, 0);

  const elsewhere = mkdtempSync(join(tmpdir(), 'littlebear-elsewhere-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  symlinkSync(elsewhere, join(root, 'reports'));
  assert.throws(() => writePrivateReport(root, 'x', { md: 'hi' }), /not a folder of its own/);
});

test('replay: a malformed frame fails that recording only', async t => {
  const { WebSocketServer } = await import('ws').catch(() => ({}));
  if (!WebSocketServer) { t.skip('ws not installed'); return; }
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => wss.close());
  await once(wss, 'listening');
  wss.on('connection', socket => socket.on('message', data => {
    if (String(data).includes('session.start')) { socket.send(JSON.stringify({ type: 'session.ready', audio: { input: { format: 'pcm_s16le' } } })); setTimeout(() => socket.send(Buffer.from([1])), 50); }
  }));
  const root = lab(t, [{ speaker: 'kid1', prompt: 'noise-01', kind: 'noise', pcm: audio([[600, false]]) }]);
  const result = await replayOne(labSamples(root)[0], { url: `ws://127.0.0.1:${wss.address().port}`, token: 't', childId: 'c', speed: 8 });
  assert.match(result.error ?? '', /bad frame/);
  assert.equal(result.pass, false);
});

test('replay: a server without a speech recognizer fails the recording, even a noise one', async t => {
  const { WebSocketServer } = await import('ws');
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => wss.close());
  await once(wss, 'listening');
  wss.on('connection', socket => socket.on('message', data => {
    if (String(data).includes('session.start')) socket.send(JSON.stringify({ type: 'session.ready', audio: { input: null } }));
  }));
  const root = lab(t, [{ speaker: 'kid1', prompt: 'noise-01', kind: 'noise', pcm: audio([[600, false]]) }]);
  const result = await replayOne(labSamples(root)[0], { url: `ws://127.0.0.1:${wss.address().port}`, token: 't', childId: 'c', speed: 8 });
  assert.match(result.error ?? '', /no speech recognizer/);
  assert.equal(result.pass, false);
});

test('replay: talks only to the test child; a session for anyone else stops before any audio is sent', async t => {
  const { WebSocketServer } = await import('ws');
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => wss.close());
  await once(wss, 'listening');
  let audioSent = 0;
  wss.on('connection', socket => socket.on('message', (data, binary) => {
    if (binary) audioSent += 1;
    else if (String(data).includes('session.start')) socket.send(JSON.stringify({ type: 'session.ready', child: { name: '林林', grade: 2 }, audio: { input: { format: 'pcm_s16le' } } }));
  }));
  const root = lab(t, [{ speaker: 'kid1', prompt: 'noise-01', kind: 'noise', pcm: audio([[600, false]]) }]);
  const result = await replayOne(labSamples(root)[0], { url: `ws://127.0.0.1:${wss.address().port}`, token: 't', childId: 'c', childName: REPLAY_CHILD, speed: 8 });
  assert.match(result.error ?? '', /not for the test child/);
  assert.equal(audioSent, 0);
});

test('voiceprint curve: the advice can pick a threshold between the table steps', () => {
  const trial = (genuine, score, file) => ({ child: 'k', file, piece: 1, pieces: 1, genuine, checked: true, approximate: false, score });
  const report = curveReport({ children: ['k'], enrolled: { k: { files: [], consistency: 0.9 } }, trials: [trial(true, 0.54, 'a'), trial(false, 0.51, 'b')] }, 0.5);
  assert.match(report, /SPEAKER_THRESHOLD=0\.525/);
  const advice = (consistency, ...trials) => curveReport({ children: ['k'], enrolled: { k: { files: [], consistency } }, trials }, 0.5).match(/SPEAKER_THRESHOLD=([-\d.]+)/)?.[1];
  assert.equal(advice(0.9, trial(true, 0.10, 'a'), trial(false, -0.60, 'b')), '0.05', 'only thresholds the server accepts (0 < t < 1)');
  assert.equal(advice(0.32, trial(true, 0.40, 'a'), trial(false, 0.30, 'b')), '0.32', 'the enrollment limit itself is a candidate');
});
