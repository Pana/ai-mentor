import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/api.mjs';
import { createGateway } from '../src/gateway.mjs';
import { average, consistency, cosine, createVoiceprint, fromBlob, toBlob } from '../src/voiceprint.mjs';

const bootstrapToken = 'bootstrap-token-for-tests-0123456789';
const tutorToken = 'tutor-token-for-tests-0123456789abcdef';

test('voiceprint math: cosine, average of unit vectors, consistency, stored bytes', () => {
  assert.equal(cosine([1, 0], [2, 0]), 1);
  assert.equal(cosine([1, 0], [0, 3]), 0);
  assert.deepEqual([...average([[2, 0], [0, 5]])], [0.5, 0.5], 'each vector counts the same, however long');
  assert.ok(consistency([[1, 0], [0.9, 0.1], [1, 0.05]]) > 0.95);
  assert.ok(consistency([[1, 0], [1, 0], [0, 1]]) < 0.5, 'one sentence read by someone else');
  const vector = Float32Array.from([0.25, -1, 3.5]);
  assert.deepEqual(fromBlob(toBlob(vector)), vector);
  assert.equal(fromBlob(new Uint8Array(5)), null);
});

test('voiceprint: no model file means the feature is off', () => {
  assert.equal(createVoiceprint({ modelPath: '/nonexistent/model.onnx', quiet: true }), null);
  assert.equal(createVoiceprint({}), null);
});

// The real model, when it has been fetched (scripts/fetch-speaker-model.sh). Not in git, so usually skipped in CI.
const realModel = process.env.SPEAKER_MODEL || join(import.meta.dirname, '..', 'data', 'models', 'speaker-campplus.onnx');
test('voiceprint: the real speaker model gives one 192-number vector per stretch of audio', { skip: !existsSync(realModel) && 'no speaker model' }, () => {
  const voiceprint = createVoiceprint({ modelPath: realModel });
  assert.ok(voiceprint);
  assert.equal(voiceprint.dim, 192);
  const pcm = Buffer.alloc(32_000 * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 7) * Math.sin(i / 900) * 8000), i * 2);
  const vector = voiceprint.embed(pcm);
  assert.equal(vector.length, 192);
  assert.ok(cosine(vector, voiceprint.embed([pcm.subarray(0, 32_000), pcm.subarray(32_000)])) > 0.999, 'chunks are joined');
});

/** A stand-in for the model: audio whose bytes are 1 is the child, 2 is someone else, 3 is a voice in between. */
const fakeVoiceprint = { dim: 3, threshold: 0.5, embed(chunks) {
  const first = Buffer.concat([].concat(chunks))[0];
  return Float32Array.from(first === 1 ? [1, 0, 0] : first === 2 ? [0, 1, 0] : [0.6, 0.8, 0]);
} };
const voice = (who, seconds) => new Uint8Array(Math.round(32_000 * seconds)).fill(who);

