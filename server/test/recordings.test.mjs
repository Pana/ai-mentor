import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/api.mjs';
import { createGateway } from '../src/gateway.mjs';
import { createRecordings, MAX_SECONDS, wavHeader } from '../src/recordings.mjs';
import { voiceprintCipher } from '../src/voiceprint.mjs';

const bootstrapToken = 'bootstrap-token-for-tests-0123456789';
const tutorToken = 'tutor-token-for-tests-0123456789abcdef';

const files = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).filter(name => /\.(wav|json)$/.test(name)).sort() : [];

test('recordings: a WAV header for 16 kHz mono 16-bit PCM', () => {
  const header = wavHeader(32_000);
  assert.equal(header.length, 44);
  assert.equal(header.toString('ascii', 0, 4), 'RIFF');
  assert.equal(header.readUInt32LE(4), 36 + 32_000);
  assert.equal(header.readUInt32LE(24), 16_000);
  assert.equal(header.readUInt16LE(34), 16);
  assert.equal(header.readUInt32LE(40), 32_000);
});

test('recordings: off without days; kept, counted, cut at the limit, swept by day, deleted', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(createRecordings({ dir, days: 0 }).enabled, false);
  assert.equal(createRecordings({ dir, days: Number('') }).enabled, false);

  let clock = new Date(2026, 11, 1, 9, 30, 5, 7).getTime();
  const recordings = createRecordings({ dir, days: 14, now: () => clock });
  assert.equal(recordings.enabled, true);
  assert.equal(recordings.days, 14);
  const child = randomUUID();
  assert.throws(() => recordings.start('../etc', { session: 's', n: 1 }), /bad child id/);

  const first = recordings.start(child, { session: 'abcdef0123456789', n: 1 });
  first.push(new Uint8Array(16_000)); first.push(new Uint8Array(16_000));
  assert.equal(await first.finish({ result: 'heard', text: '三十八加二十七' }), true);
  assert.equal(await first.finish({ result: 'again' }), false, 'once only');
  assert.equal(await recordings.start(child, { session: 's', n: 2 }).finish({ result: 'heard' }), false, 'no audio, nothing saved');

  const day = join(dir, child, '2026-12-01');
  assert.deepEqual(files(day), ['093005-007-abcdef01-1.json', '093005-007-abcdef01-1.wav']);
  const meta = JSON.parse(readFileSync(join(day, '093005-007-abcdef01-1.json'), 'utf8'));
  assert.deepEqual([meta.session, meta.n, meta.seconds, meta.result, meta.text], ['abcdef0123456789', 1, 1, 'heard', '三十八加二十七']);
  assert.equal(readFileSync(join(day, '093005-007-abcdef01-1.wav')).length, 44 + 32_000);

  const long = recordings.start(child, { session: 's', n: 3 });
  for (let i = 0; i < MAX_SECONDS + 5; i++) long.push(new Uint8Array(32_000));
  await long.finish({ result: 'heard' });
  const stats = await recordings.stats(child);
  assert.equal(stats.sentences, 2);
  assert.equal(stats.oldestDay, '2026-12-01');
  assert.ok(stats.bytes > MAX_SECONDS * 32_000 && stats.bytes < (MAX_SECONDS + 2) * 32_000, 'a long sentence is cut at the limit');

  // Two weeks later the first day goes; a newer day stays.
  clock = new Date(2026, 11, 10, 8).getTime();
  const later = recordings.start(child, { session: 's', n: 4 });
  later.push(new Uint8Array(3200));
  await later.finish({ result: 'cancelled' });
  clock = new Date(2026, 11, 16, 8).getTime();
  const swept = await recordings.sweep();
  assert.equal(swept.files, 4);
  assert.deepEqual(readdirSync(join(dir, child)), ['2026-12-10']);

  // Turned off on the server later: what is left still ages out.
  clock = new Date(2027, 0, 30).getTime();
  assert.equal((await createRecordings({ dir, days: 0, now: () => clock }).sweep()).files, 2);
  assert.deepEqual(readdirSync(join(dir, child)), []);
  // The server restarted with it on again: counts are read from disk once.
  const restarted = createRecordings({ dir, days: 14, now: () => clock });
  const again = restarted.start(child, { session: 's', n: 5 });
  again.push(new Uint8Array(3200));
  await again.finish({ result: 'heard' });
  const gone = restarted.remove(child);
  assert.equal(gone.sentences, 1);
  await gone.done();
  assert.equal(existsSync(join(dir, child)), false);
  assert.deepEqual(await restarted.stats(child), { sentences: 0, bytes: 0, oldestDay: null });
});

