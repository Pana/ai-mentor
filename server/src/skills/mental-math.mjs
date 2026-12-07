/**
 * 口算: the bear says one sum at a time (“三十八加二十七等于几？”), the child answers out loud, and the program works out
 * the answer, so a wrong sum is never praised. Each answer goes into the mistake book under the kind of sum it is
 * (“口算 100以内加法（进位）”), so the bear and the parent see which kinds the child gets wrong. Single-digit
 * multiplication is filed as the times table's own point (“乘法口诀 3×7”), so it lights up that table too.
 * The board uses the ordinary elements (the sum as text; a column calculation or dots when helping).
 */
import { normalizeArithmetic } from '../verify.mjs';
import { saysDontKnow, spokenArithmetic, spokenNumbers } from './answer.mjs';
import { roundLimit } from './round.mjs';

const MAX_NUMBER = 9999, MAX_RESULT = 10_000, MAX_OPERATORS = 3;

/**
 * The sum as tokens, or null when it is not one this skill asks: whole numbers up to 9999, + − × ÷ and brackets,
 * at most three operators. Spoken numerals and operators are read too (“三十八加二十七”).
 */
function tokenize(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = normalizeArithmetic(String(raw).replace(/（/g, '(').replace(/）/g, ')')).replace(/(=|？|\?)+$/u, '');
  if (!text || text.length > 40 || !/^[\d+\-×÷()]+$/.test(text)) return null;
  const tokens = text.match(/\d+|[+\-×÷()]/g);
  if (tokens.some(t => /^\d/.test(t) && (t.length > 1 && t.startsWith('0') || Number(t) > MAX_NUMBER))) return null;
  const operators = tokens.filter(t => '+-×÷'.includes(t)).length;
  return operators >= 1 && operators <= MAX_OPERATORS ? tokens : null;
}

/**
 * Parses tokens into a tree ({op, left, right} or a number), × and ÷ before + and −, left to right, brackets first.
 * Null when the tokens are not a well-formed sum.
 */
function parse(tokens) {
  let at = 0;
  const peek = () => tokens[at];
  function primary() {
    const token = tokens[at++];
    if (token === '(') {
      const inner = sum();
      if (tokens[at++] !== ')') throw new Error('bracket');
      return { bracket: inner };
    }
    if (/^\d+$/.test(token ?? '')) return Number(token);
    throw new Error('token');
  }
  function product() {
    let left = primary();
    while (peek() === '×' || peek() === '÷') { const op = tokens[at++]; left = { op, left, right: primary() }; }
    return left;
  }
  function sum() {
    let left = product();
    while (peek() === '+' || peek() === '-') { const op = tokens[at++]; left = { op, left, right: product() }; }
    return left;
  }
  try {
    const tree = sum();
    return at === tokens.length ? tree : null;
  } catch { return null; }
}

const unwrap = node => (node?.bracket ? unwrap(node.bracket) : node);

/**
 * The tree's value, or null when a step leaves what a primary-school child calculates: a negative number, a
 * division that does not come out exact (`remainderOk` allows one at the top: 有余数的除法), or a number above 10000.
 * Returns {value, remainder?}.
 */
function evaluate(node, remainderOk = false) {
  node = unwrap(node);
  if (typeof node === 'number') return { value: node };
  const left = evaluate(node.left), right = evaluate(node.right);
  if (!left || !right) return null;
  const a = left.value, b = right.value;
  let value, remainder;
  switch (node.op) {
    case '+': value = a + b; break;
    case '-': value = a - b; break;
    case '×': value = a * b; break;
    case '÷':
      if (b === 0) return null;
      value = Math.floor(a / b); remainder = a % b;
      if (remainder && !remainderOk) return null;
      break;
    default: return null;
  }
  if (value < 0 || value > MAX_RESULT) return null;
  return remainder ? { value, remainder } : { value };
}

