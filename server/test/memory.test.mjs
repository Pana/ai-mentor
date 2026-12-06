import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createGateway } from '../src/gateway.mjs';
import { createApi } from '../src/api.mjs';
import { Board, describeLearner, normalizeSegment, segmentLine } from '../src/board.mjs';
import { ageOn, mergeProfile, parseMemory, sensitive, transcriptText } from '../src/memory.mjs';
import { checkedSegments } from '../src/teacher.mjs';

const bootstrapToken = 'parent-bootstrap-token-not-a-secret';
const model = { apiUrl: 'https://model.example/v1/chat/completions', apiKey: 'test-key', model: 'test-model', thinking: 'disabled' };
const sse = lines => new Response(lines.map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('') + 'data: [DONE]\n\n');
const reply = value => Response.json({ choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }] });

test('a memory reply is one JSON object, every field checked and bounded', () => {
  const parsed = parseMemory(`好的，下面是记忆：\n\`\`\`json\n${JSON.stringify({
    profile: { nickname: '  小宇  ', age: 8, interests: ['恐龙', '恐龙', '画画', '住在幸福小区3号楼'], teachingTips: ['画图讲懂得快'] },
    points: [
      { subject: 'MATH', point: '两位数进位加法', status: 'shaky', note: '十位忘了加进上来的1，提示后能改对' },
      { subject: 'MATH', point: '两位数进位加法', status: 'mastered', note: '重复的一条' },
      { subject: 'SCIENCE', point: '认识钟表', status: 'learning', note: '' },
      { subject: 'MATH', point: '乘法口诀', status: 'great' },
      { point: '', status: 'shaky' }],
    session: { summary: '讲38+27，个位进位做对了，十位还没讲完', next: '接着讲十位' } })}\n\`\`\``);
  assert.deepEqual(parsed.profile, { nickname: '小宇', age: 8, interests: ['恐龙', '画画'], teachingTips: ['画图讲懂得快'] },
    'lists not in the reply stay undefined (kept as they were); addresses are dropped');
  assert.deepEqual(parsed.points, [
    { subject: 'MATH', point: '两位数进位加法', status: 'shaky', note: '十位忘了加进上来的1，提示后能改对' },
    { subject: 'OTHER', point: '认识钟表', status: 'learning', note: '' }]);
  assert.deepEqual(parsed.session, { summary: '讲38+27，个位进位做对了，十位还没讲完', next: '接着讲十位' });

  assert.equal(parseMemory('这次没有要记的'), null);
  assert.equal(parseMemory('[1,2]'), null);
  assert.deepEqual(parseMemory('{"profile":{"age":40},"points":"no","session":null}'),
    { profile: { nickname: '', age: null }, points: [], session: null });
  assert.equal(parseMemory('{"session":{"summary":"他家电话是13812345678"}}').session, null);
  assert.ok(sensitive('人民路5号') && sensitive('阳光小学二班') && !sensitive('喜欢学校的科学课') && !sensitive('乘法口诀7×8'));
  for (const text of ['妈妈电话138 1234 5678', '138-1234-5678', '１３８１２３４５６７８', '座机010-1234 5678', '在阳光学校上二年级', '实验学校'])
    assert.ok(sensitive(text), text);
  for (const text of ['在学校吃了午饭', '我们学校有足球队', '不想去学校', '12-05 讲38+27', '2026-12-05 背了静夜思', '0.5+0.25=0.75'])
    assert.ok(!sensitive(text), text);
  assert.equal(transcriptText([{ child: '八加七\n等于几', teacher: '十五。' }]), '孩子：八加七 等于几\n小熊：十五。');
});

test('the profile keeps what the parent set or removed; nickname and age are replaced, never erased', () => {
  const old = { nickname: '宇宇', age: { value: 7, asOf: '2025-12-01' }, interests: ['恐龙'], notes: ['怕黑'] };
  assert.equal(ageOn(old.age, '2026-12-05'), 8, 'a year later the child is a year older');
  const merged = mergeProfile(old, { nickname: '', age: 8, interests: ['恐龙', '奥特曼', '画画'] },
    { locked: [], forgotten: ['奥特曼'], today: '2026-12-05' });
  assert.deepEqual(merged, { nickname: '宇宇', age: { value: 7, asOf: '2025-12-01' }, interests: ['恐龙', '画画'], notes: ['怕黑'] },
    'same age as computed: asOf stays; a removed item is not written back; a list missing from the reply stays');
  assert.deepEqual(mergeProfile(old, { nickname: '小宇', age: 9, interests: [] }, { locked: ['nickname', 'age'], today: '2026-12-05' }),
    { ...old, interests: [] });
  assert.deepEqual(mergeProfile(old, { nickname: '小宇', age: 9 }, { today: '2026-12-05' }).age, { value: 9, asOf: '2026-12-05' });
  assert.equal(mergeProfile(old, null, { today: '2026-12-05' }), old);
});

