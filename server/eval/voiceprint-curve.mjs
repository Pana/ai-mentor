#!/usr/bin/env node
// How well 只听孩子的声音 separates the child from everyone else, at every threshold, from the voice lab's recordings.
// Each child reader is enrolled the way the tablet does it (three sentences, embeddings averaged); every other
// recording is then scored the way the server checks a sentence: what the client's detector would send, the first
// 1.5 s of it (or all of it if shorter), and nothing under 0.8 s (let through unchecked).
//   FRR (误拒): the child's own sentences that would be dropped
//   FAR (误收): other people's sentences (siblings, parents, TV) that would be heard
//
//   node eval/voiceprint-curve.mjs [--lab ~/littlebear-voice-lab] [--model data/models/speaker-campplus.onnx]
//     [--map kid1=<child id>]   also score that child's captured sentences, as labelled
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { average, CHECK_AFTER_SECONDS, cosine, createVoiceprint, DEFAULT_THRESHOLD, ENROLL_SAMPLES, MIN_CHECK_SECONDS, PCM_BYTES_PER_SECOND } from '../src/voiceprint.mjs';
import { labSamples, readWav, roomNoise, vadSegments } from './audio-tools.mjs';

/** The audio the server would check for this recording, or null when it is too short to be checked. */
export function checkedAudio(recorded) {
  // A recording stops when the button is let go; a tablet's mic keeps sending until 0.8 s of quiet ends the sentence.
  const pcm = Buffer.concat([recorded, roomNoise(1000)]);
  const segments = vadSegments(pcm);
  if (!segments.length) return null;
  const longest = segments.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
  const sentence = pcm.subarray(longest.from, longest.to);
  if (sentence.length < MIN_CHECK_SECONDS * PCM_BYTES_PER_SECOND) return null;
  return sentence.subarray(0, CHECK_AFTER_SECONDS * PCM_BYTES_PER_SECOND);
}

/**
 * Scores every recording against each enrolled child.
 * @param {ReturnType<typeof labSamples>} samples
 * @param {(pcm: Buffer) => Promise<Float32Array>} embed
 * @param {Record<string, string>} [map] lab speaker name → child id, to include that child's captured sentences
 * @returns {Promise<{children: string[], trials: {child: string, file: string, genuine: boolean, score: number | null}[], enrolledFrom: Record<string, string[]>}>}
 */
export async function scoreTrials(samples, embed, map = {}) {
  const children = [...new Set(samples.filter(s => s.source === 'prompted' && s.role === 'child').map(s => s.speaker))];
  const trials = [], enrolledFrom = {};
  const cache = new Map();
  const vectorOf = async sample => {
    if (!cache.has(sample.file)) {
      const audio = checkedAudio(readWav(sample.path));
      cache.set(sample.file, audio ? await embed(audio) : null);
    }
    return cache.get(sample.file);
  };
  for (const child of children) {
    // Enrollment: the child's first three voice sentences (the tablet asks for three of at least 1.5 s).
    const own = samples.filter(s => s.source === 'prompted' && s.speaker === child);
    const enrollWith = own.filter(s => s.kind === 'voice').slice(0, ENROLL_SAMPLES);
    if (enrollWith.length < ENROLL_SAMPLES) continue;
    // The whole sentence, as the detector would have cut it (the tablet sends the sentence it heard).
    const sentenceOf = pcm => { const segments = vadSegments(pcm); if (!segments.length) return pcm;
      const longest = segments.reduce((x, y) => (y.to - y.from > x.to - x.from ? y : x)); return pcm.subarray(longest.from, longest.to); };
    const reference = average(await Promise.all(enrollWith.map(async s => embed(sentenceOf(readWav(s.path))))));
    enrolledFrom[child] = enrollWith.map(s => s.file);
    for (const sample of samples) {
      if (enrolledFrom[child].includes(sample.file) || sample.kind === 'noise') continue;
      let genuine;
      if (sample.source === 'prompted') genuine = sample.speaker === child;
      else if (map[child] && sample.child === map[child]) genuine = sample.speaker === 'child';
      else continue;
      const vector = await vectorOf(sample);
      trials.push({ child, file: sample.file, genuine, score: vector ? cosine(vector, reference) : null });
    }
  }
  return { children: Object.keys(enrolledFrom), trials, enrolledFrom };
}

/** FRR and FAR at each threshold; unchecked (short) sentences always pass, so they count as heard. */
export function curve(trials, thresholds = Array.from({ length: 17 }, (_, i) => +(0.2 + i * 0.05).toFixed(2))) {
  const genuine = trials.filter(t => t.genuine), impostor = trials.filter(t => !t.genuine);
  const heard = (t, threshold) => t.score === null || t.score >= threshold;
  return thresholds.map(threshold => ({
    threshold,
    frr: genuine.length ? genuine.filter(t => !heard(t, threshold)).length / genuine.length : null,
    far: impostor.length ? impostor.filter(t => heard(t, threshold)).length / impostor.length : null,
  }));
}