const write = node => {
  if (typeof node === 'number') return String(node);
  if (node.bracket) return `(${write(node.bracket)})`;
  return `${write(node.left)}${node.op}${write(node.right)}`;
};

/** Does adding a and b carry in any column? Does a − b borrow in any column? */
function carries(a, b) {
  for (let carry = 0; a || b; a = Math.floor(a / 10), b = Math.floor(b / 10)) {
    carry = (a % 10) + (b % 10) + carry >= 10 ? 1 : 0;
    if (carry) return true;
  }
  return false;
}
function borrows(a, b) {
  for (; b; a = Math.floor(a / 10), b = Math.floor(b / 10)) if (a % 10 < b % 10) return true;
  return false;
}
const round = n => n > 0 && n % 10 === 0;
const within = n => (n <= 10 ? '10以内' : n <= 20 ? '20以内' : n <= 100 ? '100以内' : '万以内');

/** The kind of sum, as the mistake book's knowledge point (“口算 100以内加法（进位）”, “乘法口诀 3×7”). */
export function pointOf(tree) {
  const top = unwrap(tree);
  const operators = [];
  let brackets = false;
  (function walk(node) {
    if (node?.bracket) { brackets = true; return walk(node.bracket); }
    if (typeof node === 'number') return;
    operators.push(node.op); walk(node.left); walk(node.right);
  })(tree);
  if (operators.length > 1) {
    if (brackets) return '口算 带括号的混合运算';
    const addSub = operators.some(op => op === '+' || op === '-'), mulDiv = operators.some(op => op === '×' || op === '÷');
    return addSub && mulDiv ? '口算 先乘除后加减' : addSub ? '口算 连加连减' : '口算 连乘连除';
  }
  const a = evaluate(top.left).value, b = evaluate(top.right).value;
  switch (top.op) {
    case '+': {
      const total = a + b;
      if (round(a) && round(b) && total > 20) return '口算 整十整百数加减';
      if (total <= 10) return '口算 10以内加法';
      return `口算 ${within(total)}加法（${carries(a, b) ? '进位' : '不进位'}）`;
    }
    case '-': {
      if (round(a) && round(b) && a > 20) return '口算 整十整百数加减';
      if (a <= 10) return '口算 10以内减法';
      return `口算 ${within(a)}减法（${borrows(a, b) ? '退位' : '不退位'}）`;
    }
    case '×': {
      if (a >= 1 && a <= 9 && b >= 1 && b <= 9) return `乘法口诀 ${Math.min(a, b)}×${Math.max(a, b)}`;
      if (a === 0 || b === 0) return '口算 0的乘法';
      const [small, big] = a <= b ? [a, b] : [b, a];
      if (small <= 9) return round(big) ? '口算 整十整百数乘一位数' : '口算 多位数乘一位数';
      return '口算 两位数乘两位数';
    }
    default: {
      if (a % b) return '口算 有余数的除法';
      if (b <= 9 && a / b <= 9) return '口算 表内除法';
      return b <= 9 ? '口算 除数是一位数的除法' : '口算 除法';
    }
  }
}

/** The answer as the child would say it: "65", or "3余2" for a division with a remainder. */
const answerText = ({ value, remainder }) => (remainder ? `${value}余${remainder}` : String(value));