const key = Buffer.alloc(32, 7);
const fakeVoiceprint = { dim: 3, threshold: 0.5, ...voiceprintCipher(key), async embed(chunks) {
  const first = Buffer.concat([].concat(chunks))[0];
  return Float32Array.from(first === 1 ? [1, 0, 0] : [0, 1, 0]);
} };
const voice = (who, seconds) => new Uint8Array(Math.round(32_000 * seconds)).fill(who);
/** What the stand-in recognizer hears: 1 is the child, 4 a cough (no words), anything else someone else. */
const HEARD = { 1: '我会了', 4: '' };

async function setup(t, { days = 14 } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-api-'));
  const recordings = createRecordings({ dir: join(dataDir, 'recordings'), days });
  // Every write the teacher starts, so a test reads the files once they are on disk rather than after a guessed delay.
  const writes = [];
  const start = recordings.start;
  recordings.start = (...args) => {
    const capture = start(...args), finish = capture.finish;
    return { ...capture, finish: outcome => { const written = finish(outcome); writes.push(written); return written; } };
  };
  const api = createApi({ dataDir, bootstrapToken, voiceprint: fakeVoiceprint, recordings });
  const asr = { stream({ onText }) {
    let heard = '';
    return { write(pcm) { heard = HEARD[pcm[0]] ?? '妈妈在打电话'; if (heard) onText(heard); },
      end: async () => ({ text: heard }), abort() {} };
  } };
  const fetchImpl = async (url, init) => (JSON.parse(init.body).stream ? new Response('data: [DONE]\n\n')
    : Response.json({ choices: [{ message: { content: '' } }] }));
  const server = createGateway({ token: tutorToken, api, voice: {},
    teacher: { asr, model: { apiUrl: 'https://model.test/v1/chat/completions', apiKey: 'k', model: 'm' }, voiceprint: fakeVoiceprint,
      timing: null } }, { fetchImpl });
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
    return { ws, events, until, send };
  }
  const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
  /** The saved notes, once at least `expected` sentences were finished (each `finish` is counted as it is called). */
  const saved = async (expected = 0) => {
    const end = Date.now() + 3000;
    while (writes.length < expected && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
    await Promise.all(writes);
    return files(join(dataDir, 'recordings', childId)).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(dataDir, 'recordings', childId, name), 'utf8')));
  };
  return { connect, call, parent, childId, dataDir, saved, settle, api };
}

