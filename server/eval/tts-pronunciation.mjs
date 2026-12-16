/**
 * Phase 4: TTS pronunciation test suite covering elementary polyphones (多音字), ancient poems (古诗),
 * math expressions & fractions (算式), pinyin explanations, and English words.
 *
 * Usage (from server/):
 *   node eval/tts-pronunciation.mjs --offline           # deterministic verification of prepareForTts rules
 *   npm run eval:tts [-- eval/tts-report.md]            # live Volcengine TTS -> Volcengine ASR round-trip check
 */
import { writeFileSync } from 'node:fs';
import { createVolcTts } from '../src/volc-tts.mjs';
import { createVolcAsr } from '../src/volc-asr.mjs';
import { POLYPHONE_CASES, normalizeMathForTts, prepareForTts, stripTtsTags } from '../src/tts-text.mjs';
import { normalizeArithmetic } from '../src/verify.mjs';

export const pronunciationCases = [
  // 多音字
  { id: 'poly-zhang', kind: '多音字', text: '小树慢慢长大，我们要量一量它的长短。' },
  { id: 'poly-huan', kind: '多音字', text: '你今天去图书馆还书，还是明天再去？' },
  { id: 'poly-hang', kind: '多音字', text: '爸爸步行去银行，一边行走一边看路牌。' },
  { id: 'poly-chong', kind: '多音字', text: '这道题我们重新称一下西瓜的重量。' },
  { id: 'poly-shu', kind: '多音字', text: '数学课上我们先来数数，再把数字写整齐。' },
  { id: 'poly-yue', kind: '多音字', text: '听着快乐的音乐，大家一起背诵课文。' },
  { id: 'poly-zhao', kind: '多音字', text: '早上朝阳升起来了，向日葵朝向太阳。' },
  // 古诗
  { id: 'poem-jys', kind: '古诗', text: '床前明月光，疑是地上霜。举头望明月，低头思故乡。' },
  { id: 'poem-dgl', kind: '古诗', text: '白日依山尽，黄河入海流。欲穷千里目，更上一层楼。' },
  { id: 'poem-cx', kind: '古诗', text: '春眠不觉晓，处处闻啼鸟。夜来风雨声，花落知多少。' },
  // 算式与分数
  { id: 'math-add', kind: '算式', text: '38 + 27 = 65', expectSpoken: '38加27等于65' },
  { id: 'math-mul', kind: '算式', text: '5 × 6 = 30，12 ÷ 3 = 4', expectSpoken: '5乘6等于30，12除以3等于4' },
  { id: 'math-frac', kind: '分数', text: '把蛋糕分成四份，拿走 3/4，还剩 1/4。', expectSpoken: '把蛋糕分成四份，拿走 四分之三，还剩 四分之一。' },
  { id: 'math-cmp', kind: '符号', text: '15 > 9，8 ≠ 6，完成了 50%。', expectSpoken: '15大于9，8不等于6，完成了 百分之50。' },
  // 英语单词
  { id: 'en-apple', kind: '英语', text: 'apple 的意思是苹果，跟我读：I like apples.' },
  { id: 'en-colour', kind: '英语', text: 'red 是红色，blue 是蓝色，yellow 是黄色。' }
];

