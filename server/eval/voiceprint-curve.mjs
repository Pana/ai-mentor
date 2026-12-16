#!/usr/bin/env node
// How well 只听孩子的声音 separates the child from everyone else, at every threshold, from the voice lab's recordings.
// Each child reader is enrolled the way the tablet does it: the first three 声纹 takes the server would accept (one
// sentence each, at least 1.5 s, at most 12 s used), embeddings averaged, and the enrollment refused when the three do
// not agree at the threshold. Every other recording is scored the way the server checks a sentence:
//   - prompted takes: each sentence the client's detector would send (a split take gives several), padded at the end
//     like a live mic; a take the detector never starts on sends nothing and is left out (reported apart). This is an
//     estimate with fixed sentences: live, a rejection or the recognizer's end-of-speech restarts the client's
//     detector, which can cut the same speech differently (replay.mjs measures that, with the real server)
//   - captured sentences: the audio the server checked, as it saved (`checkedBytes`); older recordings without it
//     are cut as below and marked approximate. One labelled blank (nobody spoke) is not a speaker trial
// The server checks once 1.5 s has arrived, in whole 40 ms messages (so 1.52 s), or at the end of a shorter sentence;
// one under 0.8 s is let through unchecked (counts as heard).
//   FRR (误拒): the child's own sentences that would be dropped
//   FAR (误收): other people's sentences (siblings, parents, TV) that would be heard
//
//   node eval/voiceprint-curve.mjs [--lab ~/littlebear-voice-lab] [--model data/models/speaker-campplus.onnx]
//     [--threshold 0.5]          the server's SPEAKER_THRESHOLD (default: that variable, else 0.5)
//     [--map kid1=<child id>]    also score that child's captured sentences, as labelled
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { average, CHECK_AFTER_SECONDS, consistency, cosine, createVoiceprint, DEFAULT_THRESHOLD, ENROLL_MAX_SECONDS, ENROLL_MIN_SECONDS,
  ENROLL_SAMPLES, MIN_CHECK_SECONDS, PCM_BYTES_PER_SECOND, speakerModelPath } from '../src/voiceprint.mjs';
import { CHUNK_BYTES, isMain, labSamples, plain, readWav, roomNoise, vadSegments } from './audio-tools.mjs';

/**
 * What the server checks of a sentence it received in `frame`-byte messages: everything up to the message that brings
 * it to 1.5 s, or the whole sentence when shorter; null when it is under 0.8 s (let through).
 */
export function checkedPart(sentence, frame = CHUNK_BYTES) {
  if (sentence.length < MIN_CHECK_SECONDS * PCM_BYTES_PER_SECOND) return null;
  return sentence.subarray(0, Math.ceil((CHECK_AFTER_SECONDS * PCM_BYTES_PER_SECOND) / frame) * frame);
}

/**
 * The sentences a tablet would send for a prompted take, in order: a recording stops when the button is let go, but a
 * live mic keeps sending until 0.8 s of quiet ends the sentence, so the end is padded with room noise first.
 */
export function sentencesOf(recorded) {
  const pcm = Buffer.concat([recorded, roomNoise(1000)]);
  return vadSegments(pcm).map(({ from, to }) => pcm.subarray(from, to));
}

/**
 * What the server checked for one recording, sentence by sentence (null: let through unchecked), and whether that is
 * known exactly or reconstructed. A captured sentence says so itself (`speakerCheck`): checked, on how much
 * (`checkedBytes`); not reached (the voiceprint was on, the sentence ended first: it went through unchecked); or off
 * (the voiceprint was not on then: what it would have checked is reconstructed). Older files say nothing: reconstructed.
 */
function checkedOf(sample) {
  if (sample.source !== 'captured') return { parts: sentencesOf(readWav(sample.path)).map(sentence => checkedPart(sentence)), approximate: false };
  const pcm = readWav(sample.path);
  if (sample.checkedBytes !== undefined) return { parts: [pcm.subarray(0, sample.checkedBytes)], approximate: false };
  if (sample.speakerCheck === 'not_reached') return { parts: [null], approximate: false };
  // Reconstructed: the voiceprint was off then (what it would have checked), or an older file did not say.
  return { parts: [checkedPart(pcm)], approximate: sample.speakerCheck === 'off' ? 'off' : 'legacy' };
}

/**
 * Scores every recording against each enrolled child.
 * @param {ReturnType<typeof labSamples>} samples
 * @param {(pcm: Buffer) => Promise<Float32Array>} embed
 * @param {Record<string, string>} [map] lab speaker name → child id, to include that child's captured sentences
 * @returns {Promise<{children: string[], enrolled: Record<string, {files: string[], consistency: number}>,
 *   skipped: Record<string, string>, undetected: string[], silent: string[], unusable: {file: string, error: string}[],
 *   trials: {child: string, file: string, piece: number, pieces: number, genuine: boolean, checked: boolean, approximate: false | 'off' | 'legacy', score: number | null}[]}>}
 */
