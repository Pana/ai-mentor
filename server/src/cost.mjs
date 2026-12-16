/**
 * Phase 5: Per-turn and per-minute cost estimator for the voice teacher, using 2026 domestic vendor pricing
 * documented in `docs/reports/国内模型选型 2026.md`:
 * - Volcengine Streaming ASR 2.0: 1.0 CNY / hour
 * - Volcengine TTS 2.0/3.0: 3.0 CNY / 10,000 Chinese chars
 * - DeepSeek Flash: $0.15 / 1M input tokens, $0.60 / 1M output tokens (2x during Beijing weekday peak 9-12 & 14-18)
 */

const USD_TO_CNY = 7.2;
const ASR_CNY_PER_MS = 1.0 / 3_600_000;
const TTS_CNY_PER_CHAR = 3.0 / 10_000;
const VISION_CNY_PER_PHOTO = 0.002;
// Conservative Chinese char -> token ratio (~1.2 tokens/char for mixed JSON/Chinese prompts)
const TOKENS_PER_CHAR = 1.2;

/** Whether `date` falls inside DeepSeek's Beijing weekday peak windows (Mon–Fri 09:00–12:00, 14:00–18:00). */
export function isDeepSeekPeak(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', weekday: 'short', hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(p => [p.type, p.value]));
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const hour = Number(parts.hour);
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

/**
 * Estimates one turn's cost in CNY from a timing record.
 * @param {{ speech?: number, prompt?: number, ttsChars?: number, segments?: number, vision?: number }} record
 * @param {{ peak?: boolean }} [options]
 */
export function estimateTurnCostCny(record, { peak = false } = {}) {
  const speechMs = Number(record.speech) > 0 ? Number(record.speech) : 0;
  const promptChars = Number(record.prompt) > 0 ? Number(record.prompt) : 0;
  const ttsChars = Number(record.ttsChars) > 0 ? Number(record.ttsChars) : (Number(record.segments) > 0 ? Number(record.segments) * 28 : 0);
  const outputTokens = Math.max(ttsChars * 1.8, (Number(record.segments) || 0) * 60);
  const mult = peak ? 2 : 1;
  const asr = speechMs * ASR_CNY_PER_MS;
  const llmIn = ((promptChars * TOKENS_PER_CHAR) / 1_000_000) * 0.15 * USD_TO_CNY * mult;
  const llmOut = (outputTokens / 1_000_000) * 0.60 * USD_TO_CNY * mult;
  const tts = ttsChars * TTS_CNY_PER_CHAR;
  const vision = record.vision !== undefined ? VISION_CNY_PER_PHOTO : 0;
  const total = asr + llmIn + llmOut + tts + vision;
  return { asr, llm: llmIn + llmOut, tts, vision, total };
}

/** Summarizes total CNY, per-turn CNY and estimated per-minute CNY (assuming ~3 turns per active minute). */
export function summarizeCosts(records, { peak = false, turnsPerMinute = 3 } = {}) {
  let asr = 0, llm = 0, tts = 0, vision = 0, total = 0;
  for (const r of records) {
    const c = estimateTurnCostCny(r, { peak });
    asr += c.asr; llm += c.llm; tts += c.tts; vision += c.vision; total += c.total;
  }
  const count = records.length;
  const perTurn = count ? total / count : 0;
  return { count, asr, llm, tts, vision, total, perTurn, perMinute: perTurn * turnsPerMinute };
}
