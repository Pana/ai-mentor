/** Reading a child's spoken answer (from speech recognition) for the skills that check numbers. */
import { normalizeArithmetic } from '../verify.mjs';

// Words with 一 in them that are not numbers (“等一下”, “想一想”) go first, or they would read as 1.
const notNumbers = /[想看等试听]一[想看等试听]|一(下|会儿?|点|个|遍|次|起|样|共|定|直)|第一|唯一/g;

/** The reply with numerals as digits and spoken operators as symbols: “三十八加二十七等于六十五” → "38+27=65". */
export const spokenArithmetic = text => normalizeArithmetic(String(text ?? '').replace(notNumbers, ' '));

/** Every number in the reply, in order: “三十八加二十七等于六十五” → [38, 27, 65]. */
export const spokenNumbers = text => (spokenArithmetic(text).match(/\d+/g) ?? []).map(Number);

/** The child says they do not know (“不知道”, “忘了”): a wrong answer, not silence. */
export const saysDontKnow = text => /不知道|不会|忘了|想不起|记不住|不记得/.test(String(text ?? ''));
