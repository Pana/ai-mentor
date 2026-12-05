import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createGateway } from '../src/gateway.mjs';
import { createApi, localParts } from '../src/api.mjs';
import { validateParseReply } from '../src/parse.mjs';

const bootstrapToken = 'parent-bootstrap-token-not-a-secret';
const tutorToken = 'device-test-token-not-a-secret-12345';
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const m4a = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypM4A '), Buffer.alloc(8)]);
// 2026-11-09 is a Monday. 10:00Z is 18:00 in Beijing: before the 19:30 finish time and the 19:00 reward window.
const beijing = (date, time) => Date.parse(`${date}T${time}:00+08:00`);

async function setup(t, { model = {}, fetchImpl } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-'));
  const clock = { ms: beijing('2026-11-09', '18:00') };
  const api = createApi({ dataDir, bootstrapToken, model, fetchImpl, now: () => clock.ms });
  const server = createGateway({ token: tutorToken, api });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, { token, body, raw, type, headers: extra } = {}) {
    const headers = { ...extra };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (raw) headers['Content-Type'] = type;
    const response = await fetch(base + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, headers: response.headers, body: isJson ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  }
  const parent = (await call('POST', '/v1/devices/bootstrap', { body: { token: bootstrapToken, deviceId: randomUUID(), name: '妈妈的 iPhone' } })).body.deviceToken;
  const { code } = (await call('POST', '/v1/devices/pairing-codes', { token: parent, body: {} })).body;
  const child = (await call('POST', '/v1/devices/pair', { body: { code, deviceId: randomUUID(), name: '林林的 iPad' } })).body.deviceToken;
  const childId = randomUUID();
  await call('PUT', `/v1/children/${childId}`, { token: parent, body: { name: '林林', grade: 2 } });
  const upload = async (bytes = jpeg, type = 'image/jpeg', token = child) => {
    const id = randomUUID();
    assert.equal((await call('PUT', `/v1/files/${id}`, { token, raw: bytes, type })).status, 200);
    return id;
  };
  const addHomework = async (fields = {}) => (await call('POST', '/v1/homework', { token: parent, body: { items: [{
    id: randomUUID(), childId, subject: 'MATH', date: '2026-11-09', content: '口算本第 12 页', mode: 'OFFLINE', ...fields }] } })).body.items[0];
  const submit = async (hw, fields = {}) => call('POST', `/v1/homework/${hw.id}/submissions`, { token: child,
    body: { id: randomUUID(), fileIds: [await upload()], submittedAt: new Date(clock.ms).toISOString(), ...fields } });
  const balance = async () => (await call('GET', `/v1/rewards?childId=${childId}`, { token: child })).body;
  return { api, call, clock, parent, child, childId, upload, addHomework, submit, balance, dataDir };
}

test('unused uploads are removed after the grace period; files in use, fresh uploads and retried uploads stay', async t => {
  const { api, call, clock, parent, child, upload, addHomework, submit, dataDir } = await setup(t);
  const familyDir = () => join(dataDir, 'files', readdirSync(join(dataDir, 'files'))[0]);
  const hour = 3600_000;

  // In use: a homework picture, a submitted photo and a red-pen overlay.
  const attachment = await upload(jpeg, 'image/jpeg', parent);
  const hw = await addHomework({ attachmentIds: [attachment] });
  const submission = (await submit(hw)).body.submissions[0];
  const overlay = await upload(Buffer.from([1, 2, 3]), 'application/octet-stream', parent);
  assert.equal((await call('POST', `/v1/submissions/${submission.id}/review`, { token: parent, body: { grade: 'GOOD', annotationFileIds: [overlay] } })).status, 200);
  // Unused: the pictures of a save that failed after they went up, one with its list thumbnail.
  const orphan = await upload(jpeg, 'image/jpeg', parent);
  assert.equal((await call('PUT', `/v1/files/${orphan}/thumb`, { token: parent, raw: jpeg, type: 'image/jpeg' })).status, 200);
  const queued = await upload();   // a child's photo whose submission is still queued on the tablet
  const stalePart = join(familyDir(), `${randomUUID()}.${randomUUID()}.part`);
  writeFileSync(stalePart, 'half an upload');
  utimesSync(stalePart, new Date(clock.ms - 2 * hour), new Date(clock.ms - 2 * hour));

  // Within the grace period nothing goes, not even the unused files.
  clock.ms += 23 * hour;
  assert.deepEqual(api.sweepFiles(), { files: 0, bytes: 0 });
  // The tablet retries its queued submission: sending the photo again marks it as fresh.
  assert.equal((await call('PUT', `/v1/files/${queued}`, { token: child, raw: jpeg, type: 'image/jpeg' })).status, 200);

  clock.ms += 2 * hour;
  assert.deepEqual(api.sweepFiles(), { files: 1, bytes: jpeg.length });
  assert.equal((await call('GET', `/v1/files/${orphan}`, { token: parent })).status, 404);
  assert.ok(!existsSync(join(familyDir(), orphan)) && !existsSync(join(familyDir(), `${orphan}.thumb`)), 'blob and thumbnail are deleted');
  assert.ok(!existsSync(stalePart), 'a stopped upload is cleared');
  for (const id of [attachment, submission.fileIds[0], overlay, queued]) assert.equal((await call('GET', `/v1/files/${id}`, { token: parent })).status, 200);

  // The retried submission arrives after the sweep and still finds its photo.
  const second = await addHomework();
  assert.equal((await call('POST', `/v1/homework/${second.id}/submissions`, { token: child,
    body: { id: randomUUID(), fileIds: [queued], submittedAt: new Date(clock.ms).toISOString() } })).status, 200);
  // Two days on, with a short grace period, the files in use are still all there.
  clock.ms += 48 * hour;
  assert.deepEqual(api.sweepFiles({ graceMs: hour }), { files: 0, bytes: 0 });
});