export default {
  id: 'mental_math',
  subject: 'MATH',
  title: '口算',
  prompt: `- 口算（mental_math）：孩子要练口算、做口算本、说“考考我”“出几道题”，或者学情里有“口算 …”薄弱的，就用它。一次只出一道，speech里用读法问（“三十八加二十七等于几？”），这一段 await:true，并带 "ask":{"skill":"mental_math","q":"38+27"}：q 用数字和 + - × ÷ ( ) 写；只出整数题，中间和结果都不能是负数；除法除不尽就是有余数的除法，问“十七除以五等于几余几？”，孩子要说出商和余数。白板用文字元素写这道题 {"id":"q1","type":"text","text":"38 + 27 = ?","style":"title"}，换下一题时用 update 改 text。
  开始一组口算之前，先定限时还是不限时：孩子自己说了就照办，没说就问一句“这次要不要限时？”。限时是整组限时，不是每道题限时：在限定的时间里能答几道答几道。要限时的话，问孩子想限多长（比如“一分钟、两分钟还是三分钟？”），孩子没主意就按年级和题型提一个（二年级一般两到三分钟），然后清楚地告诉孩子：“限时三分钟，能答几道答几道，时间快到了我会提醒你，准备好了吗？”。孩子说好了再出第一题，第一题的 ask 里加 "limit":秒数（如三分钟是 180，30 到 1200），系统从孩子听完第一题开始计时；后面的题不要再加 limit。剩下大约三分之一时间时系统会自己提醒孩子，你不用说；时间到了你会收到“限时……到了，这一组结束”，这时不再出题，按里面的数总结。限时的时候每道题讲解要更短，答错了给一句提示就接着出下一题，不要停在一道题上。不限时就不加 limit，慢慢来。
  孩子回答后你会收到“（系统核对……）”，以它为准：答对了用一句话具体地夸，马上出下一题（口算要有节奏，不要每题都讲一大段）；答错了或说不会，不说出得数，给一个提示（凑十、拆成整十和一位数、想口诀、列竖式、画点子图），再问同一题（还带 ask）；同一题连着错两次，就在白板上用竖式或点子图一步一步陪孩子算，每一步的结果仍然让孩子自己说。
  按孩子的年级、最近的口算作业和孩子的要求出题：二年级上册主要是100以内加减法（进位、退位）和表内乘法，下册加上表内除法、有余数的除法、混合运算、整百整千数加减；三年级加上多位数乘一位数、除数是一位数的除法。优先出学情里薄弱的那类题，换着数字出，答对的类型隔几题再复习。不限时的一组一般10道，孩子没说停就接着出；做完一组（或孩子说不做了）用系统核对里“这次答了几题、对了几题”具体地总结，说出哪类题还要再练。`,

  normalizeAsk(raw) {
    const tokens = tokenize(raw?.q);
    const tree = tokens && parse(tokens);
    if (!tree) return null;
    const top = unwrap(tree);
    // A remainder is only asked of a plain division (17÷5), not inside a longer sum.
    if (!evaluate(tree, typeof top !== 'number' && top.op === '÷' && typeof unwrap(top.left) === 'number' && typeof unwrap(top.right) === 'number')) return null;
    // 限时 is optional and for the whole round: the first question's `limit` (seconds) starts the clock (round.mjs).
    const limit = roundLimit(raw);
    return limit ? { q: write(tree), limit } : { q: write(tree) };
  },

  check(ask, text) {
    const tree = parse(tokenize(ask.q) ?? []);
    const top = unwrap(tree);
    const result = evaluate(tree, top?.op === '÷');
    if (!result) return null;
    const point = pointOf(tree), question = ask.q, expected = answerText(result);
    const answer = given => ({ answered: true, correct: given === expected, given, expected, point, question });
    const numbers = spokenNumbers(text);
    if (!numbers.length) {
      return saysDontKnow(text) ? answer('') : { answered: false, point, question, expected };
    }
    if (result.remainder) {
      // “三余二”, “商三余数是二”; speech recognition often hears 余 as 鱼 or 于. A bare number has no remainder.
      const withRemainder = [...spokenArithmetic(text).matchAll(/(\d+)\D{0,2}?[余鱼于](?:数)?(?:是|为)?(\d+)/gu)].at(-1);
      if (withRemainder) return answer(`${Number(withRemainder[1])}余${Number(withRemainder[2])}`);
    }
    // The last number is the answer: the child may say the whole sum (“三十八加二十七等于六十五”).
    return answer(String(numbers.at(-1)));
  }
};
