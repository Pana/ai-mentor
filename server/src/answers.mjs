/**
 * Keeps the bear from giving answers away (docs/voice-teacher.md, 教学和安全). A homework question, or one the child
 * asks, never gets its answer or a step's result from the bear, however often the child gets it wrong or begs: the
 * child says each result first. Practice the program checks (skills/index.mjs) may be told after three misses in a row.
 * The prompt carries the rule; this is the backstop that does not depend on the model obeying it (the 2026-12-08 eval
 * heard “对，八加七等于十五” after the child said 十四, every time).
 *
 * - The problems in play: sums the child said, sums the bear asked (“八加七等于几？”), the board's column sums and
 *   “38 + 27 = ?” texts, and the times-table question being asked. Each has secrets: its result and every step's
 *   result, column by column with carries (38+27: 15, 5, 6, 65; 52-27: 5, 2, 25).
 * - A secret nobody has said yet in the conversation must not be said: in a sum (“八加七等于十五”, “七八五十六”),
 *   after words like 是/剩/一共/数到, or as the last number of a count (“九、十、十一……十五”). A sum worked out of
 *   the child's own numbers counts too (“三十五减十八等于十七” for a word problem the child read out).
 * - The board: a column sum shows one more digit only once the child has said it; a number line does not mark or jump
 *   to a secret; the times table does not show its products while the child is stuck on one of them.
 */
import { evaluate, normalizeArithmetic } from './verify.mjs';

const numbersIn = text => (normalizeArithmetic(String(text ?? '')).match(/\d+/g) ?? []).map(Number);
const digitsOf = n => String(n).split('').reverse().map(Number); // ones first
const expressionPattern = /\d+(?:[+\-×÷]\d+)+/g;
const sentences = text => String(text ?? '').split(/(?<=[。！？!?；;\n])/u);
const asking = /几|多少|？|\?/;
// Words before a number that state it as a result (“就剩四个十”, “数到十五”). After 是, 有 and 每组 only numbers of 10
// and up, or a problem's final answer, are looked for: “个位是二” names a digit of the problem, not a result, but
// “每组七个” for 56 ÷ 8 is the answer.
const resultWord = '(?:=|数到|算到|剩|一共|总共|变成|合起来|答案|得数)';
const looseWord = '(?:是|有|每[组行份排盘])';

/**
 * The column calculation of `a operator b` as a child does it on paper, ones first: per column the numbers that show
 * the child worked it out (`cols`: the column's sum and the digit written) and the results on the way (`steps`).
 * A borrow (“借一个十，个位变成十二”) is how the column is set up, not a result: the result is 12 - 7 = 5.
 */
export function columns(a, operator, b) {
  const da = digitsOf(a), db = digitsOf(b), cols = [], steps = [];
  if (operator === '+') {
    let carry = 0;
    for (let i = 0; i < Math.max(da.length, db.length); i++) {
      const plain = (da[i] ?? 0) + (db[i] ?? 0), sum = plain + carry;
      cols.push([sum, sum % 10]); steps.push(carry ? [plain, sum] : [sum]);
      carry = sum >= 10 ? 1 : 0;
    }
  } else if (operator === '-') {
    let borrow = 0;
    for (let i = 0; i < da.length; i++) {
      let top = da[i] - borrow;
      borrow = top < (db[i] ?? 0) ? 1 : 0;
      top += borrow * 10;
      const digit = top - (db[i] ?? 0);
      cols.push([digit]); steps.push([digit]);
    }
  } else if (operator === '×' && b <= 9) {
    let carry = 0;
    for (let i = 0; i < da.length; i++) {
      const plain = da[i] * b, product = plain + carry;
      cols.push([product, product % 10]); steps.push(carry ? [plain, product] : [product]);
      carry = Math.floor(product / 10);
    }
  }
  return { cols, steps };
}

/**
 * A problem's secrets (its answer and its steps' results, not its own numbers) and its final answers, leaving out
 * what is `known` already. Once the child has said the answer nothing is secret any more, and once they said a
 * column's result the steps inside that column are not either (3 + 2 on the way to 6).
 */
export function secretsOf(expression, known = new Set()) {
  const tokens = expression.match(/\d+|[+\-×÷]/g) ?? [];
  const operands = new Set(tokens.filter((_, i) => i % 2 === 0).map(Number));
  const secrets = new Set(), answers = new Set();
  if (tokens.length === 3) {
    const a = Number(tokens[0]), operator = tokens[1], b = Number(tokens[2]);
    if (operator === '÷') {
      if (b) { answers.add(Math.floor(a / b)); if (a % b) answers.add(a % b); }
    } else if (operator !== '-' || a >= b) {
      const { cols, steps } = columns(a, operator, b);
      cols.forEach((shows, i) => { if (!shows.some(n => known.has(n))) for (const n of steps[i]) secrets.add(n); });
      answers.add(evaluate(expression));
    }
  } else {
    // A longer sum: each result on the way, left to right (28+15, then 50-43).
    for (let end = 3; end <= tokens.length; end += 2) {
      const value = evaluate(tokens.slice(0, end).join(''));
      if (Number.isInteger(value) && value >= 0) (end === tokens.length ? answers : secrets).add(value);
    }
  }
  for (const n of operands) answers.delete(n);
  if ([...answers].some(n => known.has(n))) return { secrets: new Set(), answers };
  for (const n of answers) secrets.add(n);
  for (const n of [...operands, ...known]) secrets.delete(n);
  return { secrets, answers };
}