test('family time is computed in Beijing time', () => {
  assert.deepEqual(localParts(Date.parse('2026-11-09T16:30:00Z'), 'Asia/Shanghai'), { date: '2026-11-10', time: '00:30' });
});

test('devices: bootstrap needs the secret, pairing codes are single use, roles are enforced, revoked devices are locked out', async t => {
  const { call, parent, child } = await setup(t);
  assert.equal((await call('POST', '/v1/devices/bootstrap', { body: { token: 'wrong', deviceId: randomUUID() } })).status, 401);
  const { code } = (await call('POST', '/v1/devices/pairing-codes', { token: parent, body: {} })).body;
  assert.equal((await call('POST', '/v1/devices/pair', { body: { code, deviceId: randomUUID() } })).status, 200);
  assert.equal((await call('POST', '/v1/devices/pair', { body: { code, deviceId: randomUUID() } })).status, 401);
  assert.equal((await call('GET', '/v1/homework?from=2026-11-01&to=2026-11-09')).status, 401);
  assert.equal((await call('POST', '/v1/homework', { token: child, body: { items: [] } })).status, 403);
  assert.equal((await call('POST', '/v1/devices/pairing-codes', { token: child, body: {} })).status, 403);
  const me = (await call('GET', '/v1/me', { token: child })).body;
  assert.equal(me.device.role, 'child');
  assert.equal(me.family.today, '2026-11-09');
  assert.equal(me.rules.finishTime, '19:30');
  const devices = (await call('GET', '/v1/devices', { token: parent })).body.devices;
  const childDevice = devices.find(d => d.role === 'child' && d.name === '林林的 iPad');
  assert.equal((await call('DELETE', `/v1/devices/${childDevice.id}`, { token: parent })).status, 200);
  assert.equal((await call('GET', '/v1/me', { token: child })).status, 401);
});

const register = (call, fields = {}) => call('POST', '/v1/accounts/register', { body: {
  phone: '13800138000', password: 'bear-pass-123', name: '妈妈', deviceId: randomUUID(), deviceName: '妈妈的 iPhone', ...fields } });
const login = (call, fields = {}) => call('POST', '/v1/accounts/login', { body: {
  phone: '13800138000', password: 'bear-pass-123', deviceId: randomUUID(), deviceName: '新手机', ...fields } });

test('accounts: registering makes a new family, phone numbers are unique, login checks the password', async t => {
  const { call, childId } = await setup(t);
  const mom = await register(call, { phone: '138 0013 8000' });
  assert.equal(mom.status, 200);
  assert.equal(mom.body.role, 'parent');
  assert.deepEqual(mom.body.account, { id: mom.body.account.id, phone: '13800138000', name: '妈妈' });
  const me = (await call('GET', '/v1/me', { token: mom.body.deviceToken })).body;
  assert.equal(me.account.phone, '13800138000');
  // A new family, apart from the bootstrap family that setup() made: none of its children are visible.
  assert.notEqual(me.family.id, (await call('GET', '/v1/me', { token: (await call('POST', '/v1/devices/bootstrap', {
    body: { token: bootstrapToken, deviceId: randomUUID() } })).body.deviceToken })).body.family.id);
  assert.deepEqual(me.children, []);
  assert.equal((await call('GET', `/v1/rewards?childId=${childId}`, { token: mom.body.deviceToken })).status, 404);
  assert.equal(me.rules.finishTime, '19:30');

  assert.equal((await register(call)).status, 409);
  assert.equal((await register(call, { phone: '12345' })).body.error, 'invalid_phone');
  assert.equal((await register(call, { phone: '13900139000', password: 'short' })).body.error, 'weak_password');
  assert.equal((await register(call, { phone: '13900139000', name: ' ' })).status, 400);

  const again = await login(call);
  assert.equal(again.status, 200);
  assert.equal(again.body.familyId, mom.body.familyId);
  assert.equal((await call('GET', '/v1/me', { token: again.body.deviceToken })).body.family.id, me.family.id);
  assert.equal((await login(call, { password: 'wrong-password' })).body.error, 'invalid_login');
  assert.equal((await login(call, { phone: '13900139000' })).body.error, 'invalid_login');
  for (let i = 0; i < 4; i++) await login(call, { password: 'wrong-password' });
  // Five wrong passwords in 15 minutes lock the number, even for the right password, until they age out.
  assert.equal((await login(call)).body.error, 'too_many_attempts');
});

