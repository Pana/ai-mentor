/**
 * Phase 4: Speech text preprocessing applied ONLY right before TTS synthesis (never alters captions, whiteboard,
 * arithmetic verification or history).
 *
 * Handles:
 * 1. Stripping TTS 3.0 bracket tags (`[笑]`, `[停顿]`, etc.) when presenting text to captions/safety/TTS 2.0.
 * 2. Converting math symbols, fractions and percentages into natural spoken Chinese (`3/4` -> `四分之三`,
 *    `38 + 27 = 65` -> `38加27等于65`, `5 × 6` -> `5乘6`, `12 ÷ 3` -> `12除以3`).
 * 3. Optional polyphone homophone fallback table for Volcengine TTS when a phrase is known to be misread.
 */

const BRACKET_TAGS = /\[(?:笑|轻笑|开心|温和|温柔|叹气|停顿|慢速|轻声|惊讶|鼓励|呼吸|语气词)[^\]]{0,12}\]/g;

/** Removes inline TTS 3.0 paralinguistic bracket tags so captions and safety/arithmetic checks stay clean. */
export function stripTtsTags(text) {
  return String(text ?? '').replace(BRACKET_TAGS, '').replace(/\s{2,}/g, ' ').trim();
}

const smallDigits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function simpleZhInt(n) {
  const num = Number(n);
  if (!Number.isInteger(num) || num < 0 || num > 99) return String(n);
  if (num < 10) return smallDigits[num];
  const tens = Math.floor(num / 10), ones = num % 10;
  return `${tens === 1 ? '' : smallDigits[tens]}十${ones ? smallDigits[ones] : ''}`;
}

/** Converts arithmetic symbols, simple fractions and percentages into natural spoken Chinese for TTS. */
export function normalizeMathForTts(text) {
  let out = String(text ?? '');
  // Simple fractions like 3/4 or 1/2 (avoiding dates like 2026/12/16)
  out = out.replace(/(?<![\d/])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/g, (_, num, den) => `${simpleZhInt(den)}分之${simpleZhInt(num)}`);
  // Percentages like 25%
  out = out.replace(/(\d+(?:\.\d+)?)\s*%/g, (_, n) => `百分之${n}`);
  // Arithmetic operators between numbers or spaces
  out = out
    .replace(/(\d)\s*[×xX*]\s*(\d)/g, '$1乘$2')
    .replace(/(\d)\s*÷\s*(\d)/g, '$1除以$2')
    .replace(/(\d)\s*\+\s*(\d)/g, '$1加$2')
    .replace(/(\d)\s*[−-]\s*(\d)/g, '$1减$2')
    .replace(/(\d)\s*≠\s*(\d)/g, '$1不等于$2')
    .replace(/(\d)\s*≥\s*(\d)/g, '$1大于等于$2')
    .replace(/(\d)\s*≤\s*(\d)/g, '$1小于等于$2')
    .replace(/(\d)\s*>\s*(\d)/g, '$1大于$2')
    .replace(/(\d)\s*<\s*(\d)/g, '$1小于$2')
    .replace(/([\d一二三四五六七八九十百千万零])\s*=\s*(\d|\?)/g, (_, a, b) => `${a}等于${b === '?' ? '几' : b}`)
    .replace(/×/g, '乘')
    .replace(/÷/g, '除以')
    .replace(/≠/g, '不等于');
  return out;
}

/**
 * Curated elementary polyphone phrases where TTS engines occasionally pick the wrong reading.
 * Each entry documents the expected pinyin and optional spoken fallback for engines lacking SSML/hot_fix.
 */
export const POLYPHONE_CASES = [
  { word: '长大', expectedPinyin: 'zhǎng dà', fallback: '掌大' },
  { word: '长短', expectedPinyin: 'cháng duǎn', fallback: '常短' },
  { word: '还书', expectedPinyin: 'huán shū', fallback: '环书' },
  { word: '还是', expectedPinyin: 'hái shì', fallback: '孩是' },
  { word: '银行', expectedPinyin: 'yín háng', fallback: '银航' },
  { word: '行走', expectedPinyin: 'xíng zǒu', fallback: '形走' },
  { word: '重新', expectedPinyin: 'chóng xīn', fallback: '虫新' },
  { word: '重量', expectedPinyin: 'zhòng liàng', fallback: '众量' },
  { word: '数数', expectedPinyin: 'shǔ shù', fallback: '暑树' },
  { word: '背诵', expectedPinyin: 'bèi sòng', fallback: '倍诵' },
  { word: '朝阳', expectedPinyin: 'zhāo yáng', fallback: '招阳' },
  { word: '音乐', expectedPinyin: 'yīn yuè', fallback: '音月' }
];

/** Applies homophone fallback only when explicitly enabled for a specific misbehaving phrase set. */
export function applyPolyphoneFallback(text, list = POLYPHONE_CASES) {
  let out = String(text ?? '');
  for (const item of list) {
    if (item.word && item.fallback) out = out.replaceAll(item.word, item.fallback);
  }
  return out;
}

/**
 * Prepares `speech` right before sending to TTS.
 * @param {string} speech
 * @param {{ allowTags?: boolean, polyphoneFallback?: boolean }} [options]
 */
export function prepareForTts(speech, { allowTags = false, polyphoneFallback = false } = {}) {
  let out = allowTags ? String(speech ?? '').trim() : stripTtsTags(speech);
  out = normalizeMathForTts(out);
  if (polyphoneFallback) out = applyPolyphoneFallback(out);
  return out;
}