test('learner facts carry the memory; points the mistake book lists are not repeated; a goodbye segment ends', () => {
  const memory = {
    profile: { nickname: '小宇', age: { value: 8, asOf: '2026-11-01' }, interests: ['恐龙'], teachingTips: ['画图讲懂得快'] },
    points: [
      { subject: 'MATH', point: '两位数进位加法', status: 'shaky', note: '十位忘了加进上来的1', lastSeen: '2026-12-03' },
      { subject: 'MATH', point: '乘法口诀 7×8', status: 'stuck', note: '', lastSeen: '2026-12-03' },
      { subject: 'CHINESE', point: '《静夜思》背诵', status: 'mastered', note: '', lastSeen: '2026-12-01' },
      { subject: 'MATH', point: '认识人民币', status: 'mastered', note: '', lastSeen: '2026-10-01' }],
    sessions: [{ date: '2026-12-03', summary: '讲38+27，十位还没讲完', next: '接着讲十位' },
      { date: '2026-12-01', summary: '背了《静夜思》', next: '背《春晓》' }],
    legacyCard: '' };
  const text = describeLearner({ child: { name: '林林', grade: 2 }, today: '2026-12-05', homework: [], memory,
    practice: { practised: 3, weak: [{ point: '乘法口诀 7×8', attempts: 3, wrong: 2, lastWrong: '54' }] } });
  assert.match(text, /孩子档案：喜欢被叫“小宇”。8岁。喜欢：恐龙。有效的讲法：画图讲懂得快。/);
  assert.match(text, /对话里发现还没掌握的知识点：\n- 数学 两位数进位加法（不熟练）：十位忘了加进上来的1\n/);
  assert.equal(text.match(/乘法口诀 7×8/g).length, 1, 'listed once, by the mistake book');
  assert.match(text, /最近掌握的：《静夜思》背诵（12-01）/);
  assert.doesNotMatch(text, /认识人民币/, 'mastered long ago: not worth the words');
  assert.match(text, /最近几次对话（新的在前）：\n- 上次：12-03 讲38\+27，十位还没讲完（说好下次：接着讲十位）\n- 更早：12-01 背了《静夜思》$/,
    'only the latest “next” still stands');
  assert.doesNotMatch(describeLearner({ child: { name: '林林', grade: 2 }, today: '2026-12-05', homework: [] }), /档案|对话/);

  const segment = normalizeSegment({ speech: '再见！', board: [], await: true, end: true }, new Board());
  assert.deepEqual(segment, { speech: '再见！', board: [], await: false, end: true });
  assert.equal(segmentLine(segment), '{"speech":"再见！","board":[],"end":true}');
});

test('nothing is said after the goodbye', async () => {
  const post = async () => sse(['{"speech":"再见，子安！","board":[],"end":true}\n', '{"speech":"对了，还有一件事。","board":[]}\n']);
  const out = [];
  for await (const segment of checkedSegments([{ role: 'user', content: '再见' }], post, { model: 'm' }, undefined)) out.push(segment.speech);
  assert.deepEqual(out, ['再见，子安！']);
});