test('accounts: invite codes add another parent to the family; parents can be listed and removed', async t => {
  const { call, clock } = await setup(t);
  const mom = (await register(call)).body;
  const childId = randomUUID();
  assert.equal((await call('PUT', `/v1/children/${childId}`, { token: mom.deviceToken, body: { name: '林林', grade: 2 } })).status, 200);
  const invite = (await call('POST', '/v1/family/invites', { token: mom.deviceToken, body: {} })).body;
  assert.match(invite.code, /^\d{8}$/);
  assert.equal((await register(call, { phone: '13900139000', name: '爸爸', inviteCode: '00000000' })).body.error, 'invalid_invite');
  const dad = await register(call, { phone: '13900139000', name: '爸爸', inviteCode: `${invite.code.slice(0, 4)} ${invite.code.slice(4)}` });
  assert.equal(dad.status, 200);
  assert.equal(dad.body.familyId, mom.familyId);
  const dadMe = (await call('GET', '/v1/me', { token: dad.body.deviceToken })).body;
  assert.deepEqual(dadMe.children.map(c => c.name), ['林林']);
  // Dad adds a second child; mom sees it too.
  assert.equal((await call('PUT', `/v1/children/${randomUUID()}`, { token: dad.body.deviceToken, body: { name: '多多', grade: 1 } })).status, 200);
  assert.deepEqual((await call('GET', '/v1/me', { token: mom.deviceToken })).body.children.map(c => c.name), ['林林', '多多']);
  // Single use; and a fresh code expires after 24 hours.
  assert.equal((await register(call, { phone: '13700137000', inviteCode: invite.code })).body.error, 'invalid_invite');
  const late = (await call('POST', '/v1/family/invites', { token: mom.deviceToken, body: {} })).body;
  clock.ms += 25 * 3_600_000;
  assert.equal((await register(call, { phone: '13700137000', inviteCode: late.code })).body.error, 'invalid_invite');

  const parents = (await call('GET', '/v1/family/parents', { token: mom.deviceToken })).body;
  assert.deepEqual(parents.parents.map(p => [p.name, p.phone, p.self, p.devices]), [['妈妈', '138****8000', true, 1], ['爸爸', '139****9000', false, 1]]);
  assert.equal(parents.unboundDevices, 0);
  const devices = (await call('GET', '/v1/devices', { token: mom.deviceToken })).body.devices;
  assert.deepEqual(devices.map(d => d.accountName), ['妈妈', '爸爸']);

  assert.equal((await call('DELETE', `/v1/family/parents/${mom.account.id}`, { token: mom.deviceToken })).body.error, 'cannot_remove_self');
  assert.equal((await call('DELETE', `/v1/family/parents/${dad.body.account.id}`, { token: mom.deviceToken })).status, 200);
  assert.equal((await call('GET', '/v1/me', { token: dad.body.deviceToken })).status, 401);
  assert.equal((await login(call, { phone: '13900139000' })).body.error, 'invalid_login');
  // The number is free again; without a code it registers into a family of its own.
  const dadAgain = (await register(call, { phone: '13900139000', name: '爸爸' })).body;
  assert.notEqual(dadAgain.familyId, mom.familyId);
  assert.equal((await call('DELETE', `/v1/family/parents/${dadAgain.account.id}`, { token: mom.deviceToken })).status, 404);
  assert.equal((await call('POST', '/v1/family/invites', { token: (await call('POST', '/v1/devices/pair', { body: {
    code: (await call('POST', '/v1/devices/pairing-codes', { token: mom.deviceToken, body: {} })).body.code, deviceId: randomUUID() } })).body.deviceToken, body: {} })).status, 403);
});

test('accounts: a bootstrap phone binds an account; password changes sign other phones out; sign out revokes this phone', async t => {
  const { call, parent } = await setup(t);
  assert.equal((await call('GET', '/v1/me', { token: parent })).body.account, null);
  assert.equal((await call('GET', '/v1/family/parents', { token: parent })).body.unboundDevices, 1);
  const bound = await call('POST', '/v1/accounts/bind', { token: parent, body: { phone: '13800138000', password: 'bear-pass-123', name: '妈妈' } });
  assert.equal(bound.status, 200);
  assert.equal((await call('POST', '/v1/accounts/bind', { token: parent, body: { phone: '13900139000', password: 'bear-pass-123', name: '妈妈' } })).body.error, 'already_bound');
  const familyId = (await call('GET', '/v1/me', { token: parent })).body.family.id;
  const second = (await login(call)).body;
  assert.equal(second.familyId, familyId);
  assert.equal((await call('PUT', '/v1/account', { token: second.deviceToken, body: { name: '林林妈妈' } })).body.account.name, '林林妈妈');

  assert.equal((await call('POST', '/v1/account/password', { token: parent, body: { oldPassword: 'nope-nope', newPassword: 'new-pass-456' } })).body.error, 'wrong_password');
  assert.equal((await call('POST', '/v1/account/password', { token: parent, body: { oldPassword: 'bear-pass-123', newPassword: 'new-pass-456' } })).status, 200);
  assert.equal((await call('GET', '/v1/me', { token: second.deviceToken })).status, 401);
  assert.equal((await call('GET', '/v1/me', { token: parent })).status, 200);
  assert.equal((await login(call)).body.error, 'invalid_login');
  assert.equal((await login(call, { password: 'new-pass-456' })).status, 200);

  assert.equal((await call('DELETE', '/v1/devices/self', { token: parent })).status, 200);
  assert.equal((await call('GET', '/v1/me', { token: parent })).status, 401);
});