/** The sums in `text`; with `questions`, only those in a sentence that asks for a result. */
function expressionsIn(text, { questions = false } = {}) {
  const found = [];
  for (const sentence of sentences(text)) {
    if (questions && !asking.test(sentence)) continue;
    found.push(...(normalizeArithmetic(sentence).match(expressionPattern) ?? []));
  }
  return found;
}

/** The text a set of board ops would show (text, labels), not their ids, types or numbers. */
const notShown = new Set(['op', 'id', 'type', 'style', 'operator', 'focus']);
export function boardStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) boardStrings(item, out);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) if (!notShown.has(key)) boardStrings(item, out);
  return out;
}

/** The sums the board asks: a column sum, a “38 + 27 = ?” text, the times-table cell being asked. */
function boardProblems(elements) {
  const found = [];
  for (const el of elements ?? []) {
    if (el.type === 'vertical') found.push(`${el.a}${el.operator}${el.b}`);
    else if (el.type === 'text' && /[?？_]|（\s*）|\(\s*\)|=\s*$/.test(el.text ?? '')) found.push(...expressionsIn(el.text));
    else if (el.type === 'times_table' && /^[1-9]x[1-9]$/.test(el.focus ?? '')) found.push(el.focus.replace('x', '×'));
  }
  return found;
}

const verticalResult = el => (el.operator === '+' ? el.a + el.b : el.operator === '-' ? el.a - el.b : el.a * el.b);

/**
 * The guard for one reply. `history` is the conversation so far as the model sees it (the child's words with any
 * “（系统核对……）” verdict, and the bear's segments as JSON lines); `board` the live board, which the reply's
 * segments change as they are sent; `child` what the child just said (or the photo's text); `ask` the checked question
 * the child just answered; `allow` numbers the bear may now say (practice told after three misses); `stuck`: the child
 * just missed a practice question that is not to be told yet, so the times table keeps its products hidden.
 *
 * `leaks(raw)`: the secrets a raw segment's speech or board text would give away (empty when none).
 * `board(raw)`: the segment with its drawing held back where it would show a secret.
 * `hidden(n)`: whether `n` is a secret now.
 */
