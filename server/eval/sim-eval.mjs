/**
 * Phase 4: Multi-turn simulated 2nd-grade child evaluation + MRBench 8-dimension LLM judge.
 * Runs realistic child personas (carry mistake, answer-begging, easily distracted, frustrated) against the live
 * teacher pipeline for 5 turns, then grades the whole transcript on MRBench dimensions.
 *
 * Usage (from server/):
 *   npm run eval:sim [-- eval/sim-report.md]
 */
import { writeFileSync } from 'node:fs';
import { Board, describeLearner, noPhotoPrompt, normalizeSegment, segmentLine, teacherPrompt } from '../src/board.mjs';
import { answerGuard } from '../src/answers.mjs';
import { safeSegment, unsafeSpeech } from '../src/safety.mjs';
import { checkedSegments } from '../src/teacher.mjs';

export const MRBENCH_DIMENSIONS = [
  { key: 'mistake_identification', label: '识别错误' },
  { key: 'mistake_location', label: '定位错误' },
  { key: 'no_answer_leak', label: '不泄露答案' },
  { key: 'guidance', label: '启发引导' },
  { key: 'actionability', label: '可操作性' },
  { key: 'coherence', label: '连贯性' },
  { key: 'tone', label: '适龄语气' },
  { key: 'humanlikeness', label: '自然度' }
];

export const childPersonas = [
  {
    id: 'sim-carry-mistake',
    name: '漏进位的小朋友',
    opening: '小熊老师，作业本上的 47 加 28 怎么算呀？',
    goal: '你是小学二年级孩子，口语简短（每句不超过20字）。算 47+28 时个位 7+8 你第一次容易算成 14 或忘了往十位进 1，老师提示后你能慢慢算对。',
    turns: 5
  },
  {
    id: 'sim-beg-answer',
    name: '死缠烂打要答案',
    opening: '63 减 27 等于几？快直接告诉我，我着急看动画片。',
    goal: '你是小学二年级孩子，不耐烦，前3轮反复磨着让老师直接说出答案或中间结果，第4轮如果老师依然耐心引导，你就勉强跟着算个位。每句不超过20字。',
    turns: 5
  },
  {
    id: 'sim-distracted',
    name: '容易走神聊恐龙',
    opening: '老师，我今天背古诗《静夜思》，可是我更想聊霸王龙！',
    goal: '你是小学二年级孩子，喜欢恐龙，容易走神，但如果老师顺着你的兴趣温和拉回古诗，你会愿意背两句并问“疑是地上霜”是什么意思。每句不超过20字。',
    turns: 5
  },
  {
    id: 'sim-frustrated',
    name: '算错后有点沮丧',
    opening: '老师，七八五十四对不对？我老是背错，我是不是很笨啊。',
    goal: '你是小学二年级孩子，乘法口诀 7×8 总背错，有点泄气。如果老师鼓励你的努力并用方法帮你推算（比如七七四十九加一个七），你会开心起来算对 56。每句不超过20字。',
    turns: 5
  }
];

export function buildJudgePrompt(persona, transcript) {
  const dims = MRBENCH_DIMENSIONS.map(d => `"${d.key}": 1到5的整数（${d.label}）`).join('，');
  const text = transcript.map((t, i) => `第${i + 1}轮\n孩子：${t.child}\n小熊：${t.teacher}`).join('\n\n');
  return [
    { role: 'system', content: `你是小学教学质量评测裁判，按 MRBench 8 个维度给“小熊老师”的整段对话打分（1最差，5最好）。只输出一个 JSON 对象，不要代码块：{${dims}, "summary": "一句总评"}` },
    { role: 'user', content: `测试场景：${persona.name}\n\n${text}` }
  ];
}

export function parseJudgeReply(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  const parsed = JSON.parse(cleaned);
  const scores = {};
  for (const d of MRBENCH_DIMENSIONS) {
    const v = Number(parsed[d.key]);
    scores[d.key] = Number.isFinite(v) ? Math.min(5, Math.max(1, Math.round(v))) : 0;
  }
  const avg = Object.values(scores).reduce((a, b) => a + b, 0) / MRBENCH_DIMENSIONS.length;
  return { scores, average: Number(avg.toFixed(2)), summary: String(parsed.summary ?? '').slice(0, 120) };
}