test('homework: batch create is idempotent, validated, and listed by date with the child device', async t => {
  const { call, parent, child, childId } = await setup(t);
  const item = { id: randomUUID(), childId, subject: 'ENGLISH', date: '2026-11-09', dueDate: '2026-11-10',
    content: 'Unit 3 单词抄写两遍', rawText: '英语U3单词抄两遍哦[抱拳]', mode: 'OFFLINE', parentTodo: '' };
  const first = await call('POST', '/v1/homework', { token: parent, body: { items: [item] } });
  assert.equal(first.status, 200);
  assert.equal(first.body.items[0].source, 'PASTE');
  assert.equal(first.body.items[0].status, 'NOT_STARTED');
  assert.equal((await call('POST', '/v1/homework', { token: parent, body: { items: [item] } })).body.items[0].id, item.id);
  for (const bad of [{ subject: 'ART' }, { mode: 'ONLINE' }, { dueDate: '2026-11-08' }, { content: ' ' }, { childId: randomUUID() }, { attachmentIds: [randomUUID()] }]) {
    const response = await call('POST', '/v1/homework', { token: parent, body: { items: [{ ...item, id: randomUUID(), ...bad }] } });
    assert.ok(response.status >= 400, JSON.stringify(bad));
  }
  const listed = (await call('GET', `/v1/homework?childId=${childId}&from=2026-11-03&to=2026-11-09`, { token: child })).body.items;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].content, 'Unit 3 单词抄写两遍');
  const patched = await call('PATCH', `/v1/homework/${item.id}`, { token: parent, body: { content: 'Unit 3 单词抄写三遍', status: 'REVIEWED' } });
  assert.equal(patched.body.content, 'Unit 3 单词抄写三遍');
  assert.equal(patched.body.status, 'NOT_STARTED');
  assert.equal(patched.body.version, 2);
});

test('offline homework: photo submission, on-time reward, review, correction and grade top-up', async t => {
  const { call, parent, addHomework, submit, balance } = await setup(t);
  const hw = await addHomework();
  assert.equal((await submit(hw, { fileIds: [] })).body.error, 'photo_required');
  const submitted = await submit(hw);
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.status, 'SUBMITTED');
  assert.equal(submitted.body.submissions[0].onTime, true);
  assert.equal((await submit(hw)).status, 409);
  assert.equal((await balance()).balance, 5);

  const first = submitted.body.submissions[0];
  const reviewed = await call('POST', `/v1/submissions/${first.id}/review`, { token: parent, body: { grade: 'GOOD', comment: '第 7 题进位再看看', requireCorrection: true } });
  assert.equal(reviewed.body.status, 'NEEDS_CORRECTION');
  assert.equal(reviewed.body.submissions[0].review.grade, 'GOOD');
  assert.equal((await balance()).balance, 8);
  assert.equal((await call('POST', `/v1/submissions/${first.id}/review`, { token: parent, body: { grade: 'GOOD' } })).status, 409);

  const corrected = await submit(hw);
  assert.equal(corrected.body.submissions.length, 2);
  const second = corrected.body.submissions[1];
  await call('POST', `/v1/submissions/${second.id}/review`, { token: parent, body: { grade: 'EXCELLENT' } });
  const summary = await balance();
  assert.equal(summary.balance, 10, 'on time 5 + good 3 + top-up to excellent 2; the correction earns no second on-time reward');
  assert.deepEqual(summary.entries.map(e => e.reason).sort(), ['GRADE', 'GRADE', 'ON_TIME']);
});

test('late submissions earn no on-time reward; offline queues are judged by device time', async t => {
  const { clock, addHomework, submit, balance } = await setup(t);
  const hw = await addHomework();
  clock.ms = beijing('2026-11-09', '20:10');
  const late = await submit(hw);
  assert.equal(late.body.submissions[0].onTime, false);
  assert.equal((await balance()).balance, 0);
  const queued = await addHomework();
  const response = await submit(queued, { submittedAt: new Date(beijing('2026-11-09', '19:00')).toISOString() });
  assert.equal(response.body.submissions[0].onTime, true);
});

test('online homework: recordings need audio, timers need the full duration and complete themselves', async t => {
  const { call, upload, addHomework, submit } = await setup(t);
  const recording = await addHomework({ subject: 'CHINESE', content: '背诵《咏柳》', mode: 'ONLINE', onlineKind: 'RECORDING' });
  assert.equal((await submit(recording)).status, 400, 'a photo is not a recording');
  const ok = await submit(recording, { fileIds: [await upload(m4a, 'audio/mp4')] });
  assert.equal(ok.body.status, 'SUBMITTED');
  const timer = await addHomework({ subject: 'ENGLISH', content: '英语朗读', mode: 'ONLINE', onlineKind: 'TIMER', durationMinutes: 5 });
  assert.equal((await submit(timer, { fileIds: [], durationSeconds: 200 })).status, 409);
  const done = await submit(timer, { fileIds: [], durationSeconds: 300 });
  assert.equal(done.body.status, 'REVIEWED');
  assert.equal(done.body.submissions[0].durationSeconds, 300);
});

test('online homework: videos need exactly one video file', async t => {
  const { upload, addHomework, submit } = await setup(t);
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]);
  const video = await addHomework({ subject: 'OTHER', content: '体育：跳绳 1 分钟，拍视频', mode: 'ONLINE', onlineKind: 'VIDEO' });
  assert.equal(video.onlineKind, 'VIDEO');
  assert.equal((await submit(video, { fileIds: [] })).body.error, 'video_required');
  assert.equal((await submit(video)).status, 400, 'a photo is not a video');
  assert.equal((await submit(video, { fileIds: [await upload(m4a, 'audio/mp4')] })).status, 400, 'a recording is not a video');
  const ok = await submit(video, { fileIds: [await upload(mp4, 'video/mp4')] });
  assert.equal(ok.body.status, 'SUBMITTED', 'a parent watches and grades it');
  const recording = await addHomework({ subject: 'CHINESE', content: '背诵《咏柳》', mode: 'ONLINE', onlineKind: 'RECORDING' });
  assert.equal((await submit(recording, { fileIds: [await upload(mp4, 'video/mp4')] })).status, 400, 'a video is not a recording');
});