async function setup(t, fetchImpl) {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-memory-'));
  const api = createApi({ dataDir, bootstrapToken });
  const server = createGateway({ token: 'device-test-token-not-a-secret-12345', api, voice: { mock: false }, teacher: { model } }, { fetchImpl });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(() => new Promise(resolve => {
    for (const ws of sockets) ws.close();
    setTimeout(() => server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }), 20);
    server.closeAllConnections();
  }));
  const call = async (method, path, token, body) => {
    const response = await fetch(`http://${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const parent = (await call('POST', '/v1/devices/bootstrap', null, { token: bootstrapToken, deviceId: randomUUID(), name: 'iPhone' })).body.deviceToken;
  const childId = randomUUID();
  await call('PUT', `/v1/children/${childId}`, parent, { name: '林林', grade: 2 });
  const code = (await call('POST', '/v1/devices/pairing-codes', parent)).body.code;
  const childDevice = (await call('POST', '/v1/devices/pair', null, { code, deviceId: randomUUID(), name: 'iPad' })).body.deviceToken;
  /** One conversation: says each sentence, waits for the reply, then closes. */
  async function talk(sentences) {
    const ws = new WebSocket(`ws://${base}/v1/teacher`, ['littlebear.teacher.v1', `littlebear.token.${childDevice}`]);
    sockets.push(ws);
    const events = [];
    ws.onmessage = event => { if (typeof event.data === 'string') events.push(JSON.parse(event.data)); };
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const until = async predicate => { for (let i = 0; i < 400; i++) { const found = events.find(predicate); if (found) return found; await new Promise(r => setTimeout(r, 5)); } throw new Error(`timeout: ${JSON.stringify(events.map(e => e.type))}`); };
    ws.send(JSON.stringify({ type: 'session.start', childId }));
    await until(e => e.type === 'session.ready');
    let turn = 0;
    for (const text of sentences) {
      const seen = events.filter(e => e.type === 'response.done').length;
      ws.send(JSON.stringify({ type: 'input.text', text, turn: ++turn }));
      for (let i = 0; i < 400 && events.filter(e => e.type === 'response.done').length === seen; i++) await new Promise(r => setTimeout(r, 5));
    }
    ws.close();
    return events;
  }
  const memoryPath = `/v1/children/${childId}/teacher-memory`;
  const memory = () => call('GET', memoryPath, parent);
  const settled = async predicate => { for (let i = 0; i < 400; i++) { const m = (await memory()).body; if (predicate(m)) return m; await new Promise(r => setTimeout(r, 5)); } throw new Error('memory did not settle'); };
  return { api, call, parent, childDevice, childId, talk, memory, memoryPath, settled };
}