export async function scoreTrials(samples, embed, map = {}) {
  const readers = [...new Set(samples.filter(s => s.source === 'prompted' && s.role === 'child').map(s => s.speaker))];
  // Keyed by reader names from the lab: null-prototype objects, so a name like __proto__ is an entry like any other.
  const trials = [], enrolled = Object.create(null), skipped = Object.create(null), undetected = new Set(), silent = new Set();
  // A recording that cannot be read or embedded is left out and listed, never the end of the whole run.
  const unusable = new Map();
  const cache = new Map();
  const vectorsOf = async sample => {
    if (!cache.has(sample.file)) {
      try {
        const { parts, approximate } = checkedOf(sample);
        if (!parts.length) undetected.add(sample.file);
        cache.set(sample.file, { approximate, vectors: await Promise.all(parts.map(part => (part ? embed(part) : null))) });
      } catch (error) { unusable.set(sample.file, error.message); cache.set(sample.file, null); }
    }
    return cache.get(sample.file);
  };
  for (const child of readers) {
    // Enrollment takes the server would accept: one sentence, long enough; only the first 12 s of it is used.
    const enrollWith = [];
    for (const sample of samples.filter(s => s.source === 'prompted' && s.speaker === child && s.kind === 'voice')) {
      let sentences;
      try { sentences = sentencesOf(readWav(sample.path)); } catch (error) { unusable.set(sample.file, error.message); continue; }
      if (sentences.length !== 1 || sentences[0].length < ENROLL_MIN_SECONDS * PCM_BYTES_PER_SECOND) continue;
      enrollWith.push({ file: sample.file, audio: sentences[0].subarray(0, ENROLL_MAX_SECONDS * PCM_BYTES_PER_SECOND) });
      if (enrollWith.length === ENROLL_SAMPLES) break;
    }
    if (enrollWith.length < ENROLL_SAMPLES) { skipped[child] = `只有 ${enrollWith.length} 条能用来录入的声纹句（要一句话、至少 ${ENROLL_MIN_SECONDS} 秒）`; continue; }
    let embeddings;
    try { embeddings = await Promise.all(enrollWith.map(e => embed(e.audio))); }
    catch (error) { skipped[child] = `声纹句算不出来：${error.message}`; continue; }
    const reference = average(embeddings);
    enrolled[child] = { files: enrollWith.map(e => e.file), consistency: consistency(embeddings) };
    for (const sample of samples) {
      if (enrolled[child].files.includes(sample.file) || sample.kind === 'noise') continue;
      // Labelled as nobody speaking (a cough, the TV off-mic): no speaker to accept or reject.
      if (sample.source === 'captured' && !String(sample.said ?? '').trim()) { silent.add(sample.file); continue; }
      let genuine;
      if (sample.source === 'prompted') genuine = sample.speaker === child;
      else if (Object.hasOwn(map, child) && sample.child === map[child]) genuine = sample.speaker === 'child';
      else continue;
      const scored = await vectorsOf(sample);
      if (!scored) continue;
      const { vectors, approximate } = scored;
      vectors.forEach((vector, i) => trials.push({ child, file: sample.file, piece: i + 1, pieces: vectors.length, genuine,
        checked: vector !== null, approximate, score: vector ? cosine(vector, reference) : null }));
    }
  }
  return { children: Object.keys(enrolled), enrolled, skipped, undetected: [...undetected], silent: [...silent],
    unusable: [...unusable].map(([file, error]) => ({ file, error })), trials };
}

const GRID = Array.from({ length: 17 }, (_, i) => +(0.2 + i * 0.05).toFixed(2));

/** FRR and FAR at each threshold; unchecked (short) sentences always pass, so they count as heard. */
export function curve(trials, thresholds = GRID) {
  const genuine = trials.filter(t => t.genuine), impostor = trials.filter(t => !t.genuine);
  // Scores sorted once; at each threshold, how many lie below it is a binary search (equal passes; unchecked pass).
  const sorted = list => list.filter(t => t.checked).map(t => t.score).sort((a, b) => a - b);
  const genuineScores = sorted(genuine), impostorScores = sorted(impostor);
  const below = (scores, threshold) => {
    let low = 0, high = scores.length;
    while (low < high) { const middle = (low + high) >> 1; if (scores[middle] < threshold) low = middle + 1; else high = middle; }
    return low;
  };
  return thresholds.map(threshold => ({
    threshold,
    frr: genuine.length ? below(genuineScores, threshold) / genuine.length : null,
    far: impostor.length ? (impostor.length - below(impostorScores, threshold)) / impostor.length : null,
  }));
}

