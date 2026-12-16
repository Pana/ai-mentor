#!/usr/bin/env node
// Summarise the server's `[teacher timing]` log lines (one per 小熊老师 turn) into percentiles.
// Usage: grep 'teacher timing' server.log | node scripts/teacher-timing-report.mjs
//        node scripts/teacher-timing-report.mjs server.log [more.log …]
// The lines carry only numbers and a result, never the child's words, so the output is safe to share.
import { readFileSync } from 'node:fs';
import { summarizeCosts } from '../server/src/cost.mjs';

const MARK = '[teacher timing] ';
// Seconds the client waits in silence before it ends the child's turn (`endAfterMs`). Added to 开口 for an estimate of
// what the child feels when the microphone (not the ASR service) decided the sentence was over.
const CLIENT_SILENCE = 0.8;

const metrics = [
  ['说话', 'speech'], ['声纹', 'voiceprint'], ['识别', 'asr'], ['看照片', 'vision'],
  ['模型首段', 'model'], ['合成首段', 'tts'], ['开口', 'first'], ['全部', 'total'],
];

export function parseLine(line) {
  const at = line.indexOf(MARK);
  if (at < 0) return null;
  const parts = line.slice(at + MARK.length).trim().split(' | ');
  if (parts.length < 3) return null;
  const record = { kind: parts[0], result: parts.at(-1) };
  for (const part of parts.slice(1, -1)) {
    const metric = metrics.find(([label]) => part.startsWith(`${label} `));
    if (metric) {
      record[metric[1]] = Number.parseFloat(part.slice(metric[0].length + 1));
      if (metric[1] === 'speech') record.endpoint = part.includes('识别服务') ? 'asr' : 'mic';
      continue;
    }
    let match;
    if ((match = /^(\d+)段$/.exec(part))) record.segments = Number(match[1]);
    else if ((match = /^核对重试 (\d+)$/.exec(part))) record.retries = Number(match[1]);
    else if ((match = /^合成失败 (\d+)$/.exec(part))) record.ttsErrors = Number(match[1]);
    else if ((match = /^合成 (\d+)字$/.exec(part))) record.ttsChars = Number(match[1]);
    else if ((match = /^提示 ([\d.]+)k字 历史 (\d+)条$/.exec(part))) { record.prompt = Number(match[1]) * 1000; record.history = Number(match[2]); }
  }
  if (record.first !== undefined && record.kind === '语音') {
    record.felt = record.first + (record.endpoint === 'mic' ? CLIENT_SILENCE : 0);
  }
  return record;
}

export function percentile(values, p) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

const fmt = value => (value === undefined ? '—' : `${value.toFixed(2)}s`);

export function report(records) {
  const out = [];
  out.push(`小熊老师耗时汇总：${records.length} 轮`);
  if (!records.length) return out.join('\n');
  const finished = records.filter(r => r.first !== undefined);
  const groups = [['全部', finished], ...['语音', '打字', '拍照'].map(kind => [kind, finished.filter(r => r.kind === kind)])];
  const rows = [...metrics.map(([label, key]) => [label, key]), ['孩子感受（估）', 'felt']];
  for (const [name, list] of groups) {
    if (!list.length) continue;
    out.push('', `## ${name}（有声音发出的 ${list.length} 轮）`, '', '| 项目 | 轮数 | P50 | P90 | P95 | 最大 |', '| --- | --- | --- | --- | --- | --- |');
    for (const [label, key] of rows) {
      const values = list.map(r => r[key]).filter(v => Number.isFinite(v));
      if (!values.length) continue;
      out.push(`| ${label} | ${values.length} | ${fmt(percentile(values, 50))} | ${fmt(percentile(values, 90))} | ${fmt(percentile(values, 95))} | ${fmt(Math.max(...values))} |`);
    }
  }
  const voice = finished.filter(r => r.kind === '语音' && r.speech !== undefined);
  if (voice.length) {
    const byMic = voice.filter(r => r.endpoint === 'mic').length;
    out.push('', `说完由谁判定：麦克风 ${byMic} 轮，识别服务 ${voice.length - byMic} 轮。“孩子感受”= 开口 + 麦克风判定时设备端的 ${CLIENT_SILENCE} 秒静音，不含网络传输。`);
  }
  const results = new Map();
  for (const r of records) results.set(r.result, (results.get(r.result) ?? 0) + 1);
  out.push('', '## 结果', '', '| 结果 | 轮数 | 占比 |', '| --- | --- | --- |');
  for (const [result, count] of [...results].sort((a, b) => b[1] - a[1])) {
    out.push(`| ${result} | ${count} | ${((count / records.length) * 100).toFixed(1)}% |`);
  }
  const retried = records.filter(r => r.retries).length;
  const ttsFailed = records.filter(r => r.ttsErrors).length;
  const slow = finished.filter(r => (r.felt ?? r.first) > 2).length;
  const prompts = records.map(r => r.prompt).filter(Number.isFinite);
  out.push('', '## 其他', '');
  out.push(`- 核对重试过的轮：${retried}（${((retried / records.length) * 100).toFixed(1)}%）`);
  out.push(`- 合成失败过的轮：${ttsFailed}`);
  out.push(`- 孩子感受超过 2 秒的轮：${slow}（占有声音轮的 ${finished.length ? ((slow / finished.length) * 100).toFixed(1) : 0}%）`);
  if (prompts.length) out.push(`- 提示字数 P50 ${(percentile(prompts, 50) / 1000).toFixed(1)}k，P95 ${(percentile(prompts, 95) / 1000).toFixed(1)}k，最大 ${(Math.max(...prompts) / 1000).toFixed(1)}k`);
  const costNormal = summarizeCosts(records.map(r => ({ ...r, speech: (r.speech ?? 0) * 1000 })));
  const costPeak = summarizeCosts(records.map(r => ({ ...r, speech: (r.speech ?? 0) * 1000 })), { peak: true });
  out.push('', '## 成本估算（按 2026 国内单价，含火山 ASR/TTS + DeepSeek 峰谷）', '');
  out.push(`- 非高峰：共 ¥${costNormal.total.toFixed(4)}，约 ¥${costNormal.perTurn.toFixed(4)}/轮，约 **¥${costNormal.perMinute.toFixed(4)}/分钟**（ASR ¥${costNormal.asr.toFixed(4)} / 模型 ¥${costNormal.llm.toFixed(4)} / 合成 ¥${costNormal.tts.toFixed(4)}）`);
  out.push(`- 放学高峰（14–18 点 DeepSeek 2×）：共 ¥${costPeak.total.toFixed(4)}，约 **¥${costPeak.perMinute.toFixed(4)}/分钟**`);
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  const text = files.length ? files.map(file => readFileSync(file, 'utf8')).join('\n') : readFileSync(0, 'utf8');
  const records = text.split('\n').map(parseLine).filter(Boolean);
  console.log(report(records));
}