test('after a conversation the memory is updated, the next one starts with it, and the parent can correct and clear it', async t => {
  const requests = [];
  let update = {
    profile: { nickname: '小林', age: 8, interests: ['恐龙', '画画'], teachingTips: [], struggles: [], notes: [] },
    points: [{ subject: 'MATH', point: '两位数进位加法', status: 'shaky', note: '十位忘了加进上来的1，提示后能改对' }],
    session: { summary: '讲38+27，个位做对了，十位还没讲完', next: '接着讲十位' } };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.stream) return sse(['{"speech":"个位八加七等于几？","board":[],"await":true}\n']);
    return reply(update);
  };
  const { call, parent, childDevice, talk, memory, memoryPath, settled } = await setup(t, fetchImpl);
  assert.deepEqual((await memory()).body, { card: '', sessions: 0, updatedAt: null,
    profile: { nickname: '', age: null, interests: [], teachingTips: [], struggles: [], notes: [] }, locked: [], points: [], conversations: [] });

  await talk(['教我算三十八加二十七', '十四']);
  const first = await settled(m => m.sessions === 1);
  assert.deepEqual(first.profile, { nickname: '小林', age: 8, interests: ['恐龙', '画画'], teachingTips: [], struggles: [], notes: [] });
  assert.equal(first.points.length, 1);
  assert.deepEqual({ ...first.points[0], id: undefined, firstSeen: undefined, lastSeen: undefined },
    { id: undefined, subject: 'MATH', point: '两位数进位加法', status: 'shaky', note: '十位忘了加进上来的1，提示后能改对', seen: 1, firstSeen: undefined, lastSeen: undefined });
  assert.equal(first.conversations.length, 1);
  assert.equal(first.conversations[0].summary, '讲38+27，个位做对了，十位还没讲完');
  assert.equal(first.conversations[0].next, '接着讲十位');
  assert.equal(first.conversations[0].turns, 2);
  assert.match(first.card, /喜欢被叫“小林”/, 'old parent apps still see the memory as a card');
  const write = requests.find(r => !r.stream);
  assert.deepEqual([write.stream, write.thinking, write.max_tokens], [false, { type: 'disabled' }, 1200]);
  assert.match(write.messages[1].content, /【档案】\n\{"nickname":"","age":null,"interests":\[\]/);
  assert.match(write.messages[1].content, /【已有知识点】\n（无）\n【上次对话】\n（无）\n【这次对话】\n孩子：教我算三十八加二十七\n小熊：个位八加七等于几？\n孩子：十四/);
  assert.doesNotMatch(write.messages[1].content, /"board"/, 'words only, not the drawing ops');

  // The next conversation starts with the memory, and its update starts from it.
  requests.length = 0;
  update = { profile: { ...update.profile, nickname: '林林宝' },
    points: [{ subject: 'MATH', point: '两位数进位加法', status: 'mastered', note: '' }, { subject: 'CHINESE', point: '“的地得”的用法', status: 'learning', note: '' }],
    session: { summary: '46+38自己做对了，开始学的地得', next: '' } };
  await talk(['再来一道', '八十四']);
  const teacherFacts = requests.find(r => r.stream).messages[1].content;
  assert.match(teacherFacts, /孩子档案：喜欢被叫“小林”。8岁。喜欢：恐龙、画画。/);
  assert.match(teacherFacts, /- 数学 两位数进位加法（不熟练）：十位忘了加进上来的1，提示后能改对/);
  assert.match(teacherFacts, /最近几次对话（新的在前）：\n- 上次：\d\d-\d\d 讲38\+27，个位做对了，十位还没讲完（说好下次：接着讲十位）/);
  const second = await settled(m => m.sessions === 2);
  const rewrite = requests.find(r => !r.stream).messages[1].content;
  assert.match(rewrite, /【已有知识点】\n- 数学 两位数进位加法（不熟练）：十位忘了加进上来的1，提示后能改对/);
  assert.match(rewrite, /【上次对话】\n\d\d-\d\d 讲38\+27/);
  assert.equal(second.profile.nickname, '林林宝');
  const carry = second.points.find(p => p.point === '两位数进位加法');
  assert.deepEqual([carry.status, carry.note, carry.seen], ['mastered', '十位忘了加进上来的1，提示后能改对', 2], 'an empty note keeps the old one');
  assert.equal(second.points.length, 2);
  assert.deepEqual(second.conversations.map(c => c.summary), ['46+38自己做对了，开始学的地得', '讲38+27，个位做对了，十位还没讲完']);

  // The parent corrects the profile: their nickname stays, the interest they took out is not written back.
  const patched = await call('PATCH', `${memoryPath}/profile`, parent, { nickname: '林林', interests: ['恐龙'] });
  assert.equal(patched.status, 200);
  assert.deepEqual([patched.body.profile.nickname, patched.body.profile.interests, patched.body.locked], ['林林', ['恐龙'], ['nickname']]);
  assert.equal((await call('PATCH', `${memoryPath}/profile`, parent, { age: 30 })).status, 400);
  assert.equal((await call('PATCH', `${memoryPath}/profile`, parent, { interests: [...'一二三四五六七八九'] })).status, 400);
  const repeated = await call('PATCH', `${memoryPath}/profile`, parent, { interests: Array(9).fill('恐龙') });
  assert.deepEqual([repeated.status, repeated.body.profile.interests], [200, ['恐龙']], 'the limit counts the list as kept');
  update = { profile: { nickname: '宝宝', age: 8, interests: ['恐龙', '画画', '足球'] }, points: [], session: null };
  await talk(['我还喜欢足球', '嗯']);
  const third = await settled(m => m.sessions === 3);
  assert.deepEqual([third.profile.nickname, third.profile.interests], ['林林', ['恐龙', '足球']]);
  assert.equal(third.conversations.length, 2, 'nothing to summarize: no new conversation entry');

  // Single points and summaries can go; only a parent device reads or clears; clearing takes all of it.
  assert.equal((await call('DELETE', `${memoryPath}/points/${third.points[0].id}`, parent)).status, 200);
  assert.equal((await call('DELETE', `${memoryPath}/points/${third.points[0].id}`, parent)).status, 404);
  assert.equal((await call('DELETE', `${memoryPath}/conversations/${third.conversations[0].id}`, parent)).status, 200);
  assert.deepEqual([(await memory()).body.points.length, (await memory()).body.conversations.length], [1, 1]);
  assert.equal((await call('GET', memoryPath, childDevice)).status, 403);
  assert.equal((await call('PATCH', `${memoryPath}/profile`, childDevice, { nickname: 'x' })).status, 403);
  assert.equal((await call('DELETE', memoryPath, parent)).status, 200);
  assert.deepEqual((await memory()).body, { card: '', sessions: 0, updatedAt: null,
    profile: { nickname: '', age: null, interests: [], teachingTips: [], struggles: [], notes: [] }, locked: [], points: [], conversations: [] });
});

