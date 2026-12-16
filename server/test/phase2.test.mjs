import test from 'node:test';
import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { activeSpeechBytes, normalizeLowVolumePcm, peakAmplitude, rmsDbfs } from '../src/audio-utils.mjs';
import { createFillerBank } from '../src/filler.mjs';
import { createApi } from '../src/api.mjs';
import { createGateway } from '../src/gateway.mjs';
import { createVolcAsr } from '../src/volc-asr.mjs';
import { extractHotwords } from '../src/board.mjs';
import { voiceprintCipher } from '../src/voiceprint.mjs';

const bootstrapToken = 'phase2-bootstrap-token-0123456789';
const tutorToken = 'phase2-tutor-token-0123456789abcdef';

function tonePcm(seconds, amplitude) {
  const samples = Math.round(16_000 * seconds);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(Math.sin(i / 6) * amplitude * 32767), i * 2);
  }
  return buf;
}

function sse(lines) {
  const text = lines.map(c => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  return (async function* () { yield Buffer.from(text); })();
}

test('audio-utils: activeSpeechBytes ignores trailing silence and counts only active voice', () => {
  const speech = tonePcm(0.4, 0.25); // 0.4 s spoken "对"
  const silence = Buffer.alloc(Math.round(32_000 * 0.8)); // 0.8 s client-side endAfterMs silence
  const active = activeSpeechBytes([speech, silence]);
  assert.ok(active >= 0.35 * 32_000 && active <= 0.45 * 32_000, `expected ~0.4 s active, got ${active / 32_000}s`);
  assert.equal(activeSpeechBytes(silence), 0);
});

test('audio-utils: normalizeLowVolumePcm boosts quiet speech, leaves silence and loud speech untouched', () => {
  const quiet = tonePcm(0.2, 0.12); // ~ -18.4 dBFS peak (quiet child voice)
  const boosted = normalizeLowVolumePcm(quiet);
  assert.ok(peakAmplitude(boosted) > peakAmplitude(quiet) * 2.2, 'quiet speech is boosted');
  assert.ok(peakAmplitude(boosted) <= 0.6, 'never clips');

  const loud = tonePcm(0.2, 0.6); // ~ -4.4 dBFS peak
  assert.equal(normalizeLowVolumePcm(loud), loud, 'loud speech returned unchanged');

  const noise = tonePcm(0.2, 0.001); // ~ -63 dBFS room floor
  assert.equal(normalizeLowVolumePcm(noise), noise, 'background room silence is not amplified');
  assert.ok(rmsDbfs(noise) < -50);
});

test('filler bank: caches synthesized filler PCM per phrase and rotates phrases', async () => {
  let calls = 0;
  const tts = {
    sampleRate: 24_000,
    async *synthesize(text) {
      calls++;
      yield Buffer.from(text + '!', 'utf8').subarray(0, 6);
    }
  };
  const bank = createFillerBank(tts, { phrases: { think: ['嗯，我想想。', '好，我看看。'], photo: ['我看看照片。'] } });
  const a = await bank.next('think');
  const b = await bank.next('think');
  const c = await bank.next('think');
  assert.equal(a.speech, '嗯，我想想。');
  assert.equal(b.speech, '好，我看看。');
  assert.equal(c.speech, '嗯，我想想。');
  assert.equal(calls, 2, 'third call reuses cached synthesis');
  assert.ok(Buffer.isBuffer(a.pcm) && a.pcm.length % 2 === 0);
});

test('volc-asr: passes clamped end_window_size and hotwords context in the initial request', async () => {
  let initialPayload = null;
  class FakeWS extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('open'), 2); }
    send(frame) {
      if (!initialPayload) {
        const size = frame.readUInt32BE(8);
        initialPayload = JSON.parse(gunzipSync(frame.subarray(12, 12 + size)).toString('utf8'));
      }
    }
    close() {}
  }
  const asr = createVolcAsr({ apiKey: 'k', WebSocketImpl: FakeWS });
  const stream = asr.stream({ endWindowMs: 450, hotwords: ['林林', '静夜思', '静夜思'] });
  await new Promise(r => setTimeout(r, 15));
  stream.abort();
  assert.equal(initialPayload.request.end_window_size, 450);
  const ctx = JSON.parse(initialPayload.request.corpus.context);
  assert.deepEqual(ctx.hotwords, [{ word: '林林' }, { word: '静夜思' }]);
});

