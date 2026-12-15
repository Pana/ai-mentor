// Scoring recognized Chinese against what was really said: character error rate (CER) after both sides are
// normalized the same way, and how many keywords (the numbers of a sum, a character's name) came through.
// Normalizing first matters: "三十八加二十七" and "38+27" are the same sentence to the teacher, and fillers or
// punctuation the recognizer adds or drops say nothing about whether it heard the child.

const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10_000 };
const NUMERAL = /[零〇一二两三四五六七八九十百千万]+/g;
const FILLERS = /[嗯啊呃哦唔诶欸]/g;
const SYMBOLS = [[/[+＋]/g, '加'], [/[×xX*＊]/g, '乘'], [/[÷]/g, '除以'], [/[=＝]/g, '等于']];

/** A run of Chinese numerals as an Arabic number ("三十八" → "38", "一百零五" → "105", "二零二六" → "2026"). */
export function chineseNumber(run) {
  // Read digit by digit when there is no unit: years, phone-like strings, "一二三".
  if (![...run].some(c => c in UNITS)) return [...run].map(c => DIGITS[c]).join('');
  let total = 0, section = 0, digit = 0;
  for (const c of run) {
    if (c in DIGITS) { digit = DIGITS[c]; continue; }
    const unit = UNITS[c];
    if (unit === 10_000) { total += (section + digit) * unit; section = 0; digit = 0; continue; }
    section += (digit || (unit === 10 ? 1 : 0)) * unit; // "十" alone is 10
    digit = 0;
  }
  return String(total + section + digit);
}

/**
 * Both sides of a comparison go through this: full-width to half-width, lower case, Chinese numerals to digits,
 * arithmetic symbols to words, punctuation and spaces dropped, and (unless `keepFillers`) 嗯/啊/呃 dropped.
 */
export function normalize(text, { keepFillers = false } = {}) {
  let value = String(text ?? '').normalize('NFKC').toLowerCase();
  // A minus between digits is 减; elsewhere a dash is punctuation.
  value = value.replace(/(\d)\s*[-−－]\s*(?=\d)/g, '$1减');
  for (const [pattern, word] of SYMBOLS) value = value.replace(pattern, word);
  value = value.replace(NUMERAL, run => chineseNumber(run));
  if (!keepFillers) value = value.replace(FILLERS, '');
  return value.replace(/[^\p{Script=Han}\p{Letter}\p{Number}]/gu, '');
}

/** Levenshtein distance between two arrays of characters. */
export function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

/**
 * Character error rate of `heard` against `said`, both normalized. 0 is perfect; above 1 is possible when the
 * recognizer adds a lot. An empty reference scores 0 if nothing was heard and 1 otherwise.
 * @returns {{cer: number, errors: number, length: number, said: string, heard: string}}
 */
export function cer(said, heard, options) {
  const a = [...normalize(said, options)], b = [...normalize(heard, options)];
  const errors = editDistance(a, b);
  return { cer: a.length ? errors / a.length : (b.length ? 1 : 0), errors, length: a.length, said: a.join(''), heard: b.join('') };
}

/** Which keywords (normalized the same way) appear in what was heard. */
export function keywordHits(keywords, heard) {
  const text = normalize(heard);
  const found = [], missed = [];
  for (const keyword of keywords ?? []) (text.includes(normalize(keyword)) ? found : missed).push(keyword);
  return { found, missed };
}

/** CER over many sentences: total errors over total reference characters (not the mean of per-sentence rates). */
export function corpusCer(pairs) {
  let errors = 0, length = 0;
  for (const { said, heard } of pairs) { const score = cer(said, heard); errors += score.errors; length += score.length; }
  return length ? errors / length : 0;
}