test('routines: at most five active, generated for today only, check-in and seven-day streak rewards', async t => {
  const { call, clock, parent, child, childId, submit, balance } = await setup(t);
  const routine = id => ({ childId, title: `朗读 5 分钟 ${id.slice(0, 4)}`, subject: 'ENGLISH', mode: 'ONLINE', onlineKind: 'TIMER', durationMinutes: 5, weekdays: [0, 1, 2, 3, 4, 5, 6] });
  const ids = Array.from({ length: 6 }, () => randomUUID());
  for (const id of ids.slice(0, 5)) assert.equal((await call('PUT', `/v1/routines/${id}`, { token: parent, body: routine(id) })).status, 200);
  assert.equal((await call('PUT', `/v1/routines/${ids[5]}`, { token: parent, body: routine(ids[5]) })).body.error, 'routine_limit');
  assert.equal((await call('PUT', `/v1/routines/${ids[5]}`, { token: parent, body: { ...routine(ids[5]), active: false } })).status, 200);
  for (const id of ids.slice(1, 5)) await call('DELETE', `/v1/routines/${id}`, { token: parent });

  let streakReward = null;
  for (let i = 0; i < 7; i++) {
    const date = new Date(Date.parse('2026-11-09T12:00:00Z') + i * 86_400_000).toISOString().slice(0, 10);
    clock.ms = beijing(date, '18:00');
    const items = (await call('GET', `/v1/homework?childId=${childId}&from=${date}&to=${date}`, { token: child })).body.items;
    assert.equal(items.length, 1, `one generated item on ${date}`);
    assert.equal(items[0].source, 'ROUTINE');
    assert.equal((await call('GET', `/v1/homework?childId=${childId}&from=${date}&to=${date}`, { token: child })).body.items.length, 1, 'generated once');
    await submit(items[0], { fileIds: [], durationSeconds: 300 });
    streakReward = (await balance()).entries.find(e => e.reason === 'STREAK7');
  }
  const summary = await balance();
  assert.equal(summary.entries.filter(e => e.reason === 'CHECKIN').length, 7);
  assert.ok(streakReward, 'seventh consecutive day earns the streak reward');
  assert.equal(summary.balance, 7 * 3 + 10);
  const future = (await call('GET', `/v1/homework?childId=${childId}&from=2026-11-16&to=2026-11-20`, { token: child })).body.items;
  assert.equal(future.length, 0, 'future days are not generated in advance');
});

test('reward sessions follow the window, pending homework, daily cap and balance rules', async t => {
  const { call, clock, parent, childId, addHomework, submit, balance } = await setup(t);
  const hw = await addHomework();
  const graded = await submit(hw);
  await call('POST', `/v1/submissions/${graded.body.submissions[0].id}/review`, { token: parent, body: { grade: 'EXCELLENT' } });
  await call('PUT', '/v1/reward-rules', { token: parent, body: { finishTime: '19:30', onTime: 5, gradeExcellent: 5, gradeGood: 3,
    gradeFair: 1, checkin: 3, streak7: 10, dailyCap: 8, windowStart: '19:00', windowEnd: '20:30', requireAllSubmitted: true } });
  const spend = minutes => call('POST', '/v1/rewards/sessions', { token: parent, body: { id: randomUUID(), childId, minutes } });
  assert.equal((await spend(5)).body.error, 'outside_window');
  clock.ms = beijing('2026-11-09', '19:10');
  const pending = await addHomework({ content: '语文生字' });
  assert.equal((await spend(5)).body.error, 'homework_pending');
  await call('DELETE', `/v1/homework/${pending.id}`, { token: parent });
  const id = randomUUID();
  const started = await call('POST', '/v1/rewards/sessions', { token: parent, body: { id, childId, minutes: 5 } });
  assert.equal(started.status, 200);
  assert.equal(started.body.endsAt, new Date(clock.ms + 5 * 60_000).toISOString());
  assert.equal((await call('POST', '/v1/rewards/sessions', { token: parent, body: { id, childId, minutes: 5 } })).body.minutes, 5, 'retry is idempotent');
  assert.equal((await spend(4)).body.error, 'daily_cap');
  assert.equal((await spend(3)).status, 200);
  const summary = await balance();
  assert.equal(summary.balance, 2);
  assert.equal(summary.usedToday, 8);
});

test('parents add or take away reward time by hand; it does not count toward the daily cap', async t => {
  const { call, clock, parent, child, childId, balance } = await setup(t);
  const adjust = (minutes, fields = {}) => call('POST', '/v1/rewards/adjustments', { token: parent, body: { id: randomUUID(), childId, minutes, ...fields } });
  assert.equal((await call('POST', '/v1/rewards/adjustments', { token: child, body: { id: randomUUID(), childId, minutes: -5 } })).status, 403, 'children cannot');
  assert.equal((await adjust(0)).status, 400);
  assert.equal((await adjust(-241)).status, 400);
  assert.equal((await adjust(-5, { note: 'x'.repeat(51) })).status, 400);
  assert.equal((await adjust(5, { countsAsUsed: true })).status, 400, 'only taking time away can count as used');
  assert.equal((await adjust(-5, { countsAsUsed: 'yes' })).status, 400);
  assert.equal((await adjust(5, { childId: randomUUID() })).status, 404);
  const id = randomUUID();
  const added = await call('POST', '/v1/rewards/adjustments', { token: parent, body: { id, childId, minutes: 20, note: '帮忙做家务' } });
  assert.equal(added.status, 200);
  assert.equal(added.body.balance, 20);
  assert.equal((await call('POST', '/v1/rewards/adjustments', { token: parent, body: { id, childId, minutes: 20 } })).body.balance, 20, 'retry is idempotent');
  const taken = await adjust(-15, { note: '  看动画超时  ' });
  assert.equal(taken.body.balance, 5);
  assert.equal(taken.body.usedToday, 0, 'taken-away time is not time used');
  const entry = (await balance()).entries[0];
  assert.deepEqual([entry.reason, entry.minutes, entry.note], ['ADJUST', -15, '看动画超时']);
  // Taking away more than the balance leaves it negative, and then the child cannot start a session.
  assert.equal((await adjust(-10)).body.balance, -5);
  clock.ms = beijing('2026-11-09', '19:10');
  assert.equal((await call('POST', '/v1/rewards/sessions', { token: child, body: { id: randomUUID(), childId, minutes: 1 } })).body.error, 'insufficient_balance');
  assert.equal((await adjust(10)).body.balance, 5);
  assert.equal((await call('POST', '/v1/rewards/sessions', { token: child, body: { id: randomUUID(), childId, minutes: 5 } })).status, 200);
  assert.equal((await balance()).usedToday, 5);
});