test('extractHotwords: collects child name, nickname, homework terms and active board words', () => {
  const words = extractHotwords(
    { child: { name: '林林' }, memory: { profile: { nickname: '小林' } }, homework: [{ content: '背诵静夜思 练习乘法口诀' }] },
    [{ type: 'pinyin', title: '春晓' }, { type: 'hanzi', char: '燕', words: ['燕子'] }, { type: 'word', word: 'apple' }]
  );
  for (const expected of ['林林', '小林', '背诵静夜思', '练习乘法口诀', '春晓', '燕', '燕子', 'apple']) {
    assert.ok(words.includes(expected), `missing hotword ${expected}`);
  }
});

test('phase 2 teacher session: filler on slow reply, silence nudge & goodbye, and reconnect resume', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-p2-'));
  const api = createApi({ dataDir, bootstrapToken });
  let modelDelay = 60;
  let seenHistories = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream) return Response.json({ choices: [{ message: { content: '{}' } }] });
    seenHistories.push(body.messages);
    if (modelDelay) await new Promise(r => setTimeout(r, modelDelay));
    return new Response(sse(['{"speech":"好呀，我们继续算。","board":[{"op":"add","el":{"id":"t1","type":"text","text":"38 + 27 = ?","style":"title"}}],"await":true}\n']));
  };
  const tts = { sampleRate: 24_000, async *synthesize() { yield Buffer.alloc(64, 1); } };
  const server = createGateway({ token: tutorToken, api, voice: {},
    teacher: { tts, model: { apiUrl: 'https://model.test/v1/chat/completions', apiKey: 'k', model: 'm' },
      fillerDelayMs: 25, resumeTtlMs: 30_000, timing: () => {} } }, { fetchImpl });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(() => new Promise(resolve => {
    for (const s of sockets) s.close();
    setTimeout(() => server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }), 20);
    server.closeAllConnections();
  }));

  const json = async (method, path, token, body) => (await fetch(`http://${base}${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined })).json();
  const parent = (await json('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: 'p' })).deviceToken;
  const childId = randomUUID();
  await json('PUT', `/v1/children/${childId}`, parent, { name: '林林', grade: 2 });

  const connect = async () => {
    const ws = new WebSocket(`ws://${base}/v1/teacher`, ['littlebear.teacher.v1', `littlebear.token.${parent}`]);
    sockets.push(ws);
    const events = [], binaries = [];
    ws.binaryType = 'arraybuffer';
    ws.onmessage = e => {
      if (typeof e.data === 'string') events.push(JSON.parse(e.data));
      else binaries.push(Buffer.from(e.data));
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const until = async pred => {
      for (let i = 0; i < 300; i++) { const hit = events.find(pred); if (hit) return hit; await new Promise(r => setTimeout(r, 10)); }
      throw new Error(`timeout waiting for event; got ${JSON.stringify(events.map(e => e.type))}`);
    };
    return { ws, events, binaries, send: v => ws.send(JSON.stringify(v)), until };
  };

  // 1. Slow model triggers pre-synthesized filler before segment 0 arrives
  const first = await connect();
  first.send({ type: 'session.start', childId });
  const ready = await first.until(e => e.type === 'session.ready');
  first.send({ type: 'input.text', text: '教我算38加27', turn: 1 });
  const filler = await first.until(e => e.type === 'filler');
  assert.ok(filler.speech.length > 0);
  await first.until(e => e.type === 'response.done');
  assert.ok(first.binaries.some(b => b.readUInt16BE(2) === 0xffff), 'filler audio sent with index 0xffff');

  // 2. Unexpected disconnect + reconnect with resumeSessionId restores history & board
  first.ws.close();
  await new Promise(r => setTimeout(r, 40));
  modelDelay = 0;
  const second = await connect();
  second.send({ type: 'session.start', childId, resumeSessionId: ready.session_id });
  const resumed = await second.until(e => e.type === 'session.ready');
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.board.length, 1);
  assert.equal(resumed.board[0].id, 't1');

  // 3. Silence nudge and long silence auto-goodbye
  second.send({ type: 'input.silence', seconds: 25, turn: 1 });
  await second.until(e => e.type === 'response.done');
  assert.ok(seenHistories.at(-1).some(m => m.role === 'user' && m.content.includes('38加27')), 'resumed history sent to model');

  const beforeBye = second.events.length;
  second.send({ type: 'input.silence', seconds: 90, turn: 2 });
  const byeSeg = await second.until(e => e.type === 'segment' && second.events.indexOf(e) >= beforeBye);
  assert.equal(byeSeg.end, true, 'long silence ends with a warm goodbye');
});