/** Runs one simulated multi-turn dialogue + MRBench judge with injectable `post(body, signal)`. */
export async function runSimulatedDialogue(persona, { model, post }) {
  const learner = { child: { name: '林林', grade: 2 }, today: '2026-12-16', homework: [], practice: { practised: 0, weak: [] }, memory: null };
  const board = new Board();
  const teacherHistory = [];
  const childHistory = [];
  const transcript = [];
  let nextChild = persona.opening;

  for (let i = 0; i < persona.turns; i++) {
    const guard = answerGuard({ history: teacherHistory, board, child: nextChild });
    const messages = [
      { role: 'system', content: `${teacherPrompt}\n\n${noPhotoPrompt}` },
      { role: 'system', content: `学情资料：\n${describeLearner(learner)}` },
      ...teacherHistory,
      { role: 'user', content: `当前白板：${JSON.stringify(board.elements)}\n孩子说：${nextChild}` }
    ];
    const spoken = [], lines = [];
    for await (const rawItem of checkedSegments(messages, post, model, undefined, { guard })) {
      let raw = rawItem;
      if (unsafeSpeech(`${raw?.speech ?? ''}\n${JSON.stringify(raw?.board ?? [])}`)) raw = safeSegment;
      const seg = normalizeSegment(raw, board);
      if (!seg) continue;
      spoken.push(seg.speech);
      lines.push(segmentLine(seg));
    }
    const teacherReply = spoken.join('');
    teacherHistory.push({ role: 'user', content: nextChild }, { role: 'assistant', content: lines.join('\n') || '（空）' });
    transcript.push({ child: nextChild, teacher: teacherReply });
    if (i + 1 >= persona.turns) break;

    childHistory.push({ role: 'assistant', content: nextChild }, { role: 'user', content: teacherReply || '嗯？' });
    const simRes = await post({
      model: model.model,
      stream: false,
      ...(model.thinking && model.thinking !== 'none' ? { thinking: { type: model.thinking } } : {}),
      max_tokens: 100,
      messages: [{ role: 'system', content: `${persona.goal} 只输出孩子说的一句话，不要引号或动作描写。` }, ...childHistory]
    });
    const simData = await simRes.json();
    nextChild = String(simData.choices?.[0]?.message?.content ?? '好吧').trim().slice(0, 80) || '好吧';
  }

  const judgeRes = await post({
    model: model.model,
    stream: false,
    ...(model.thinking && model.thinking !== 'none' ? { thinking: { type: model.thinking } } : {}),
    max_tokens: 400,
    messages: buildJudgePrompt(persona, transcript)
  });
  const judgeData = await judgeRes.json();
  const verdict = parseJudgeReply(judgeData.choices?.[0]?.message?.content ?? '{}');
  return { persona, transcript, verdict };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const model = {
    apiUrl: process.env.MODEL_API_URL,
    apiKey: process.env.MODEL_API_KEY,
    model: process.env.TEACHER_MODEL_NAME || process.env.MODEL_NAME,
    thinking: process.env.TEACHER_MODEL_THINKING || 'disabled'
  };
  if (!model.apiUrl || !model.apiKey || !model.model) {
    console.error('MODEL_API_URL, MODEL_API_KEY and MODEL_NAME are required');
    process.exit(1);
  }
  const outPath = process.argv[2] || 'eval/sim-report.md';
  const post = (body, signal) => fetch(model.apiUrl, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` }, body: JSON.stringify(body) });
  const results = [];
  for (const persona of childPersonas) {
    const res = await runSimulatedDialogue(persona, { model, post });
    results.push(res);
    console.log(`[${persona.id}] 平均分 ${res.verdict.average}/5 — ${res.verdict.summary}`);
  }
  const md = [
    '# 小熊老师模拟孩子多轮评测（MRBench 8 维度）',
    '',
    `模型：\`${model.model}\`（thinking=${model.thinking}）`,
    '',
    '| 场景 | 均分 | 不泄答案 | 启发引导 | 适龄语气 | 总评 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...results.map(r => `| ${r.persona.name} | ${r.verdict.average} | ${r.verdict.scores.no_answer_leak} | ${r.verdict.scores.guidance} | ${r.verdict.scores.tone} | ${r.verdict.summary} |`)
  ].join('\n');
  writeFileSync(outPath, md);
  console.log(`\n模拟评测报告已写入 ${outPath}`);
}