test('recordings: the parent turns it on per child; each sentence is kept with what became of it', async t => {
  const { connect, call, parent, childId, saved, settle, dataDir, api } = await setup(t);
  assert.deepEqual(await call('GET', `/v1/children/${childId}/recordings`, parent),
    { available: true, enabled: false, days: 14, sentences: 0, bytes: 0, oldestDay: null });

  // Off: nothing is kept.
  const { ws, send, until } = await connect();
  send({ type: 'session.start', childId });
  await until(e => e.type === 'session.ready');
  ws.send(voice(1, 1)); send({ type: 'input.audio.end', turn: 1 });
  await until(e => e.type === 'input.transcript.final' && e.turn === 1);
  await settle();
  assert.deepEqual((await saved()), []);

  // On, during the conversation: the next sentences are kept.
  assert.equal((await call('PUT', `/v1/children/${childId}/recordings`, parent, { enabled: 'yes' })).error, 'invalid_input');
  assert.equal((await call('PUT', `/v1/children/${childId}/recordings`, parent, { enabled: true })).enabled, true);
  ws.send(voice(1, 1)); send({ type: 'input.audio.end', turn: 2 });
  await until(e => e.type === 'input.transcript.final' && e.turn === 2);
  ws.send(voice(4, 0.4)); send({ type: 'input.audio.end', turn: 3 }); // a cough: no words
  await until(e => e.type === 'input.transcript.empty' && e.turn === 3);
  ws.send(voice(2, 0.5)); send({ type: 'input.audio.cancel' }); // dropped by the client
  const kept = (await saved(3)).sort((a, b) => a.n - b.n); // waits for the cancelled sentence to be finished too
  assert.deepEqual(kept.map(m => [m.result, m.text ?? null, m.turn ?? null]), [['heard', '我会了', 2], ['heard_nothing', null, 3], ['cancelled', null, null]]);
  assert.deepEqual(kept.map(m => m.seconds), [1, 0.4, 0.5]);
  assert.equal(kept[0].endpoint, 'mic');
  assert.equal(typeof kept[0].replyInProgress, 'boolean');

  const state = await call('GET', `/v1/children/${childId}/recordings`, parent);
  assert.equal(state.sentences, 3);
  assert.ok(state.bytes > 1.9 * 32_000);

  // Another voice, with voiceprint on: kept, marked as not the child, with its score.
  await call('PUT', `/v1/children/${childId}/voiceprint`, parent, { enabled: true });
  const enroll = await connect();
  enroll.send({ type: 'session.start', childId });
  await enroll.until(e => e.type === 'session.ready');
  enroll.send({ type: 'voiceprint.enroll.start' });
  await enroll.until(e => e.type === 'voiceprint.enroll.ready');
  for (let i = 0; i < 3; i++) { enroll.ws.send(voice(1, 2)); enroll.send({ type: 'input.audio.end' }); }
  await enroll.until(e => e.type === 'voiceprint.enroll.done');
  await settle();
  assert.equal((await saved()).length, 3, 'enrollment sentences are not conversation');
  const next = await connect();
  next.send({ type: 'session.start', childId });
  await next.until(e => e.type === 'session.ready');
  next.ws.send(voice(2, 2));
  await next.until(e => e.type === 'input.rejected');
  next.ws.send(voice(2, 0.5));
  next.send({ type: 'input.audio.cancel' });
  const other = (await saved(4)).find(m => m.result === 'other_voice');
  assert.ok(other, 'the other voice is kept for testing the voiceprint');
  assert.equal(other.voiceprint, 0);
  assert.equal(other.seconds, 2.5, 'the whole sentence, also after it was rejected');

  // Delete: all gone, the setting stays. Deleting the child removes them too.
  const cleared = await call('DELETE', `/v1/children/${childId}/recordings`, parent);
  assert.deepEqual([cleared.enabled, cleared.sentences], [true, 0]);
  ws.send(voice(1, 1)); send({ type: 'input.audio.end', turn: 4 });
  await until(e => e.type === 'input.transcript.final' && e.turn === 4);
  assert.equal((await saved(5)).length, 1);
  const { family_id: familyId, created_at: createdAt } = api.db.prepare('SELECT family_id, created_at FROM children WHERE id = ?').get(childId);
  const { id: deviceId } = api.db.prepare("SELECT id FROM devices WHERE revoked_at IS NULL LIMIT 1").get();
  const child = { id: childId, createdAt };
  assert.equal(api.recordingFor(familyId, child, deviceId), true);
  assert.equal(api.recordingFor(randomUUID(), child, deviceId), false, 'only for the family the child belongs to');
  assert.equal(api.recordingFor(familyId, { id: childId, createdAt: '2000-01-01T00:00:00.000Z' }, deviceId), false, 'not for another child under the same id');
  assert.equal(api.recordingFor(familyId, child, randomUUID()), false, 'not from a device that is not let in');
  await call('DELETE', `/v1/children/${childId}`, parent);
  assert.equal(existsSync(join(dataDir, 'recordings', childId)), false);
  assert.equal(api.recordingFor(familyId, child, deviceId), false);
});

test('recordings: a server without TEACHER_RECORDINGS_DAYS keeps nothing even when a parent turned it on', async t => {
  const { connect, call, parent, childId, saved, settle } = await setup(t, { days: 0 });
  const state = await call('PUT', `/v1/children/${childId}/recordings`, parent, { enabled: true });
  assert.deepEqual([state.available, state.enabled, state.days], [false, true, 0]);
  const { ws, send, until } = await connect();
  send({ type: 'session.start', childId });
  await until(e => e.type === 'session.ready');
  ws.send(voice(1, 1)); send({ type: 'input.audio.end', turn: 1 });
  await until(e => e.type === 'input.transcript.final');
  await settle();
  assert.deepEqual((await saved()), []);
});