const pct = value => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);

export function curveReport({ children, trials, enrolledFrom }, current = DEFAULT_THRESHOLD) {
  const points = curve(trials);
  const genuine = trials.filter(t => t.genuine), impostor = trials.filter(t => !t.genuine);
  const lines = ['# 声纹阈值曲线', '', `孩子 ${children.length} 个（${children.join('、')}），本人句子 ${genuine.length} 条，别人的句子 ${impostor.length} 条。`,
    `不足 ${MIN_CHECK_SECONDS} 秒、不检查直接放行的：本人 ${genuine.filter(t => t.score === null).length} 条，别人 ${impostor.filter(t => t.score === null).length} 条。`, '',
    '| 阈值 | 误拒（孩子的话被丢） | 误收（别人的话被听） |', '|---|---|---|'];
  for (const p of points) lines.push(`| ${p.threshold.toFixed(2)}${Math.abs(p.threshold - current) < 1e-9 ? '（现在）' : ''} | ${pct(p.frr)} | ${pct(p.far)} |`);
  const usable = points.filter(p => p.frr !== null && p.far !== null);
  if (usable.length) {
    const eer = usable.reduce((a, b) => (Math.abs(b.frr - b.far) < Math.abs(a.frr - a.far) ? b : a));
    lines.push('', `误拒和误收最接近的阈值：${eer.threshold.toFixed(2)}（误拒 ${pct(eer.frr)}，误收 ${pct(eer.far)}）。`,
      '孩子的话被丢比别人的话被听更伤体验：一般选误拒 ≤ 2% 里误收最低的那个。');
    const choice = usable.filter(p => p.frr <= 0.02).sort((a, b) => a.far - b.far || b.threshold - a.threshold)[0];
    if (choice && choice.far <= 0.2) lines.push(`按这个标准：${choice.threshold.toFixed(2)}（误拒 ${pct(choice.frr)}，误收 ${pct(choice.far)}）。服务器上设 SPEAKER_THRESHOLD=${choice.threshold.toFixed(2)}。`);
    else lines.push(`没有一个阈值能在误拒 ≤ 2% 的同时把误收压到 20% 以下${choice ? `（最好的是 ${choice.threshold.toFixed(2)}，误收 ${pct(choice.far)}）` : ''}：调阈值解决不了，先看录入的句子和被误拒、误收的那几条。`);
  }
  const scored = trials.filter(t => t.score !== null);
  const worst = [...scored.filter(t => t.genuine).sort((a, b) => a.score - b.score).slice(0, 5), ...scored.filter(t => !t.genuine).sort((a, b) => b.score - a.score).slice(0, 5)];
  if (worst.length) {
    lines.push('', '## 最容易弄错的', '', '| 孩子 | 录音 | 是本人 | 相似度 |', '|---|---|---|---|');
    for (const t of worst) lines.push(`| ${t.child} | ${t.file} | ${t.genuine ? '是' : '否'} | ${t.score.toFixed(3)} |`);
  }
  lines.push('', '## 录入用的句子', '', ...Object.entries(enrolledFrom).map(([child, files]) => `- ${child}：${files.join('，')}`));
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ options: { lab: { type: 'string' }, model: { type: 'string', default: join('data', 'models', 'speaker-campplus.onnx') },
    map: { type: 'string', multiple: true, default: [] } } });
  const root = resolve((values.lab ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
  const map = Object.fromEntries(values.map.map(pair => pair.split('=')));
  // The key only encrypts stored voiceprints; nothing is stored here, so any key will do.
  const voiceprint = await createVoiceprint({ modelPath: values.model, key: randomBytes(32), numThreads: 2 });
  if (!voiceprint) { console.error(`Cannot load the speaker model at ${values.model} (scripts/fetch-speaker-model.sh downloads it).`); process.exit(1); }
  const result = await scoreTrials(labSamples(root), pcm => voiceprint.embed(pcm), map);
  await voiceprint.close();
  if (!result.trials.length) { console.error('Need a child reader with three 声纹 sentences, and recordings of someone else.'); process.exit(1); }
  const report = curveReport(result);
  mkdirSync(join(root, 'reports'), { recursive: true });
  const path = join(root, 'reports', `voiceprint-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.md`);
  writeFileSync(path, `${report}\n`);
  console.log(`${report.split('\n## 最容易弄错的')[0]}\n\nFull report: ${path}`);
}