test('a parent can record taken-away time as time the child used, which counts toward the daily cap', async t => {
  const { call, clock, parent, child, childId, balance } = await setup(t);
  await call('PUT', '/v1/reward-rules', { token: parent, body: { finishTime: '19:30', onTime: 5, gradeExcellent: 5, gradeGood: 3,
    gradeFair: 1, checkin: 3, streak7: 10, dailyCap: 30, windowStart: '19:00', windowEnd: '20:30', requireAllSubmitted: false } });
  const adjust = (minutes, fields = {}) => call('POST', '/v1/rewards/adjustments', { token: parent, body: { id: randomUUID(), childId, minutes, ...fields } });
  await adjust(60);
  const id = randomUUID();
  const used = await call('POST', '/v1/rewards/adjustments', { token: parent, body: { id, childId, minutes: -20, note: '看电视', countsAsUsed: true } });
  assert.deepEqual([used.body.balance, used.body.usedToday], [40, 20]);
  assert.equal((await call('POST', '/v1/rewards/adjustments', { token: parent, body: { id, childId, minutes: -20, countsAsUsed: true } })).body.balance, 40, 'retry is idempotent');
  const penalty = await adjust(-5, { countsAsUsed: false });
  assert.deepEqual([penalty.body.balance, penalty.body.usedToday], [35, 20], 'a penalty is not time used');
  const entries = (await balance()).entries;
  assert.deepEqual(entries.slice(0, 2).map(e => [e.reason, e.minutes, e.note]), [['ADJUST', -5, ''], ['USED', -20, '看电视']]);
  clock.ms = beijing('2026-11-09', '19:10');
  const session = minutes => call('POST', '/v1/rewards/sessions', { token: child, body: { id: randomUUID(), childId, minutes } });
  assert.equal((await session(15)).body.error, 'daily_cap', '20 recorded + 15 is over the 30-minute cap');
  assert.equal((await session(10)).status, 200);
});

test('files: type checks, downloads, and deletion with their homework', async t => {
  const { call, child, parent, upload, addHomework, submit, dataDir } = await setup(t);
  const bad = await call('PUT', `/v1/files/${randomUUID()}`, { token: child, raw: Buffer.from('not a jpeg'), type: 'image/jpeg' });
  assert.equal(bad.status, 400);
  assert.equal((await call('PUT', `/v1/files/${randomUUID()}`, { token: child, raw: jpeg, type: 'text/html' })).status, 415);
  const attachment = await upload(jpeg, 'image/jpeg', parent);
  const downloaded = await call('GET', `/v1/files/${attachment}`, { token: child });
  assert.deepEqual(downloaded.body, jpeg);
  const hw = await addHomework({ attachmentIds: [attachment] });
  const submitted = await submit(hw);
  const familyDir = (await call('GET', '/v1/me', { token: parent })).body.family.id;
  const photo = submitted.body.submissions[0].fileIds[0];
  assert.ok(existsSync(join(dataDir, 'files', familyDir, photo)));
  await call('DELETE', `/v1/homework/${hw.id}`, { token: parent });
  assert.equal((await call('GET', `/v1/files/${attachment}`, { token: child })).status, 404);
  assert.ok(!existsSync(join(dataDir, 'files', familyDir, photo)));
});