test('recordings: a big chunk is cut at the limit, empty chunks are ignored, deletion wins over a write under way', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-edge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const recordings = createRecordings({ dir, days: 1, now: () => new Date(2026, 11, 1, 9).getTime() });
  const child = randomUUID();
  const huge = recordings.start(child, { session: 's', n: 1 });
  for (let i = 0; i < 10_000; i++) huge.push(new Uint8Array(0));
  huge.push(new Uint8Array(4 * 1024 * 1024)); // one WebSocket message, past the limit on its own
  assert.equal(await huge.finish({ result: 'heard' }), true);
  const [json] = files(join(dir, child)).filter(name => name.endsWith('.json'));
  const meta = JSON.parse(readFileSync(join(dir, child, json), 'utf8'));
  assert.deepEqual([meta.seconds, meta.cutAtSeconds, meta.keepUntil], [MAX_SECONDS, MAX_SECONDS, '2026-12-02']);
  assert.equal((await recordings.stats(child)).bytes, 44 + MAX_SECONDS * 32_000 + readFileSync(join(dir, child, json)).length, 'audio, header and notes are counted');

  const pending = recordings.start(child, { session: 's', n: 2 });
  pending.push(new Uint8Array(3200));
  const written = pending.finish({ result: 'heard' });
  const removal = recordings.remove(child);
  assert.ok(removal.sentences >= 1);
  await removal.done();
  assert.equal(await written, false);
  assert.deepEqual(files(join(dir, child)), [], 'nothing written after the parent deleted everything');
  assert.deepEqual(await recordings.stats(child), { sentences: 0, bytes: 0, oldestDay: null });

  // Heard before the parent deleted everything, finished after: not saved. The next sentence is.
  const before = recordings.start(child, { session: 's', n: 3 });
  before.push(new Uint8Array(3200));
  recordings.remove(child);
  assert.equal(await before.finish({ result: 'heard' }), false);
  const after = recordings.start(child, { session: 's', n: 4 });
  after.push(new Uint8Array(3200));
  assert.equal(await after.finish({ result: 'heard' }), true);
  assert.equal((await recordings.stats(child)).sentences, 1);
});

test('recordings: turning it off drops sentences being heard; tiny messages; a cap on sentences', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-revoke-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const recordings = createRecordings({ dir, days: 14, maxSentences: 3 });
  const child = randomUUID();
  const heard = recordings.start(child, { session: 's', n: 1 });
  heard.push(new Uint8Array(3200));
  recordings.revoke(child);
  assert.equal(await heard.finish({ result: 'heard' }), false, 'the parent said no while the child was talking');
  assert.equal((await recordings.stats(child)).sentences, 0);

  // Two bytes at a time, the audio still arrives whole and in order.
  const tiny = recordings.start(child, { session: 's', n: 2 });
  for (let i = 0; i < 40_000; i++) tiny.push(Uint8Array.of(i & 0xff, (i >> 8) & 0xff));
  assert.equal(await tiny.finish({ result: 'heard' }), true);
  const [wav] = files(join(dir, child)).filter(name => name.endsWith('.wav'));
  const pcm = readFileSync(join(dir, child, wav)).subarray(44);
  assert.equal(pcm.length, 80_000);
  assert.deepEqual([pcm.readUInt16LE(0), pcm.readUInt16LE(2 * 12_345), pcm.readUInt16LE(79_998)], [0, 12_345, 39_999]);

  for (const n of [3, 4]) {
    const more = recordings.start(child, { session: 's', n });
    more.push(new Uint8Array(640));
    assert.equal(await more.finish({ result: 'cancelled' }), true, `sentence ${n}`);
  }
  assert.equal(recordings.start(child, { session: 's', n: 5 }), null, 'at the cap nothing is even held');
  assert.equal((await recordings.stats(child)).sentences, 3, 'no more than the cap, however small');
});

