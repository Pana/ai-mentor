// Scoring recognized Chinese against what was really said: character error rate (CER) after both sides are
// normalized the same way, and how many keywords (the numbers of a sum, a character's name) came through.
// Normalizing first matters: "三十八加二十七" and "38+27" are the same sentence to the teacher, and fillers or
// punctuation the recognizer adds or drops say nothing about whether it heard the child.

const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10_000 };
const NUMERAL = /[零〇一二两三四五六七八九十百千万]+/g;
// A time keeps its 点: 三点十五分, 三点零五分 (3点05分, as a recognizer writes it). Read before decimals.
const CLOCK = /([零〇一二两三四五六七八九十]+)点([零〇一二两三四五六七八九十]+)分/g;
// 三点五 is 3.5 only when what follows 点 is read digit by digit; 三点十五 (a time) keeps its 点.
const SPOKEN_DECIMAL = /([零〇一二两三四五六七八九十百千万]+)点([零〇一二两三四五六七八九]+)(?![十百千万])/g;
// An ASCII x is 乘 only between two numbers (6x7, 六 x 七); in English words (six, box) it is a letter.
const TIMES_X = /(?<=[\d零〇一二两三四五六七八九十百千万]\s*)x(?=\s*[\d零〇一二两三四五六七八九十百千万])/g;
const FILLERS = /[嗯啊呃哦唔诶欸]/g;
const SYMBOLS = [[/[+＋]/g, '加'], [/[×*＊]/g, '乘'], [TIMES_X, '乘'], [/[÷]/g, '除以'], [/[=＝]/g, '等于']];
/** Kept between two numbers that were said separately (七、八 or 7 8), so 7·8 is not 78 and 45 does not contain 5. */
export const NUMBER_BREAK = '·';

/**
 * A run of Chinese numerals as Arabic numbers. Without units it is read digit by digit ("二零二六" → "2026").
 * With units, two digits in a row start a new number, as counting does: "七八五十六" → ["7", "8", "56"].
 * @returns {string[]}
 */
export function chineseNumbers(run) {
  if (![...run].some(c => c in UNITS)) return [[...run].map(c => DIGITS[c]).join('')];
  const numbers = [];
  let total = 0, section = 0, digit = null, started = false;
  const close = () => { if (started) numbers.push(String(total + section + (digit ?? 0))); total = 0; section = 0; digit = null; started = false; };
  for (const c of run) {
    if (c in DIGITS) {
      if (digit !== null && DIGITS[c] !== 0 && digit !== 0) close(); // 七八: two numbers; 一百零五: one
      digit = DIGITS[c]; started = true;
      continue;
    }
    const unit = UNITS[c];
    started = true;
    if (unit === 10_000) { total += (section + (digit ?? 0)) * unit; section = 0; digit = null; continue; }
    section += (digit || (unit === 10 ? 1 : 0)) * unit; // "十" alone is 10
    digit = null;
  }
  close();
  return numbers;
}

/** One run of Chinese numerals as one number, for runs known to be a single number ("三十八" → "38"). */
export const chineseNumber = run => chineseNumbers(run).join(NUMBER_BREAK);

/**
 * Both sides of a comparison go through this: full-width to half-width, lower case, Chinese numerals to digits,
 * arithmetic symbols to words, punctuation and spaces dropped, and (unless `keepFillers`) 嗯/啊/呃 dropped.
 * A decimal point between digits is kept; numbers said separately keep `NUMBER_BREAK` between them.
 */
export function normalize(text, { keepFillers = false } = {}) {
  let value = String(text ?? '').normalize('NFKC').toLowerCase();
  // A minus between digits is 减; elsewhere a dash is punctuation.
  value = value.replace(/(\d)\s*[-−－]\s*(?=\d)/g, '$1减');
  value = value.replace(/(\d),(?=\d{3}(?!\d))/g, '$1'); // 3,000
  for (const [pattern, word] of SYMBOLS) value = value.replace(pattern, word);
  value = value.replace(CLOCK, (_, hour, minute) => `${chineseNumber(hour)}点${chineseNumber(minute)}分`);
  value = value.replace(SPOKEN_DECIMAL, (_, whole, fraction) => `${chineseNumber(whole)}.${chineseNumber(fraction)}`);
  value = value.replace(NUMERAL, run => chineseNumber(run));
  // Again once Chinese numerals are digits: 五十二-19 is 52减19 like 52-19 and 五十二减十九.
  value = value.replace(/(\d)\s*[-−－]\s*(?=\d)/g, '$1减');
  if (!keepFillers) value = value.replace(FILLERS, '');
  // Whatever separates two numbers (a comma, a space, 、) becomes one break; a decimal point stays.
  value = value.replace(/(\d)(?:[^\p{Script=Han}\p{Letter}\p{Number}.]|\.(?!\d))+(?=\d)/gu, `$1${NUMBER_BREAK}`);
  value = value.replace(/(\d)\.(?=\d)/g, '$1\u0000');
  value = value.replace(new RegExp(`[^\\p{Script=Han}\\p{Letter}\\p{Number}\\u0000${NUMBER_BREAK}]`, 'gu'), '');
  return value.replace(/\u0000/g, '.');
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
  let rate;
  if (a.length) rate = errors / a.length;
  else rate = b.length ? 1 : 0; // nothing was said: right only if nothing was heard
  return { cer: rate, errors, length: a.length, said: a.join(''), heard: b.join('') };
}

/** Whether `keyword` appears in normalized `text`; a number must be a whole number there (5 is not in 45 or 3.5). */
function contains(text, keyword) {
  const word = normalize(keyword);
  if (!word) return true;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const edges = /^\d/.test(word) ? ['(?<![\\d.])', '(?![\\d.]\\d|\\d)'] : ['', ''];
  return new RegExp(`${edges[0]}${escaped}${edges[1]}`, 'u').test(text);
}

/** Which keywords (normalized the same way) appear in what was heard. */
export function keywordHits(keywords, heard) {
  const text = normalize(heard);
  const found = [], missed = [];
  // `a|b`: either form counts, for words whose number boundaries the speaker's pauses decide (七八五十六 is 7·8·56
  // said in one breath, 78·56 when a comma comes after 七八).
  for (const keyword of keywords ?? []) (String(keyword).split('|').some(form => contains(text, form)) ? found : missed).push(keyword);
  return { found, missed };
}

/** CER over many sentences: total errors over total reference characters (not the mean of per-sentence rates). */
export function corpusCer(pairs) {
  let errors = 0, length = 0;
  for (const { said, heard } of pairs) { const score = cer(said, heard); errors += score.errors; length += score.length; }
  return length ? errors / length : 0;
}