async function setup(t, { voiceprint = fakeVoiceprint } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-voiceprint-'));
  const api = createApi({ dataDir, bootstrapToken, voiceprintAvailable: Boolean(voiceprint) });
  const asrLog = { streams: 0, aborted: 0, written: 0 };
  const asr = { stream({ onText }) {
    asrLog.streams++;
    let heard = '';
    return { write(pcm) { asrLog.written += pcm.length; heard = pcm[0] === 1 ? '我会了' : pcm[0] === 2 ? '妈妈在打电话' : '嗯'; onText(heard); },
      end: async () => ({ text: heard }), abort() { asrLog.aborted++; } };
  } };
  const fetchImpl = async (url, init) => (JSON.parse(init.body).stream ? new Response('data: [DONE]\n\n')
    : Response.json({ choices: [{ message: { content: '' } }] }));
  const server = createGateway({ token: tutorToken, api, voice: {},
    teacher: { asr, model: { apiUrl: 'https://model.test/v1/chat/completions', apiKey: 'k', model: 'm' }, voiceprint } }, { fetchImpl });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(() => new Promise(resolve => {
    for (const ws of sockets) ws.close();
    setTimeout(() => server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }), 20);
    server.closeAllConnections();
  }));
  const call = async (method, path, token, body) => (await fetch(`http://${base}${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const parent = (await call('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: 'iPhone' })).deviceToken;
  const childId = randomUUID();
  await call('PUT', `/v1/children/${childId}`, parent, { name: '林林', grade: 2 });

  async function connect() {
    const ws = new WebSocket(`ws://${base}/v1/teacher`, { headers: { Authorization: `Bearer ${parent}` } });
    sockets.push(ws);
    const events = [];
    ws.onmessage = event => { if (typeof event.data === 'string') events.push(JSON.parse(event.data)); };
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const until = (predicate, ms = 2000) => new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        const found = events.find(predicate);
        if (found) { clearInterval(timer); resolve(found); } else if (Date.now() - start > ms) { clearInterval(timer); reject(new Error(`timeout; got ${JSON.stringify(events.map(e => e.type))}`)); }
      }, 3);
    });
    const send = value => ws.send(JSON.stringify(value));
    const settle = () => new Promise(resolve => setTimeout(resolve, 40));
    return { ws, events, until, send, settle };
  }
  return { connect, call, parent, childId, asrLog };
}

