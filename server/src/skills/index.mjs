/**
 * The voice teacher's plug-in capabilities ("外挂能力", docs/roadmap.md). Each skill brings:
 * - `prompt`: when and how the bear uses it (added to the system prompt);
 * - `normalizeAsk(raw)`: a question the bear asks with it, from a segment's `ask` (`{skill, …}`), or null;
 * - `check(ask, text)`: the child's reply, checked by the program, not by the model, so a wrong answer is never
 *   praised and a right one never corrected. The result goes into the mistake book (`practice_records`) and is
 *   told to the bear before it answers;
 * - `marks(records)` (optional): what the board shows of the child's record (the times table's lit cells).
 * Board elements a skill draws are validated in board.mjs like every other element.
 */
import timesTable from './times-table.mjs';

/** Every skill, in the order their prompts appear. */
export const skills = [timesTable];
/** The skill with this id ("times_table"); also the board element type it draws, if any. Returns null when there is none. */
export const skillById = id => skills.find(skill => skill.id === id) ?? null;

export const skillsPrompt = `外挂能力（下面这些有专门的白板和核对；别的练习照常讲）：\n${skills.map(skill => skill.prompt).join('\n')}`;

/** A segment's `ask`, validated by its skill: `{skill, …}`, or null when it is not a question one of them can check. */
export function normalizeAsk(raw) {
  const skill = skillById(raw?.skill);
  const ask = skill?.normalizeAsk(raw);
  return ask ? { skill: skill.id, ...ask } : null;
}

/**
 * The child's reply to `ask`: `{answered, correct, given, expected, point, question, subject, skill}`; `answered` is
 * false when the reply holds no answer (“等一下”): nothing is recorded then. “不知道” counts as a wrong answer.
 */
export function checkAnswer(ask, text) {
  const skill = skillById(ask?.skill);
  const result = skill?.check(ask, String(text ?? ''));
  return result ? { ...result, skill: skill.id, subject: skill.subject } : null;
}

/** What the bear is told about the check, before it answers. It must not give the right answer away. */
export function verdictText(result) {
  if (!result.answered) return '';
  if (result.correct) return `（系统核对，不是孩子说的：${result.question}，孩子答 ${result.given}，答对了。）`;
  return `（系统核对，不是孩子说的：${result.question}，孩子${result.given ? `答 ${result.given}` : '说不会'}，不对，正确得数是 ${result.expected}。不要说出得数，给提示让孩子再答一次。）`;
}

/**
 * A knowledge point's state from its records, newest first: "weak" when one of the last three was wrong, "ok" when
 * they were all right; null without records.
 */
export function pointState(records) {
  if (!records.length) return null;
  return records.slice(0, 3).some(record => !record.correct) ? 'weak' : 'ok';
}