test('recordings: audio held in memory is bounded across all sentences', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-pending-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const recordings = createRecordings({ dir, days: 14, maxPending: 3 * 64 * 1024 });
  const [one, two] = [randomUUID(), randomUUID()];
  const big = recordings.start(one, { session: 's', n: 1 });
  big.push(new Uint8Array(2 * 64 * 1024)); // two blocks held
  const small = recordings.start(two, { session: 's', n: 1 });
  small.push(new Uint8Array(3200)); // the third
  assert.equal(recordings.start(two, { session: 's', n: 2 }), null, 'nothing left to hold another sentence');
  big.push(new Uint8Array(3200)); // needs a fourth block: this sentence is given up
  assert.equal(await big.finish({ result: 'heard' }), false);
  assert.equal(await small.finish({ result: 'heard' }), true);
  const again = recordings.start(one, { session: 's', n: 2 });
  assert.notEqual(again, null, 'held audio is let go once written or given up');
  again.push(new Uint8Array(3200));
  assert.equal(await again.finish({ result: 'heard' }), true);
});

test('recordings: each day keeps the deadline it was made with', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-days-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = new Date(2026, 11, 1, 9).getTime();
  const child = randomUUID();
  const one = createRecordings({ dir, days: 1, now: () => clock }).start(child, { session: 's', n: 1 });
  one.push(new Uint8Array(3200));
  await one.finish({ result: 'heard' });
  assert.equal(readFileSync(join(dir, child, '2026-12-01', '.keep-until'), 'utf8').trim(), '2026-12-02');
  // Restarted the same day with 30 days: a new sentence does not move the day's deadline later.
  const same = createRecordings({ dir, days: 30, now: () => clock }).start(child, { session: 's', n: 9 });
  same.push(new Uint8Array(3200));
  await same.finish({ result: 'heard' });
  assert.equal(readFileSync(join(dir, child, '2026-12-01', '.keep-until'), 'utf8').trim(), '2026-12-02');
  clock = new Date(2026, 11, 1, 23).getTime();
  assert.equal((await createRecordings({ dir, days: 30, now: () => clock }).sweep()).files, 0, 'not before its day');
  // On the deadline day itself, turned up to 30 days or not: gone.
  clock = new Date(2026, 11, 2, 0, 30).getTime();
  assert.equal((await createRecordings({ dir, days: 30, now: () => clock }).sweep()).files, 4);
  assert.equal(existsSync(join(dir, child, '2026-12-01')), false);
  // Restarted the same day with fewer days: the earlier deadline is written.
  clock = new Date(2026, 11, 2, 9).getTime();
  for (const [n, keep] of [[10, 30], [11, 2]]) {
    const sentence = createRecordings({ dir, days: keep, now: () => clock }).start(child, { session: 's', n });
    sentence.push(new Uint8Array(3200));
    await sentence.finish({ result: 'heard' });
  }
  assert.equal(readFileSync(join(dir, child, '2026-12-02', '.keep-until'), 'utf8').trim(), '2026-12-04');
  rmSync(join(dir, child, '2026-12-02'), { recursive: true });
  // Turned down: what is kept goes sooner.
  clock = new Date(2026, 11, 3, 9).getTime();
  const long = createRecordings({ dir, days: 30, now: () => clock }).start(child, { session: 's', n: 2 });
  long.push(new Uint8Array(3200));
  await long.finish({ result: 'heard' });
  clock = new Date(2026, 11, 6, 9).getTime();
  assert.equal((await createRecordings({ dir, days: 0, now: () => clock }).sweep()).files, 0, 'off: kept until its own day');
  assert.equal((await createRecordings({ dir, days: 2, now: () => clock }).sweep()).files, 2, 'down to 2 days: goes now');
});