test('the old card is read until the next conversation folds it in, then it is gone', async t => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.stream) return sse(['{"speech":"好的。","board":[]}\n']);
    return reply({ profile: { nickname: '', age: null, interests: ['数轴'] },
      points: [{ subject: 'MATH', point: '两位数进位加法', status: 'shaky', note: '十位忘了加一' }], session: null });
  };
  const { api, childId, talk, memory, settled } = await setup(t, fetchImpl);
  const familyId = api.db.prepare('SELECT family_id FROM children WHERE id = ?').get(childId).family_id;
  api.db.prepare('INSERT INTO teacher_memory (child_id, family_id, card, sessions, updated_at) VALUES (?, ?, ?, 4, ?)')
    .run(childId, familyId, '- 11-18 进位加法：十位忘了加进上来的一\n- 11-18 喜欢用数轴', new Date().toISOString());
  const before = (await memory()).body;
  assert.deepEqual([before.card, before.sessions], ['- 11-18 进位加法：十位忘了加进上来的一\n- 11-18 喜欢用数轴', 4]);

  await talk(['你好', '我们做题吧']);
  assert.match(requests.find(r => r.stream).messages[1].content, /以前的笔记（小熊老师自己记的）：\n- 11-18 进位加法：十位忘了加进上来的一/);
  const after = await settled(m => m.sessions === 5);
  assert.match(requests.find(r => !r.stream).messages[1].content, /【旧笔记】\n- 11-18 进位加法/);
  assert.equal(api.db.prepare('SELECT count(*) AS n FROM teacher_memory').get().n, 0);
  assert.deepEqual([after.profile.interests, after.points[0].point], [['数轴'], '两位数进位加法']);
  assert.doesNotMatch(after.card, /11-18 进位加法：十位忘了加进上来的一/);
});

test('a one-line chat, an unusable reply or a failed write leaves the memory as it was', async t => {
  let write = () => reply({ profile: { nickname: '', age: 8, interests: [] }, points: [], session: { summary: '背了二的乘法口诀', next: '' } });
  let writes = 0;
  const fetchImpl = async (url, init) => {
    if (JSON.parse(init.body).stream) return sse(['{"speech":"好的。","board":[]}\n']);
    writes++;
    return write();
  };
  const { talk, settled, memory } = await setup(t, fetchImpl);
  await talk(['你好']);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(writes, 0, 'one sentence is not worth a write');
  await talk(['二二得几', '四']);
  const kept = await settled(m => m.sessions === 1);
  write = () => reply('这次没什么要记的。');
  await talk(['你好', '再见']);
  write = () => reply({ profile: null, points: [], session: null });
  await talk(['你好', '再见']);
  write = () => new Response('nope', { status: 502 });
  await talk(['你好', '再见']);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(writes, 4);
  assert.deepEqual((await memory()).body, kept);
});

test('the memory keeps at most ten summaries and two hundred points, mastered and long-unseen going first', async t => {
  const { api, childId } = await setup(t, async () => new Response('unused', { status: 500 }));
  const familyId = api.db.prepare('SELECT family_id FROM children WHERE id = ?').get(childId).family_id;
  for (let i = 0; i < 12; i++) assert.equal(api.saveTeacherMemory(familyId, childId, { profile: null, points: [], session: { summary: `第${i}次`, next: '' } }), true);
  const summaries = api.db.prepare('SELECT summary FROM teacher_sessions WHERE child_id = ? ORDER BY ended_at DESC, rowid DESC').all(childId).map(r => r.summary);
  assert.deepEqual(summaries, Array.from({ length: 10 }, (_, i) => `第${11 - i}次`));

  const point = (i, status) => ({ subject: 'MATH', point: `知识点${i}`, status, note: '' });
  api.saveTeacherMemory(familyId, childId, { profile: null, points: [point(0, 'mastered'), point(1, 'shaky')], session: null });
  for (let batch = 0; batch < 10; batch++) {
    api.saveTeacherMemory(familyId, childId, { profile: null, points: Array.from({ length: 20 }, (_, i) => point(2 + batch * 20 + i, 'learning')), session: null });
  }
  const names = api.db.prepare('SELECT point FROM knowledge_points WHERE child_id = ?').all(childId).map(r => r.point);
  assert.equal(names.length, 200);
  assert.ok(!names.includes('知识点0') && !names.includes('知识点1') && names.includes('知识点2'), 'the mastered one goes first, then the oldest');
  assert.equal(api.saveTeacherMemory(familyId, randomUUID(), { profile: null, points: [], session: null }), false, 'no such child');
});
