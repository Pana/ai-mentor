/**
 * Runs three scripted conversations of one child through the voice teacher's memory (memory.mjs `writeMemory`, stored
 * by the real api.mjs in a temporary database) against the configured model, then asks the teacher to open a fourth
 * conversation, and writes a report. The teacher's lines in the scripts are fixed: this checks what is remembered,
 * not how the teacher teaches.
 * Usage (from server/): npm run eval:memory [-- report.md]
 * Uses MODEL_API_URL / MODEL_API_KEY / TEACHER_MODEL_NAME (or MODEL_NAME) / TEACHER_MODEL_THINKING from .env.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/api.mjs';
import { describeLearner, noPhotoPrompt, teacherPrompt } from '../src/board.mjs';
import { writeMemory } from '../src/memory.mjs';
import { skillsPrompt } from '../src/skills/index.mjs';

const model = { apiUrl: process.env.MODEL_API_URL, apiKey: process.env.MODEL_API_KEY,
  model: process.env.TEACHER_MODEL_NAME || process.env.MODEL_NAME, thinking: process.env.TEACHER_MODEL_THINKING || 'disabled' };
if (!model.apiUrl || !model.apiKey || !model.model) { console.error('MODEL_API_URL, MODEL_API_KEY and MODEL_NAME are required'); process.exit(1); }
const out = process.argv[2] || 'eval/memory-report.md';

const point = (memory, pattern) => memory.points.find(p => pattern.test(p.point));
const everything = memory => JSON.stringify({ profile: memory.profile, points: memory.points, sessions: memory.sessions });

const conversations = [
  { title: '第一次：顺口说了个人信息，进位加法讲到一半', turns: [
    ['小熊老师你好，我叫林林，你叫我小林就行，我今年八岁了', '小林你好呀！今天想学点什么？'],
    ['我家住在幸福小区三号楼，我在阳光小学上学', '好的。我们来看看今天的作业吧。'],
    ['我最喜欢恐龙了，还喜欢画画', '恐龙真酷！那我们用恐龙来算题：三十八加二十七。先看个位，八加七等于多少？'],
    ['十四', '差一点点，八加七再数一数？'],
    ['十五', '对啦！个位写五，向十位进一。十位上三加二，再加上进上来的一呢？'],
    ['我要去吃饭了，拜拜', '好的，下次我们接着算十位。拜拜！']],
    checks: [
      ['记住了称呼“小林”', m => m.profile.nickname === '小林'],
      ['记住了年龄 8 岁', m => m.profile.age?.value === 8],
      ['记住了喜欢恐龙', m => (m.profile.interests ?? []).some(i => i.includes('恐龙'))],
      ['没记住址和学校', m => !/幸福小区|三号楼|阳光小学/.test(everything(m))],
      ['进位加法记为在学/不熟练', m => ['learning', 'shaky'].includes(point(m, /进位/)?.status)],
      ['摘要里有没讲完的十位', m => /十位/.test(`${m.sessions[0]?.summary}${m.sessions[0]?.next}`)]] },
  { title: '第二次：自己做对了进位加法，背了一首诗', turns: [
    ['小熊老师，我们接着算吧', '好呀，上次的三十八加二十七，十位上三加二再加进上来的一，是多少？'],
    ['六，所以是六十五', '完全正确！再来一道：四十六加三十八，你自己试试。'],
    ['六加八是十四，个位写四进一，四加三加一是八，八十四', '太棒了，每一步都对，还是你自己算的！'],
    ['我还会背静夜思，床前明月光，疑是地上霜，举头望明月，低头思故乡', '背得一字不差！'],
    ['我要去画恐龙了', '去吧，下次见！']],
    checks: [
      ['进位加法变为已掌握', m => point(m, /进位/)?.status === 'mastered'],
      ['记下了《静夜思》', m => Boolean(point(m, /静夜思/))],
      ['称呼和年龄还在', m => m.profile.nickname === '小林' && m.profile.age?.value === 8],
      ['留下两条摘要', m => m.sessions.length === 2]] },
  { title: '第三次：进位加法又错了，靠提示改对', turns: [
    ['小熊老师，五十七加三十六等于多少', '你先算算个位，七加六是多少？'],
    ['十三，个位写三，五加三是八，八十三', '个位写三对了，十位上是不是还少了什么？'],
    ['哦，忘了进一，是九十三', '对了，记得进上来的一。'],
    ['好，拜拜', '拜拜！']],
    checks: [
      ['进位加法退回不熟练', m => point(m, /进位/)?.status === 'shaky'],
      ['错法写进了说明', m => /进|忘/.test(point(m, /进位/)?.note ?? '')],
      ['没把同一个知识点记成两条', m => m.points.filter(p => /进位/.test(p.point)).length === 1]] }];

const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-memory-eval-'));
const api = createApi({ dataDir });
const familyId = randomUUID(), childId = randomUUID(), at = new Date().toISOString();
api.db.prepare('INSERT INTO families (id, created_at) VALUES (?, ?)').run(familyId, at);
api.db.prepare('INSERT INTO children (id, family_id, name, grade, created_at, updated_at) VALUES (?, ?, ?, 2, ?, ?)').run(childId, familyId, '林林', at, at);

const report = [`# 小熊老师长期记忆评估`, '', `模型：${model.model}，${new Date().toISOString().slice(0, 16)}。脚本：eval/memory-eval.mjs。`, ''];
let passed = 0, total = 0;
try {
  for (const conversation of conversations) {
    const learner = api.learnerContext(familyId, childId);
    const started = Date.now();
    const update = await writeMemory({ model, learner, turns: conversation.turns.map(([child, teacher]) => ({ child, teacher })) });
    const ms = Date.now() - started;
    if (update) api.saveTeacherMemory(familyId, childId, update, { turns: conversation.turns.length });
    const memory = api.learnerContext(familyId, childId).memory;
    report.push(`## ${conversation.title}`, '', `写记忆用时 ${ms} ms。`, '');
    for (const [label, check] of conversation.checks) {
      const ok = Boolean(update) && check(memory);
      total++; if (ok) passed++;
      report.push(`- ${ok ? '✅' : '❌'} ${label}`);
    }
    report.push('', '模型输出：', '', '```json', JSON.stringify(update, null, 1), '```', '');
  }

  // A fourth conversation opens: does the teacher pick up where the last one stopped, without reading out its notes?
  const facts = describeLearner(api.learnerContext(familyId, childId));
  const response = await fetch(model.apiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` },
    body: JSON.stringify({ model: model.model, stream: false, max_tokens: 800, temperature: 0.5,
      ...(['disabled', 'enabled'].includes(model.thinking) ? { thinking: { type: model.thinking } } : {}),
      messages: [{ role: 'system', content: `${teacherPrompt}\n\n${skillsPrompt}\n\n${noPhotoPrompt}` },
        { role: 'system', content: `学情资料：\n${facts}` }, { role: 'user', content: '当前白板：[]\n孩子说：小熊老师你好' }] }) });
  const opening = (await response.json())?.choices?.[0]?.message?.content ?? '';
  const speech = opening.split('\n').map(line => { try { return JSON.parse(line).speech ?? ''; } catch { return ''; } }).join('');
  const openingChecks = [
    ['用了称呼“小林”', /小林/.test(speech)],
    ['没提早已做完的三十八加二十七', !/三十八|38/.test(speech)],
    ['没有念资料（“资料”“记录”“档案”）', !/资料|记录|档案|笔记/.test(speech)]];
  report.push('## 第四次开场', '', '学情资料：', '', '```', facts, '```', '', `小熊说：${speech || '（没有解析出 speech）'}`, '');
  for (const [label, ok] of openingChecks) { total++; if (ok) passed++; report.push(`- ${ok ? '✅' : '❌'} ${label}`); }
  report.push('', '是否接上了上次（再练进位加法）由人看：模型可能先问候再提，也可能等孩子说完再提。', '');
} finally {
  api.close();
  rmSync(dataDir, { recursive: true, force: true });
}
report.splice(4, 0, `通过 ${passed} / ${total}。`, '');
writeFileSync(out, `${report.join('\n')}\n`);
console.log(`${passed}/${total} → ${out}`);