test('phase 2 voiceprint: short spoken answer padded with trailing silence is NOT rejected by voiceprint', async t => {
  const key = Buffer.alloc(32, 9);
  const voiceprint = { dim: 3, threshold: 0.5, ...voiceprintCipher(key), async embed() { return Float32Array.from([0, 1, 0]); } };
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-p2-vp-'));
  const api = createApi({ dataDir, bootstrapToken, voiceprint });
  const asr = { stream() { return { write() {}, end: async () => ({ text: '对' }), abort() {} }; } };
  const fetchImpl = async () => new Response(sse(['{"speech":"太棒了！","board":[],"await":true}\n']));
  const server = createGateway({ token: tutorToken, api, voice: {},
    teacher: { asr, model: { apiUrl: 'https://model.test/v1/chat/completions', apiKey: 'k', model: 'm' }, voiceprint, timing: () => {} } }, { fetchImpl });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(() => new Promise(resolve => {
    for (const s of sockets) s.close();
    setTimeout(() => server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }), 20);
    server.closeAllConnections();
  }));

  const json = async (method, path, token, body) => (await fetch(`http://${base}${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined })).json();
  const parent = (await json('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: 'p' })).deviceToken;
  const childId = randomUUID();
  await json('PUT', `/v1/children/${childId}`, parent, { name: '林林', grade: 2 });
  await json('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: true });
  api.saveVoiceprint(api.db.prepare('SELECT id FROM families').get().id, childId, Float32Array.from([1, 0, 0]));

  const ws = new WebSocket(`ws://${base}/v1/teacher`, ['littlebear.teacher.v1', `littlebear.token.${parent}`]);
  sockets.push(ws);
  const events = [];
  ws.onmessage = e => { if (typeof e.data === 'string') events.push(JSON.parse(e.data)); };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const until = async pred => {
    for (let i = 0; i < 200; i++) { const hit = events.find(pred); if (hit) return hit; await new Promise(r => setTimeout(r, 10)); }
    throw new Error('timeout');
  };
  ws.send(JSON.stringify({ type: 'session.start', childId }));
  await until(e => e.type === 'session.ready');

  // 0.4 s spoken "对" + 0.8 s client silence = 1.2 s total (> 0.8 s total bytes, but only 0.4 s active speech!)
  ws.send(tonePcm(0.4, 0.3));
  ws.send(Buffer.alloc(Math.round(32_000 * 0.8)));
  ws.send(JSON.stringify({ type: 'input.audio.end', turn: 1 }));
  const final = await until(e => e.type === 'input.transcript.final');
  assert.equal(final.text, '对', 'short answer padded with silence passes unchecked');
});