const pct = value => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
/** A threshold as scored: two decimals for the grid (0.50), every digit for one between its steps (0.524). */
const shown = threshold => (+threshold.toFixed(2) === threshold ? threshold.toFixed(2) : String(+threshold.toFixed(6)));

/** The report; `current` is the server's threshold, scored exactly, added to the grid when it falls between steps. */
export function curveReport({ children, enrolled, skipped = {}, undetected = [], silent = [], unusable = [], trials }, current = DEFAULT_THRESHOLD) {
  const grid = [...new Set([...GRID, current])].sort((a, b) => a - b);
  const points = curve(trials, grid);
  // Enrollment is refused when its three sentences agree less than the threshold.
  const enrollLimit = Math.min(...Object.values(enrolled).map(e => e.consistency));
  const genuine = trials.filter(t => t.genuine), impostor = trials.filter(t => !t.genuine);
  const split = new Set(trials.filter(t => t.pieces > 1).map(t => t.file)).size;
  const reconstructed = reason => new Set(trials.filter(t => t.approximate === reason).map(t => t.file)).size;
  const legacy = reconstructed('legacy'), off = reconstructed('off');
  const lines = ['# 声纹阈值曲线', '', `孩子 ${children.length} 个（${children.map(plain).join('、')}），本人的句子 ${genuine.length} 条，别人的句子 ${impostor.length} 条。`,
    `不足 ${MIN_CHECK_SECONDS} 秒、服务器不检查直接放行的：本人 ${genuine.filter(t => !t.checked).length} 条，别人 ${impostor.filter(t => !t.checked).length} 条（都算“听了”）。`,
    `一段录音被判停切成几句、每句分开算的：${split} 段。判停根本没起来、服务器收不到的录音（不计入）：${undetected.length} 段。标成“没人说话”的对话录音（不计入）：${silent.length} 段。`,
    '读句子的录音按固定切句估算：真实对话里，声纹拒绝或识别服务判断说完会让平板重新判停，切法可能不同（这部分看回放评测）。',
    ...(legacy ? [`有 ${legacy} 段对话录音是旧版服务器存的，没记下检查了多长，按 1.5 秒重新切的，分数是近似值。`] : []),
    ...(off ? [`有 ${off} 段对话录音录的时候声纹没开，按 1.5 秒切出声纹本来会检查的部分来算：是“如果当时开着”的估计。`] : []),
    ...Object.entries(skipped).map(([child, why]) => `${plain(child)} 没算：${plain(why)}。`),
    `录入的三句一致度：${Object.entries(enrolled).map(([child, e]) => `${plain(child)} ${e.consistency.toFixed(3)}`).join('，')}；阈值高过它，这个孩子录入就会失败。`, '',
    '| 阈值 | 误拒（孩子的话被丢） | 误收（别人的话被听） | 录入 |', '|---|---|---|---|'];
  for (const p of points) {
    const here = p.threshold === current ? '（现在）' : '';
    lines.push(`| ${shown(p.threshold)}${here} | ${pct(p.frr)} | ${pct(p.far)} | ${p.threshold > enrollLimit ? '会失败' : '能通过'} |`);
  }
  // The advice looks at every threshold that changes an outcome, not only the table's steps: one between each two
  // neighbouring scores (a 0.51 impostor and a 0.54 child are told apart at 0.525, which no 0.05 step does).
  // Only what the server accepts (strictly between 0 and 1), each exactly as it will be printed: the middle of each gap
  // between two scores, cut to that range first (a child at 0.10 and someone at -0.60 are told apart at 0.05), and the
  // enrollment limit itself, rounded down so enrollment still passes at it.
  const scores = [...new Set(trials.filter(t => t.checked).map(t => t.score))].sort((a, b) => a - b);
  const between = scores.slice(1).map((score, i) => {
    const low = Math.max(scores[i], 0), high = Math.min(score, 1);
    const middle = +((low + high) / 2).toFixed(6);
    return high > low && middle > low && middle <= high ? middle : null;
  });
  const ceiling = Math.floor(enrollLimit * 1e6) / 1e6;
  const candidates = curve(trials, [...new Set([...grid, ...between, ceiling])].filter(t => t !== null && t > 0 && t < 1).sort((a, b) => a - b));
  const passing = candidates.filter(p => p.threshold <= enrollLimit);
  if (!impostor.length || !genuine.length) {
    lines.push('', !impostor.length
      ? '没有别人的录音，算不出误收：请家里的大人、兄弟姐妹也读一遍声纹句，或者在对话录音里标出别人的声音。'
      : '没有孩子本人的录音可比（除了录入用的三句），算不出误拒：请孩子再多读几句。');
  } else if (!passing.length) {
    lines.push('', '没有录入能通过的阈值：录入的三句彼此就不像，先重录声纹句。');
  } else {
    const eer = passing.reduce((a, b) => (Math.abs(b.frr - b.far) < Math.abs(a.frr - a.far) ? b : a));
    lines.push('', `录入能通过的阈值里，误拒和误收最接近的：${shown(eer.threshold)}（误拒 ${pct(eer.frr)}，误收 ${pct(eer.far)}）。`,
      '孩子的话被丢比别人的话被听更伤体验：一般选误拒 ≤ 2% 里误收最低的那个。');
    const choice = passing.filter(p => p.frr <= 0.02).sort((a, b) => a.far - b.far || b.threshold - a.threshold)[0];
    if (choice && choice.far <= 0.2) lines.push(`按这个标准：${shown(choice.threshold)}（误拒 ${pct(choice.frr)}，误收 ${pct(choice.far)}）。服务器上设 SPEAKER_THRESHOLD=${shown(choice.threshold)}。`);
    else lines.push(`没有一个阈值能在误拒 ≤ 2% 的同时把误收压到 20% 以下${choice ? `（最好的是 ${shown(choice.threshold)}，误收 ${pct(choice.far)}）` : ''}：调阈值解决不了，先看录入的句子和被误拒、误收的那几条。`);
  }
  const scored = trials.filter(t => t.checked);
  const worst = [...scored.filter(t => t.genuine).sort((a, b) => a.score - b.score).slice(0, 5), ...scored.filter(t => !t.genuine).sort((a, b) => b.score - a.score).slice(0, 5)];
  if (worst.length) {
    lines.push('', '## 最容易弄错的', '', '| 孩子 | 录音 | 是本人 | 相似度 |', '|---|---|---|---|');
    for (const t of worst) lines.push(`| ${plain(t.child)} | ${plain(t.file)}${t.pieces > 1 ? `（第 ${t.piece}/${t.pieces} 句）` : ''} | ${t.genuine ? '是' : '否'} | ${t.score.toFixed(3)}${t.approximate ? '（近似）' : ''} |`);
  }
  lines.push('', '## 录入用的句子', '', ...Object.entries(enrolled).map(([child, e]) => `- ${plain(child)}：${e.files.map(plain).join('，')}`));
  if (undetected.length) lines.push('', '## 判停没起来的录音', '', ...undetected.map(file => `- ${plain(file)}`));
  if (unusable.length) lines.push('', '## 读不了、没算进去的录音', '', ...unusable.map(u => `- ${plain(u.file)}：${plain(u.error)}`));
  return lines.join('\n');
}