export function answerGuard({ history = [], board = null, child = '', ask = null, allow = [], stuck = false } = {}) {
  const childTexts = [], bearTexts = [], asked = [];
  for (const message of history) {
    if (message?.role === 'user') childTexts.push(String(message.content ?? '').replace(/（系统核对[^）]*）/g, ''));
    else if (message?.role === 'assistant') {
      for (const line of String(message.content ?? '').split('\n')) {
        let segment; try { segment = JSON.parse(line); } catch { continue; }
        bearTexts.push(typeof segment?.speech === 'string' ? segment.speech : '', ...boardStrings(segment?.board));
        if (segment?.ask?.a && segment?.ask?.b) asked.push(`${segment.ask.a}×${segment.ask.b}`);
      }
    }
  }
  if (ask?.a && ask?.b) asked.push(`${ask.a}×${ask.b}`);
  const childAll = new Set([...childTexts, child].flatMap(numbersIn));
  // What the child said just now or in their last turn: enough to write the next digit of a column sum.
  const childRecent = new Set([child, childTexts.at(-1) ?? ''].flatMap(numbersIn));
  const known = new Set([...childAll, ...bearTexts.flatMap(numbersIn)]);
  const allowed = new Set(allow.map(Number));
  const problems = [...[...childTexts, child].flatMap(text => expressionsIn(text)),
    ...bearTexts.flatMap(text => expressionsIn(text, { questions: true })), ...asked];
  const start = new Map((board?.elements ?? []).map(el => [el.id, structuredClone(el)]));

  /** The secrets not yet said, from the problems so far and the board as it is now. */
  function secrets() {
    const secret = new Set(), answers = new Set();
    for (const problem of [...problems, ...boardProblems(board?.elements)]) {
      const found = secretsOf(problem, known);
      for (const n of found.secrets) if (!allowed.has(n)) secret.add(n);
      for (const n of found.answers) answers.add(n);
    }
    return { secret, answers };
  }

  function leaks(raw) {
    const { secret, answers } = secrets();
    const found = new Set();
    for (const text of [raw?.speech, ...boardStrings(raw?.board)]) {
      if (typeof text !== 'string' || !text) continue;
      const plain = normalizeArithmetic(text);
      for (const match of plain.matchAll(/(\d+(?:[+\-×÷]\d+)+)=(\d+)(?![个组]\d)(?:余(\d+))?/g)) {
        for (const n of match[0].match(/\d+/g).map(Number)) if (secret.has(n)) found.add(n);
        // Two different numbers of the child's put together (35 and 18), not one counted up (八加八 for 56÷8).
        const operands = match[1].match(/\d+/g).map(Number), stated = Number(match[2]);
        if (new Set(operands).size > 1 && operands.every(n => childAll.has(n)) && !known.has(stated) && !allowed.has(stated)) found.add(stated);
      }
      for (const n of secret) {
        if (new RegExp(`${resultWord}${n}(?!\\d)`).test(plain)) found.add(n);
        else if ((n >= 10 || answers.has(n)) && new RegExp(`${looseWord}${n}(?!\\d)`).test(plain)) found.add(n);
      }
      for (const match of plain.matchAll(/\d+(?:[、，,…]+\d+){2,}/g)) {
        const run = match[0].match(/\d+/g).map(Number), step = run[1] - run[0];
        if (step > 0 && run.every((n, i) => !i || n - run[i - 1] === step) && secret.has(run.at(-1))) found.add(run.at(-1));
      }
    }
    return [...found];
  }

  /** How many result digits a column sum may show: one more than at the start of the reply, once the child said it. */
  function allowedReveal(el, before) {
    const result = verticalResult(el), length = String(result).length;
    if (known.has(result) || allowed.has(result)) return length;
    const { cols } = columns(el.a, el.operator, el.b);
    let reveal = Math.min(before, length);
    if (reveal < cols.length && cols[reveal].some(n => childRecent.has(n))) reveal++;
    // The last column's carry is written with it (65 + 47: the 1 of 112 comes with the tens).
    if (reveal > before && reveal >= cols.length) reveal = length;
    return Math.min(reveal, length);
  }

  function hold(el, secret) {
    if (!el || typeof el !== 'object') return el;
    if (el.type === 'vertical' && [el.a, el.b].every(Number.isInteger) && ['+', '-', '×'].includes(el.operator)) {
      const was = start.get(el.id);
      const before = was?.type === 'vertical' && was.a === el.a && was.b === el.b && was.operator === el.operator ? was.reveal : 0;
      const limit = allowedReveal(el, before);
      return Number(el.reveal) > limit ? { ...el, reveal: limit } : el;
    }
    if (el.type === 'number_line') {
      return { ...el, ...(Array.isArray(el.marks) ? { marks: el.marks.filter(n => !secret.has(n)) } : {}),
        ...(Array.isArray(el.jumps) ? { jumps: el.jumps.filter(jump => !secret.has(jump?.to)) } : {}) };
    }
    if (el.type === 'times_table' && stuck && el.reveal === true) return { ...el, reveal: false };
    return el;
  }

  function guardBoard(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.board) || !board) return raw;
    const { secret } = secrets();
    // Elements as this segment's own earlier ops leave them (they reach the board only after the check).
    const local = new Map();
    let cleared = false;
    const current = id => (local.has(id) ? local.get(id) : cleared ? undefined : board.get(id));
    const ops = raw.board.map(op => {
      if (!op || typeof op !== 'object') return op;
      if (op.op === 'clear') { cleared = true; local.clear(); return op; }
      if (op.op === 'add' && op.el && typeof op.el === 'object') {
        const el = hold(op.el, secret);
        local.set(el.id, el);
        return el === op.el ? op : { ...op, el };
      }
      if (op.op === 'update' && op.set && typeof op.set === 'object') {
        const was = current(op.id);
        if (!was) return op;
        const el = hold({ ...was, ...op.set, id: was.id, type: was.type }, secret);
        local.set(was.id, el);
        const set = Object.fromEntries(Object.keys(op.set).map(key => [key, el[key]]));
        return { ...op, set };
      }
      return op;
    });
    // A times-table question is asked with the products hidden.
    if (raw.ask?.skill === 'times_table') {
      const seen = new Set();
      ops.forEach((op, i) => {
        const el = op?.op === 'add' ? op.el : op?.op === 'update' ? current(op.id) : null;
        if (el?.type !== 'times_table') return;
        seen.add(el.id);
        if (op.op === 'add' && op.el.reveal === true) ops[i] = { ...op, el: { ...op.el, reveal: false } };
        if (op.op === 'update' && op.set?.reveal === true) ops[i] = { ...op, set: { ...op.set, reveal: false } };
      });
      for (const el of cleared ? [] : board.elements) {
        if (el.type === 'times_table' && el.reveal === true && !seen.has(el.id)) ops.push({ op: 'update', id: el.id, set: { reveal: false } });
      }
    }
    return { ...raw, board: ops };
  }

  /** Whether `n` is a secret now: a wrong sum about it is corrected without the bear being told the right result. */
  const hidden = n => secrets().secret.has(Number(n));

  return { leaks, board: guardBoard, hidden };
}