test('voiceprint: the parent turns it on, the child enrolls by reading three sentences', async t => {
  const { connect, call, parent, childId } = await setup(t);
  assert.deepEqual(await call('GET', `/v1/children/${childId}/voiceprint`, parent),
    { available: true, enabled: false, enrolled: false, enrolledAt: null });
  assert.equal((await call('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: 'yes' })).error, 'invalid_input');
  assert.equal((await call('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: true })).enabled, true);

  const { ws, send, until, events, settle } = await connect();
  send({ type: 'session.start', childId });
  assert.deepEqual((await until(e => e.type === 'session.ready')).voiceprint, { enabled: true, enrolled: false });
  send({ type: 'voiceprint.enroll.start' });
  const ready = await until(e => e.type === 'voiceprint.enroll.ready');
  assert.equal(ready.needed, 3);
  assert.equal(ready.sentences.length, 3);

  ws.send(voice(1, 0.5)); send({ type: 'input.audio.end', turn: 1 });
  assert.deepEqual(await until(e => e.type === 'voiceprint.enroll.sample'), { type: 'voiceprint.enroll.sample', ok: false, count: 0, needed: 3, reason: 'short' });
  // One sentence read by someone else: the three do not agree, the child starts again.
  for (const who of [1, 1, 2]) { ws.send(voice(who, 2)); send({ type: 'input.audio.end' }); }
  await until(e => e.type === 'voiceprint.enroll.failed');
  assert.equal(events.find(e => e.type === 'voiceprint.enroll.failed').reason, 'inconsistent');
  events.length = 0;
  for (let i = 0; i < 3; i++) { ws.send(voice(1, 1)); ws.send(voice(1, 1)); send({ type: 'input.audio.end' }); }
  await until(e => e.type === 'voiceprint.enroll.done');
  assert.deepEqual(events.filter(e => e.type === 'voiceprint.enroll.sample').map(e => [e.ok, e.count]), [[true, 1], [true, 2], [true, 3]]);
  assert.ok(!events.some(e => e.type?.startsWith('input.transcript')), 'enrollment is not a conversation');
  await settle();
  const state = await call('GET', `/v1/children/${childId}/voiceprint`, parent);
  assert.equal(state.enrolled, true);
  assert.match(state.enrolledAt, /^\d{4}-/);

  // Forgetting the voice: the next session asks to enroll again.
  assert.equal((await call('DELETE', `/v1/children/${childId}/voiceprint`, parent)).enrolled, false);
  const next = await connect();
  next.send({ type: 'session.start', childId });
  assert.deepEqual((await next.until(e => e.type === 'session.ready')).voiceprint, { enabled: true, enrolled: false });
});

test('voiceprint: another voice is dropped like noise, the child is heard, short words pass', async t => {
  const { connect, call, parent, childId, asrLog } = await setup(t);
  await call('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: true });
  const enroll = await connect();
  enroll.send({ type: 'session.start', childId });
  await enroll.until(e => e.type === 'session.ready');
  enroll.send({ type: 'voiceprint.enroll.start' });
  await enroll.until(e => e.type === 'voiceprint.enroll.ready');
  for (let i = 0; i < 3; i++) { enroll.ws.send(voice(1, 2)); enroll.send({ type: 'input.audio.end' }); }
  await enroll.until(e => e.type === 'voiceprint.enroll.done');
  enroll.ws.close();

  const { ws, send, until, events, settle } = await connect();
  send({ type: 'session.start', childId });
  assert.deepEqual((await until(e => e.type === 'session.ready')).voiceprint, { enabled: true, enrolled: true });

  // Mum on the phone: nothing is shown until 1.5 s are in, then the sentence is dropped.
  ws.send(voice(2, 1));
  await settle();
  assert.ok(!events.some(e => e.type === 'input.transcript.partial'), 'words wait for the voice check');
  ws.send(voice(2, 0.6));
  await until(e => e.type === 'input.rejected');
  assert.equal(events.find(e => e.type === 'input.rejected').reason, 'speaker');
  assert.equal(asrLog.aborted, 1, 'recognition stops');
  const written = asrLog.written;
  ws.send(voice(2, 0.5)); // still in flight when the client cancels
  send({ type: 'input.audio.cancel' });
  await settle();
  assert.equal(asrLog.written, written, 'the rest of that sentence is not recognized');
  assert.ok(!events.some(e => e.type === 'input.transcript.partial'));

  // An old client that does not know `input.rejected` ends the sentence instead: it hears nothing.
  ws.send(voice(2, 2));
  await until(e => e.type === 'input.rejected' && events.filter(x => x.type === 'input.rejected').length === 2);
  send({ type: 'input.audio.end', turn: 1 });
  assert.equal((await until(e => e.type === 'input.transcript.empty')).turn, 1);

  // The child: the words held back during the check are shown, and the sentence is answered.
  ws.send(voice(1, 1)); ws.send(voice(1, 1));
  assert.equal((await until(e => e.type === 'input.transcript.partial')).text, '我会了');
  send({ type: 'input.audio.end', turn: 2 });
  assert.equal((await until(e => e.type === 'input.transcript.final')).turn, 2);

  // A sentence that ends before 1.5 s is checked when it ends.
  ws.send(voice(2, 1.2));
  send({ type: 'input.audio.end', turn: 3 });
  await until(e => e.type === 'input.transcript.empty' && e.turn === 3);
  assert.equal(events.filter(e => e.type === 'input.rejected').length, 2, 'no rejection message once the sentence has ended');

  // Too short to tell (对、嗯): let through unchecked.
  ws.send(voice(2, 0.5));
  send({ type: 'input.audio.end', turn: 4 });
  assert.equal((await until(e => e.type === 'input.transcript.final' && e.turn === 4)).text, '妈妈在打电话');

  // The parent turns it off: the next session hears everyone.
  await call('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: false });
  const off = await connect();
  off.send({ type: 'session.start', childId });
  assert.deepEqual((await off.until(e => e.type === 'session.ready')).voiceprint, { enabled: false, enrolled: false });
  off.ws.send(voice(2, 2));
  assert.equal((await off.until(e => e.type === 'input.transcript.partial')).text, '妈妈在打电话');
  off.send({ type: 'voiceprint.enroll.start' });
  assert.equal((await off.until(e => e.type === 'error')).code, 'voiceprint_unavailable');
});

test('voiceprint: without the model the session says so and the parent sees it is not available', async t => {
  const { connect, call, parent, childId } = await setup(t, { voiceprint: null });
  assert.equal((await call('GET', `/v1/children/${childId}/voiceprint`, parent)).available, false);
  await call('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: true });
  const { send, until } = await connect();
  send({ type: 'session.start', childId });
  assert.equal((await until(e => e.type === 'session.ready')).voiceprint, null);
});