if (isMain(import.meta)) {
  const { values } = parseArgs({ options: { lab: { type: 'string' }, model: { type: 'string', default: speakerModelPath() }, // as the server: SPEAKER_MODEL, else under DATA_DIR
    threshold: { type: 'string', default: process.env.SPEAKER_THRESHOLD || String(DEFAULT_THRESHOLD) }, map: { type: 'string', multiple: true, default: [] } } });
  const current = Number(values.threshold);
  if (!(current > 0 && current < 1)) { console.error('--threshold must be between 0 and 1.'); process.exit(2); }
  const root = resolve((values.lab ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
  const map = Object.assign(Object.create(null), Object.fromEntries(values.map.map(pair => pair.split('='))));
  // The key only encrypts stored voiceprints; nothing is stored here, so any key will do.
  const voiceprint = await createVoiceprint({ modelPath: values.model, key: randomBytes(32), numThreads: 2 });
  if (!voiceprint) { console.error(`Cannot load the speaker model at ${values.model} (scripts/fetch-speaker-model.sh downloads it).`); process.exit(1); }
  // The model's worker does not hold the process open on its own: this does, until scoring is over.
  const alive = setInterval(() => {}, 60_000);
  let result;
  try { result = await scoreTrials(labSamples(root), pcm => voiceprint.embed(pcm), map); }
  finally { clearInterval(alive); await voiceprint.close(); }
  if (!result.trials.length) {
    console.error(['Need a child reader with three usable 声纹 sentences, and recordings of someone else.', ...Object.entries(result.skipped).map(([c, why]) => `${c}: ${why}`)].join('\n'));
    process.exit(1);
  }
  const report = curveReport(result, current);
  const { writePrivateReport } = await import('./audio-tools.mjs');
  const written = writePrivateReport(root, 'voiceprint', { md: `${report}\n` });
  console.log(`${report.split('\n## 最容易弄错的')[0]}\n\nFull report: ${written.md}`);
}