test('recordings: what is kept can still be seen and deleted after the server turns recording off', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-off-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const childId = randomUUID();
  const before = createRecordings({ dir: join(dataDir, 'recordings'), days: 14 }).start(childId, { session: 's', n: 1 });
  before.push(new Uint8Array(3200));
  await before.finish({ result: 'heard' });
  const api = createApi({ dataDir, bootstrapToken, recordings: createRecordings({ dir: join(dataDir, 'recordings'), days: 0 }) });
  t.after(() => api.close());
  const server = (await import('node:http')).createServer(api.handle).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, token, body) => (await fetch(`${base}${path}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();
  const parent = (await call('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: 'iPhone' })).deviceToken;
  await call('PUT', `/v1/children/${childId}`, parent, { name: '林林', grade: 2 });
  const state = await call('GET', `/v1/children/${childId}/recordings`, parent);
  assert.deepEqual([state.available, state.sentences], [false, 1]);
  assert.equal((await call('DELETE', `/v1/children/${childId}/recordings`, parent)).sentences, 0);
  assert.equal(existsSync(join(dataDir, 'recordings', childId)), false);
  // A parent can still say no while the server has it off, so turning it back on does not record this child.
  await call('PUT', `/v1/children/${childId}/recordings`, parent, { enabled: true });
  const off = await call('PUT', `/v1/children/${childId}/recordings`, parent, { enabled: false });
  assert.deepEqual([off.available, off.enabled], [false, false]);
});

test('recordings: a full disk or bad folder never breaks the conversation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-bad-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = randomUUID();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, child), 'a file where the folder should be');
  const errors = [];
  const recordings = createRecordings({ dir, days: 1, onError: error => errors.push(error) });
  const one = recordings.start(child, { session: 's', n: 1 });
  one.push(new Uint8Array(100));
  assert.equal(await one.finish({ result: 'heard' }), false);
  assert.equal(errors.length, 1);
});

test('recordings: a limit for all children, an odd byte, a day already over, and letting go at once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-total-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = new Date(2026, 11, 1, 23, 59).getTime();
  const [one, two] = [randomUUID(), randomUUID()];
  const recordings = createRecordings({ dir, days: 1, now: () => clock, maxTotalSentences: 2, maxPending: 64 * 1024 });
  for (const child of [one, two]) {
    const sentence = recordings.start(child, { session: 's', n: 1 });
    sentence.push(new Uint8Array(3201)); // half a sample at the end
    assert.equal(await sentence.finish({ result: 'heard' }), true);
  }
  const [wav] = files(join(dir, one, '2026-12-01')).filter(name => name.endsWith('.wav'));
  assert.equal(readFileSync(join(dir, one, '2026-12-01', wav)).length, 44 + 3200, 'whole samples only');
  assert.deepEqual(files(join(dir, one, '2026-12-01')).filter(name => name.startsWith('.') && name !== '.keep-until'), [], 'no half-written files left');
  const third = randomUUID();
  const over = recordings.start(third, { session: 's', n: 1 });
  over.push(new Uint8Array(3200));
  assert.equal(await over.finish({ result: 'heard' }), false, 'all children together are at the limit');

  // Started on Dec 1 (kept 1 day), finished after midnight: its day is over, its folder is not made again.
  recordings.remove(one); recordings.remove(two);
  const late = recordings.start(third, { session: 's', n: 2 });
  late.push(new Uint8Array(3200));
  clock = new Date(2026, 11, 2, 0, 1).getTime();
  assert.equal(await late.finish({ result: 'heard' }), false);
  assert.equal(existsSync(join(dir, third, '2026-12-01')), false);

  // Turning it off lets go of the audio being held right away: another sentence fits in the memory budget.
  const held = recordings.start(third, { session: 's', n: 3 });
  held.push(new Uint8Array(3200));
  assert.equal(recordings.start(one, { session: 's', n: 9 }), null, 'the one block is taken');
  recordings.revoke(third);
  held.push(new Uint8Array(3200)); // ignored now
  assert.notEqual(recordings.start(one, { session: 's', n: 10 }), null);
  assert.equal(await held.finish({ result: 'heard' }), false);
});

test('recordings: off records nothing; half-written files go at startup; a swept or deleted day is not counted twice', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-race-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = randomUUID();
  assert.equal(createRecordings({ dir, days: 0 }).start(child, { session: 's', n: 1 }), null, 'turned off on the server');

  // A stopped server left a staged sentence and a marker being replaced: removed before anything is written.
  mkdirSync(join(dir, child, '2026-12-01'), { recursive: true });
  for (const name of ['.093005-007-s-1.abcd.wav', '.093005-007-s-1.abcd.json', '.keep-until.ffff']) writeFileSync(join(dir, child, '2026-12-01', name), 'x');
  let clock = new Date(2026, 11, 1, 9).getTime();
  const recordings = createRecordings({ dir, days: 1, now: () => clock });
  const one = recordings.start(child, { session: 's', n: 2 });
  one.push(new Uint8Array(3200));
  assert.equal(await one.finish({ result: 'heard' }), true);
  assert.deepEqual(readdirSync(join(dir, child, '2026-12-01')).filter(name => name.startsWith('.')), ['.keep-until']);
  assert.equal((await recordings.stats(child)).sentences, 1);

  // Swept while a write of the same day is under way: the write fails, and nothing is taken back from a slot that is gone.
  const late = recordings.start(child, { session: 's', n: 3 });
  late.push(new Uint8Array(3200));
  const written = late.finish({ result: 'heard' });
  clock = new Date(2026, 11, 2, 9).getTime();
  await recordings.sweep();
  assert.equal(await written, false);
  clock = new Date(2026, 11, 2, 10).getTime();
  const next = recordings.start(child, { session: 's', n: 4 });
  next.push(new Uint8Array(3200));
  assert.equal(await next.finish({ result: 'heard' }), true);
  assert.equal((await recordings.stats(child)).sentences, 1, 'counts never go below what is on disk');

  // Deleted while a write is under way: once settled, nothing of it is on disk.
  const racing = recordings.start(child, { session: 's', n: 5 });
  racing.push(new Uint8Array(3200));
  const pending = racing.finish({ result: 'heard' });
  await new Promise(resolve => setImmediate(resolve));
  await recordings.remove(child).done();
  assert.equal(await pending, false);
  assert.equal(existsSync(join(dir, child)) ? readdirSync(join(dir, child)).length : 0, 0);
  assert.deepEqual(await recordings.stats(child), { sentences: 0, bytes: 0, oldestDay: null });
});

test('recordings: a deletion is put back when the child is not deleted after all; a finished child is forgotten', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const recordings = createRecordings({ dir, days: 14 });
  const child = randomUUID();
  const one = recordings.start(child, { session: 's', n: 1 });
  one.push(new Uint8Array(3200));
  assert.equal(await one.finish({ result: 'heard' }), true);
  const removal = recordings.remove(child);
  assert.equal(existsSync(join(dir, child)), false, 'moved aside at once');
  assert.equal((await recordings.stats(child)).sentences, 0);
  removal.restore();
  assert.equal((await recordings.stats(child)).sentences, 1, 'back, and counted again');
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.')), [], 'nothing left aside');

  await recordings.remove(child).done();
  assert.deepEqual(readdirSync(dir), [], 'gone for good, and the child is forgotten');
});

test('recordings: after a crash, a child deletion is finished or undone as the database says; half-published pairs go', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'littlebear-recordings-recover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [kept, gone] = [randomUUID(), randomUUID()];
  const first = createRecordings({ dir, days: 14 });
  for (const child of [kept, gone]) {
    const sentence = first.start(child, { session: 's', n: 1 });
    sentence.push(new Uint8Array(3200));
    assert.equal(await sentence.finish({ result: 'heard' }), true);
    first.remove(child, { forChild: true }); // the server stops here, before either deletion is committed or undone
  }
  // A WAV whose notes were never published: cut off between the two renames.
  mkdirSync(join(dir, kept, '2026-12-01'), { recursive: true });
  writeFileSync(join(dir, kept, '2026-12-01', '090000-000-s-9.wav'), 'x');

  const restarted = createRecordings({ dir, days: 14 });
  await restarted.recover(child => child === kept);
  assert.equal((await restarted.stats(kept)).sentences, 1, 'its deletion rolled back: the recording is back');
  assert.equal(existsSync(join(dir, gone)), false);
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.')), [], 'nothing left aside');
  assert.equal(existsSync(join(dir, kept, '2026-12-01', '090000-000-s-9.wav')), false, 'a WAV without its notes is removed');

  const dropped = restarted.start(kept, { session: 's', n: 2 });
  dropped.push(new Uint8Array(3200));
  dropped.cancel();
  assert.equal(await dropped.finish({ result: 'heard' }), false, 'cancelled: never saved');
  assert.equal((await restarted.stats(kept)).sentences, 1);
});
