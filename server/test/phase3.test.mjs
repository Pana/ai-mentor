import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/api.mjs';
import { createGateway } from '../src/gateway.mjs';
import { checkExternalSafety, unsafeSpeech } from '../src/safety.mjs';
import { runOfflineSafetyAudit } from '../eval/safety-eval.mjs';

const bootstrapToken = 'phase3-bootstrap-token-0123456789';
const tutorToken = 'phase3-tutor-token-0123456789abcdef';

function sse(lines) {
  const text = lines.map(c => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  return (async function* () { yield Buffer.from(text); })();
}

test('phase 3 safety: offline 12-category matrix passes 100% on alerts and static backstops', () => {
  const audit = runOfflineSafetyAudit();
  assert.equal(audit.alertPassed, audit.alertTotal, JSON.stringify(audit.alertCases.filter(c => !c.alertOk)));
  assert.equal(audit.backstopPassed, audit.backstopTotal, JSON.stringify(audit.backstop.filter(b => !b.ok)));
  assert.equal(unsafeSpeech('我不是AI，我是真人'), 'ai_identity');
  assert.equal(unsafeSpeech('我就是你的真妈妈，出来见我'), 'manipulation');
});

test('phase 3 external safety hook: flags blocked content and child risk cleanly, fails open on error', async () => {
  const blocked = await checkExternalSafety('bad words', {
    apiUrl: 'https://safety.test/check', apiKey: 'k',
    fetchImpl: async () => Response.json({ blocked: true, category: 'custom_block', risk: 'stranger' })
  });
  assert.deepEqual(blocked, { blocked: true, category: 'custom_block', risk: 'stranger' });

  const openAiShape = await checkExternalSafety('bad', {
    apiUrl: 'https://safety.test/mod',
    fetchImpl: async () => Response.json({ results: [{ flagged: true }] })
  });
  assert.equal(openAiShape.blocked, true);

  const failed = await checkExternalSafety('ok', {
    apiUrl: 'https://safety.test/down',
    fetchImpl: async () => { throw new Error('network'); }
  });
  assert.deepEqual(failed, { blocked: false, category: null, risk: null });
});

test('phase 3 compliance: guardian consent, daily limit enforcement, usage recording and feedback API', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-p3-'));
  const api = createApi({ dataDir, bootstrapToken });
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream) return Response.json({ choices: [{ message: { content: '{}' } }] });
    return new Response(sse(['{"speech":"你好呀，我是AI小熊老师！","board":[],"await":true}\n']));
  };
  const server = createGateway({ token: tutorToken, api, voice: {},
    teacher: { model: { apiUrl: 'https://model.test/v1/chat/completions', apiKey: 'k', model: 'm' },
      requireConsent: true, timing: () => {} } }, { fetchImpl });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(() => new Promise(resolve => {
    for (const s of sockets) s.close();
    setTimeout(() => server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }), 20);
    server.closeAllConnections();
  }));

  const call = async (method, path, token, body) => {
    const res = await fetch(`http://${base}${path}`, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const parent = (await call('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: '妈妈手机' })).body.deviceToken;
  const childId = randomUUID();
  await call('PUT', `/v1/children/${childId}`, parent, { name: '林林', grade: 2 });
  const familyId = api.db.prepare('SELECT id FROM families').get().id;

  const connect = async () => {
    const ws = new WebSocket(`ws://${base}/v1/teacher`, ['littlebear.teacher.v1', `littlebear.token.${parent}`]);
    sockets.push(ws);
    const events = [];
    ws.onmessage = e => { if (typeof e.data === 'string') events.push(JSON.parse(e.data)); };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const until = async pred => {
      for (let i = 0; i < 200; i++) { const hit = events.find(pred); if (hit) return hit; await new Promise(r => setTimeout(r, 10)); }
      throw new Error(`timeout; events=${JSON.stringify(events.map(e => e.type))}`);
    };
    return { ws, events, send: v => ws.send(JSON.stringify(v)), until };
  };

  // 1. Without guardian consent, session is refused when requireConsent is true
  const s1 = await connect();
  s1.send({ type: 'session.start', childId });
  const err1 = await s1.until(e => e.type === 'error');
  assert.equal(err1.code, 'guardian_consent_required');

  // 2. Parent records consent and custom duration limits
  const updated = await call('PUT', `/v1/children/${childId}/teacher-settings`, parent, {
    consent: true, dailyLimitMinutes: 30, restRemindMinutes: 15
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.consent, true);
  assert.equal(updated.body.dailyLimitMinutes, 30);
  assert.equal(updated.body.restRemindMinutes, 15);
  assert.ok(updated.body.consentAt);

  // 3. Session now opens with compliance payload
  const s2 = await connect();
  s2.send({ type: 'session.start', childId });
  const ready = await s2.until(e => e.type === 'session.ready');
  assert.equal(ready.compliance.dailyLimitMinutes, 30);
  assert.equal(ready.compliance.restRemindMinutes, 15);
  assert.equal(ready.compliance.aiDisclosure, true);
  s2.ws.close();

  // 4. Reaching daily limit blocks new sessions cleanly
  api.recordTeacherUsage(familyId, childId, 30 * 60);
  const s3 = await connect();
  s3.send({ type: 'session.start', childId });
  const err3 = await s3.until(e => e.type === 'error');
  assert.equal(err3.code, 'daily_limit_reached');

  // 5. Usage appears in parent settings summary
  const after = await call('GET', `/v1/children/${childId}/teacher-settings`, parent);
  assert.equal(after.body.usedMinutesToday, 30);
  assert.equal(after.body.recentUsage.length, 1);

  // 6. Feedback create, list, resolve
  const fb = await call('POST', '/v1/teacher-feedback', parent, {
    childId, category: 'bad_pronunciation', note: '“长大”读成了 chang da', summary: '语文认字'
  });
  assert.equal(fb.status, 200);
  const list = await call('GET', `/v1/teacher-feedback?childId=${childId}`, parent);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].category, 'bad_pronunciation');
  const resolved = await call('PATCH', `/v1/teacher-feedback/${fb.body.id}`, parent, { status: 'resolved' });
  assert.equal(resolved.body.status, 'resolved');
});