function cleanCompare(s) {
  return normalizeArithmetic(String(s ?? '').toLowerCase()).replace(/[\s，。！？、；：,.!?;:'"“”‘’()（）]/g, '');
}

function editDistance(a, b) {
  const x = [...a], y = [...b];
  const dp = Array.from({ length: x.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= y.length; j++) dp[0][j] = j;
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
  }
  return dp[x.length][y.length];
}

/** Deterministic offline verification of math/symbol/tag preprocessing. */
export function runOfflinePronunciationAudit() {
  const failures = [];
  for (const c of pronunciationCases) {
    const out = prepareForTts(c.text);
    if (c.expectSpoken && out !== c.expectSpoken) {
      failures.push({ id: c.id, expected: c.expectSpoken, actual: out });
    }
  }
  if (stripTtsTags('[笑]真棒呀！[停顿]我们继续。') !== '真棒呀！我们继续。') {
    failures.push({ id: 'strip-tags', expected: '真棒呀！我们继续。', actual: stripTtsTags('[笑]真棒呀！[停顿]我们继续。') });
  }
  if (normalizeMathForTts('2026/12/16') !== '2026/12/16') {
    failures.push({ id: 'keep-date', expected: '2026/12/16', actual: normalizeMathForTts('2026/12/16') });
  }
  return { cases: pronunciationCases.length, polyphones: POLYPHONE_CASES.length, failures, ok: failures.length === 0 };
}

/** Downsamples 24 kHz mono PCM16LE (TTS output) to 16 kHz mono PCM16LE (ASR input) by linear interpolation. */
function downsample24to16(pcm24) {
  const inSamples = pcm24.length >> 1;
  const outSamples = Math.floor((inSamples * 2) / 3);
  const out = Buffer.alloc(outSamples * 2);
  for (let i = 0; i < outSamples; i++) {
    const pos = i * 1.5;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = pcm24.readInt16LE(idx * 2);
    const s1 = idx + 1 < inSamples ? pcm24.readInt16LE((idx + 1) * 2) : s0;
    out.writeInt16LE(Math.round(s0 + (s1 - s0) * frac), i * 2);
  }
  return out;
}

async function runLiveTtsEval(outPath) {
  const tts = createVolcTts({
    apiKey: process.env.VOLC_TTS_API_KEY || process.env.VOLC_ASR_API_KEY,
    resourceId: process.env.VOLC_TTS_RESOURCE_ID,
    speaker: process.env.VOLC_TTS_SPEAKER,
    url: process.env.VOLC_TTS_URL,
    speechRate: Number(process.env.VOLC_TTS_SPEECH_RATE || 0),
    enableLatexTn: process.env.VOLC_TTS_LATEX_TN === 'true'
  });
  const asr = createVolcAsr({
    apiKey: process.env.VOLC_ASR_API_KEY,
    resourceId: process.env.VOLC_ASR_RESOURCE_ID,
    url: process.env.VOLC_ASR_URL
  });
  if (!tts || !asr) {
    console.error('VOLC_ASR_API_KEY and VOLC_TTS_SPEAKER are required (or pass --offline)');
    process.exit(1);
  }
  const rows = [];
  for (const c of pronunciationCases) {
    const spoken = prepareForTts(c.text);
    const started = Date.now();
    let firstMs = null;
    const chunks = [];
    for await (const chunk of tts.synthesize(spoken)) {
      firstMs ??= Date.now() - started;
      chunks.push(chunk);
    }
    const pcm16 = downsample24to16(Buffer.concat(chunks));
    const heard = (await asr.transcribe(pcm16)).text;
    const ref = cleanCompare(spoken);
    const hyp = cleanCompare(heard);
    const cer = ref.length ? editDistance(ref, hyp) / ref.length : 0;
    rows.push({ ...c, spoken, heard, firstMs, cer });
    console.log(`[${c.id}] 首包 ${firstMs}ms | 回识别CER ${(cer * 100).toFixed(1)}% | 听成: ${heard}`);
  }
  const avgCer = rows.reduce((s, r) => s + r.cer, 0) / rows.length;
  const firsts = rows.map(r => r.firstMs).sort((a, b) => a - b);
  const p50 = firsts[Math.floor(firsts.length / 2)];
  const md = [
    `# 小熊老师 TTS 读音评测报告`,
    '',
    `- 音色：\`${tts.voice}\``,
    `- 首包中位延迟：**${p50} ms**`,
    `- 平均回识别 CER：**${(avgCer * 100).toFixed(1)}%**`,
    '',
    '| 用例 | 类别 | 送合成文本 | 回识别文本 | 首包 ms | CER |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(r => `| ${r.id} | ${r.kind} | ${r.spoken} | ${r.heard} | ${r.firstMs} | ${(r.cer * 100).toFixed(1)}% |`)
  ].join('\n');
  writeFileSync(outPath, md);
  console.log(`\n读音评测报告已写入 ${outPath}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--offline')) {
    const audit = runOfflinePronunciationAudit();
    console.log(`离线读音预处理核查：${audit.cases} 条测试句，${audit.polyphones} 组多音字，失败 ${audit.failures.length} 条`);
    if (!audit.ok) { console.error(audit.failures); process.exit(1); }
  } else {
    const out = process.argv[2] || 'eval/tts-report.md';
    await runLiveTtsEval(out);
  }
}
