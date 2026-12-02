/** 乘法口诀: drilling the times table, with a 9×9 table on the board that lights up what the child knows. */
import { normalizeArithmetic } from '../verify.mjs';
import { pointState } from './index.mjs';

const digit = value => (Number.isInteger(value) && value >= 1 && value <= 9 ? value : null);
const pointOf = (a, b) => `乘法口诀 ${a}×${b}`;

export default {
  id: 'times_table',
  subject: 'MATH',
  title: '乘法口诀',
  prompt: `- 乘法口诀（times_table）：孩子要背乘法口诀、练乘法表，或者学情里乘法口诀有薄弱的，就用它。白板放乘法表 {"id":"m1","type":"times_table","focus":"3x7","reveal":false}：focus 是正在问的那一格（小的数在前，不问时为""），reveal:true 显示全部得数（学新口诀、一起背的时候），抽查时 reveal:false，表上只亮孩子已经背会的格子（系统按练习记录标）。
  抽查一次只问一句，如“三七？”或“三乘七等于几？”，这一段 await:true，并带 "ask":{"skill":"times_table","a":3,"b":7}，同时用 update 把 focus 移到这一格。孩子回答后你会收到“（系统核对……）”，以它为准：答对了具体地夸，再问下一句；答错了或说不会，不说出得数，也不替孩子数出、算出提示里的结果：先让孩子自己说前一句口诀（“二七是多少？”），再问“再加一个七呢？”，或者画点子图请孩子自己数，最后再问同一句（还带 ask）。同一句连着错两次，就请孩子看着乘法表，和你一起从这一列的第一句背到这一句（update 设 reveal:true），再设回 reveal:false 重问；不要替孩子一个一个数到最后。优先问学情里薄弱的口诀，背会的偶尔复习。`,

  normalizeAsk(raw) {
    const a = digit(raw?.a), b = digit(raw?.b);
    if (!a || !b) return null;
    return a <= b ? { a, b } : { a: b, b: a };
  },

  check(ask, text) {
    const point = pointOf(ask.a, ask.b), question = `${ask.a}×${ask.b}`, expected = String(ask.a * ask.b);
    // “三七二十一” and “二十一” both read as 21; the last number is the answer (“3乘7等于21”). Words with 一 in them
    // that are not numbers (“等一下”, “想一想”) go first, or they would read as 1.
    const words = text.replace(/[想看等试听]一[想看等试听]|一(下|会儿?|点|个|遍|次|起|样|共|定|直)|第一|唯一/g, ' ');
    const numbers = normalizeArithmetic(words).match(/\d+/g);
    if (!numbers) {
      return /不知道|不会|忘了|想不起|记不住/.test(text)
        ? { answered: true, correct: false, given: '', expected, point, question }
        : { answered: false, point, question, expected };
    }
    const given = String(Number(numbers.at(-1)));
    return { answered: true, correct: given === expected, given, expected, point, question };
  },

  /** The board's marks ("3x7": ok | weak) from the child's records, grouped by point (newest first). */
  marks(byPoint) {
    const marks = {};
    for (const [point, records] of byPoint) {
      const match = /^乘法口诀 ([1-9])×([1-9])$/.exec(point);
      const state = match && pointState(records);
      if (state) marks[`${match[1]}x${match[2]}`] = state;
    }
    return marks;
  }
};