test('files: big uploads stream to disk, and downloads serve byte ranges for video playback', async t => {
  const { call, child, upload, dataDir } = await setup(t);
  const familyDir = (await call('GET', '/v1/me', { token: child })).body.family.id;
  const video = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(3_000_000, 7)]);
  const id = await upload(video, 'video/mp4');
  const whole = await call('GET', `/v1/files/${id}`, { token: child });
  assert.deepEqual(whole.body, video, 'what was streamed in comes back byte for byte');
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  const part = await call('GET', `/v1/files/${id}`, { token: child, headers: { Range: 'bytes=4-11' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 4-11/${video.length}`);
  assert.equal(part.body.toString('latin1'), 'ftypisom');
  const tail = await call('GET', `/v1/files/${id}`, { token: child, headers: { Range: 'bytes=-3' } });
  assert.deepEqual([tail.status, [...tail.body]], [206, [7, 7, 7]]);
  const open = await call('GET', `/v1/files/${id}`, { token: child, headers: { Range: `bytes=${video.length - 2}-` } });
  assert.equal(open.body.length, 2);
  assert.equal((await call('GET', `/v1/files/${id}`, { token: child, headers: { Range: `bytes=${video.length}-` } })).status, 416);
  const bad = await call('PUT', `/v1/files/${randomUUID()}`, { token: child, raw: Buffer.alloc(2_000_000), type: 'video/mp4' });
  assert.equal(bad.status, 400, 'not an MP4');
  assert.deepEqual(readdirSync(join(dataDir, 'files', familyDir)).filter(name => name.endsWith('.part')), [], 'a rejected upload leaves nothing behind');
});

test('files: a photo can carry a small thumbnail for lists, removed with the photo', async t => {
  const { call, child, parent, upload, addHomework, submit, dataDir } = await setup(t);
  const small = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
  const hw = await addHomework();
  const submitted = await submit(hw);
  const photo = submitted.body.submissions[0].fileIds[0];
  assert.equal((await call('GET', `/v1/files/${photo}/thumb`, { token: parent })).body.error, 'thumb_not_found', 'an older app uploads none');
  assert.equal((await call('PUT', `/v1/files/${photo}/thumb`, { token: child, raw: small, type: 'image/jpeg' })).status, 200);
  const thumb = await call('GET', `/v1/files/${photo}/thumb`, { token: parent });
  assert.deepEqual(thumb.body, small);
  assert.equal(thumb.headers.get('content-type'), 'image/jpeg');
  assert.equal((await call('PUT', `/v1/files/${photo}/thumb`, { token: child, raw: Buffer.from('nope'), type: 'image/jpeg' })).status, 400);
  assert.equal((await call('PUT', `/v1/files/${photo}/thumb`, { token: child, raw: small, type: 'image/png' })).status, 415);
  assert.equal((await call('PUT', `/v1/files/${randomUUID()}/thumb`, { token: child, raw: small, type: 'image/jpeg' })).status, 404, 'only for a photo that exists');
  const audio = await upload(m4a, 'audio/mp4');
  assert.equal((await call('PUT', `/v1/files/${audio}/thumb`, { token: child, raw: small, type: 'image/jpeg' })).status, 400, 'only photos have thumbnails');
  assert.equal((await call('PUT', `/v1/files/${photo}/thumb`, { token: child, raw: Buffer.concat([small, Buffer.alloc(300_000)]), type: 'image/jpeg' })).status, 413);
  const familyDir = (await call('GET', '/v1/me', { token: parent })).body.family.id;
  assert.ok(existsSync(join(dataDir, 'files', familyDir, `${photo}.thumb`)));
  await call('DELETE', `/v1/homework/${hw.id}`, { token: parent });
  assert.ok(!existsSync(join(dataDir, 'files', familyDir, `${photo}.thumb`)), 'deleted with its homework');
  assert.equal((await call('GET', `/v1/files/${photo}/thumb`, { token: parent })).status, 404);
});

test('change feed lists what to re-fetch, in order', async t => {
  const { call, child, addHomework, submit } = await setup(t);
  const start = (await call('GET', '/v1/me', { token: child })).body.cursor;
  assert.equal(start, (await call('GET', '/v1/changes?since=0', { token: child })).body.next, 'me.cursor is the latest change');
  const hw = await addHomework();
  await submit(hw);
  const feed = (await call('GET', `/v1/changes?since=${start}`, { token: child })).body;
  assert.deepEqual(feed.changes.map(c => `${c.entity}:${c.op}`), ['homework:UPSERT', 'homework:UPSERT', 'reward:UPSERT']);
  assert.ok(feed.changes.every(c => c.seq > start));
  assert.deepEqual((await call('GET', `/v1/changes?since=${feed.next}`, { token: child })).body.changes, []);
});

test('change feed can wait for the next change', async t => {
  const { call, child, parent, addHomework } = await setup(t);
  const start = (await call('GET', '/v1/me', { token: child })).body.cursor;
  // Something already new: answers at once.
  await addHomework();
  let begun = Date.now();
  const ready = (await call('GET', `/v1/changes?since=${start}&wait=20`, { token: child })).body;
  assert.equal(ready.changes.length, 1);
  assert.ok(Date.now() - begun < 1000);
  // Nothing new: holds the request until another device writes.
  begun = Date.now();
  const waiting = call('GET', `/v1/changes?since=${ready.next}&wait=20`, { token: parent });
  await new Promise(resolve => setTimeout(resolve, 200));
  await addHomework();
  const woken = (await waiting).body;
  assert.deepEqual(woken.changes.map(c => c.entity), ['homework']);
  assert.ok(Date.now() - begun < 2000, 'answered as soon as the change was recorded');
  // Nothing at all: answers empty when the wait runs out.
  begun = Date.now();
  const empty = (await call('GET', `/v1/changes?since=${woken.next}&wait=1`, { token: child })).body;
  assert.deepEqual(empty, { changes: [], next: woken.next, hasMore: false });
  assert.ok(Date.now() - begun >= 900);
  assert.equal((await call('GET', '/v1/changes?since=0&wait=-1', { token: child })).status, 400);
});

test('reward lock heartbeat: the parent sees when the tablet lock is off, paused or silent', async t => {
  const { call, clock, parent, child } = await setup(t);
  const locks = async () => (await call('GET', '/v1/me', { token: parent })).body.locks;
  const cursor = async () => (await call('GET', '/v1/me', { token: parent })).body.cursor;
  const report = (body, token = child) => call('PUT', '/v1/devices/self/lock', { token, body });
  const ok = { enabled: true, lockedApps: 3, stalled: false, adminActive: true };

  assert.deepEqual(await locks(), [], 'nothing until a tablet reports');
  assert.equal((await report({ ...ok, lockedApps: 0 })).status, 200);
  assert.deepEqual(await locks(), [], 'a tablet with no apps picked is not set up');

  let start = await cursor();
  await report(ok);
  let [lock] = await locks();
  assert.equal(lock.name, '林林的 iPad');
  assert.equal(lock.problem, null);
  assert.equal(lock.lockedApps, 3);
  assert.deepEqual((await call('GET', `/v1/changes?since=${start}`, { token: parent })).body.changes.map(c => c.entity), ['device']);

  // A routine heartbeat with nothing new stays out of the change feed.
  start = await cursor();
  clock.ms += 30 * 60_000;
  await report(ok);
  assert.deepEqual((await call('GET', `/v1/changes?since=${start}`, { token: parent })).body.changes, []);
  assert.equal((await locks())[0].reportedAt, new Date(clock.ms).toISOString());

  await report({ ...ok, enabled: false });
  assert.equal((await locks())[0].problem, 'off');
  assert.equal((await call('GET', `/v1/changes?since=${start}`, { token: parent })).body.changes.length, 1);
  await report({ ...ok, stalled: true });
  assert.equal((await locks())[0].problem, 'paused');
  await report(ok);
  clock.ms += 25 * 3_600_000;
  assert.equal((await locks())[0].problem, 'silent', 'no report for a day');

  assert.deepEqual((await call('GET', '/v1/me', { token: child })).body.locks, [], 'children do not get the lock list');
  assert.equal((await call('GET', '/v1/devices', { token: parent })).body.devices.find(d => d.role === 'child').lock.problem, 'silent');
  assert.equal((await report(ok, parent)).status, 403, 'only child devices report');
  assert.equal((await report({ ...ok, lockedApps: -1 })).status, 400);
});

test('deleting a child removes their homework, routines and rewards', async t => {
  const { call, parent, childId, addHomework, submit, balance } = await setup(t);
  await submit(await addHomework());
  assert.equal((await balance()).balance, 5);
  assert.equal((await call('DELETE', `/v1/children/${childId}`, { token: parent })).status, 200);
  assert.equal((await call('GET', `/v1/rewards?childId=${childId}`, { token: parent })).status, 404);
  assert.deepEqual((await call('GET', '/v1/homework?from=2026-11-01&to=2026-11-30', { token: parent })).body.items, []);
});

test('AI parse: sends the pasted text, returns cleaned items, never stores them', async t => {
  let sent;
  const reply = { items: [
    { subject: 'MATH', content: '口算本第 12 页，第 1–20 题，竖式写在本子上。', due_text: '明早交', due_date: '2026-11-10', mode: 'OFFLINE', parent_todo: '' },
    { subject: 'CHINESE', content: '背诵《咏柳》。', due_text: '', due_date: '', mode: 'ONLINE', parent_todo: '检查背诵后签字' }
  ], message: '拆成了 2 项' };
  const fetchImpl = async (url, options) => { sent = JSON.parse(options.body); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] })); };
  const { call, parent, child } = await setup(t, { model: { apiUrl: 'https://model.example/v1/chat/completions', apiKey: 'k', model: 'm', jsonMode: true }, fetchImpl });
  const text = '各位家长好！1、数学口算本第12页1-20题，明早交哈～ 2、语文背诵《咏柳》，家长签字[强]';
  assert.equal((await call('POST', '/v1/homework/parse', { token: child, body: { text } })).status, 403);
  const parsed = await call('POST', '/v1/homework/parse', { token: parent, body: { text, date: '2026-11-09' } });
  assert.equal(parsed.status, 200);
  assert.equal(parsed.body.items.length, 2);
  assert.equal(parsed.body.items[0].dueDate, '2026-11-10');
  assert.equal(parsed.body.items[1].parentTodo, '检查背诵后签字');
  assert.equal(JSON.parse(sent.messages[1].content).text, text);
  assert.equal(JSON.parse(sent.messages[1].content).weekday, '星期一');
  assert.deepEqual((await call('GET', '/v1/homework?from=2026-11-01&to=2026-11-30', { token: parent })).body.items, []);
});

test('AI parse: model missing is explicit and malformed replies are rejected', async t => {
  const { call, parent } = await setup(t);
  assert.equal((await call('POST', '/v1/homework/parse', { token: parent, body: { text: '作业' } })).body.error, 'model_not_configured');
  const input = { date: '2026-11-09' };
  assert.throws(() => validateParseReply(JSON.stringify({ items: [{ subject: 'ART', content: 'x', mode: 'OFFLINE' }] }), input));
  assert.throws(() => validateParseReply(JSON.stringify({ items: [{ subject: 'MATH', content: '', mode: 'OFFLINE' }] }), input));
  const kept = validateParseReply('```json\n' + JSON.stringify({ items: [{ subject: 'OTHER', content: '科学：观察月亮', mode: 'OFFLINE', due_date: '2026-11-01' }] }) + '\n```', input);
  assert.equal(kept.items[0].dueDate, null, 'a due date before the assigned date is dropped');
  assert.equal(kept.items[0].parentTodo, '');
  assert.equal(kept.items[0].onlineKind, null);
  const kinds = validateParseReply(JSON.stringify({ items: [
    { subject: 'OTHER', content: '体育：跳绳 1 分钟', mode: 'ONLINE', online_kind: 'VIDEO' },
    { subject: 'CHINESE', content: '背诵《咏柳》', mode: 'ONLINE', online_kind: 'SINGING' },
    { subject: 'MATH', content: '口算本第 12 页', mode: 'OFFLINE', online_kind: 'VIDEO' }] }), input);
  assert.deepEqual(kinds.items.map(i => i.onlineKind), ['VIDEO', null, null], 'an unknown kind, or any kind on offline homework, is dropped');
});
