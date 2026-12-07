import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer, normalizeAsk, pointState, verdictText } from '../src/skills/index.mjs';
import timesTable from '../src/skills/times-table.mjs';
import { Board, normalizeSegment } from '../src/board.mjs';

test('times table: asks are validated, answers are read from speech', () => {
  assert.deepEqual(normalizeAsk({ skill: 'times_table', a: 7, b: 3 }), { skill: 'times_table', a: 3, b: 7 });
  for (const bad of [{ skill: 'times_table', a: 0, b: 3 }, { skill: 'times_table', a: 10, b: 3 }, { skill: 'nope', a: 3, b: 7 }, null, 'x'])
    assert.equal(normalizeAsk(bad), null, JSON.stringify(bad));
  const ask = normalizeAsk({ skill: 'times_table', a: 3, b: 7 });
  const read = text => { const r = checkAnswer(ask, text); return r.answered ? [r.correct, r.given] : null; };
  assert.deepEqual(read('三七二十一'), [true, '21']);
  assert.deepEqual(read('二十一'), [true, '21']);
  assert.deepEqual(read('3乘7等于21'), [true, '21']);
  assert.deepEqual(read('我觉得是二十四吧'), [false, '24']);
  assert.deepEqual(read('我不知道'), [false, '']);
  assert.equal(read('等一下'), null, '“一” in 等一下 is not an answer');
  assert.equal(read('让我想一想'), null);
  assert.equal(read('嗯'), null);
  const result = checkAnswer(ask, '二十四');
  assert.equal(result.point, '乘法口诀 3×7');
  assert.equal(result.subject, 'MATH');
  const wrong = verdictText(result);
  assert.match(wrong, /不对/);
  assert.match(wrong, /不要说出得数/);
  assert.match(verdictText(checkAnswer(ask, '21')), /答对了/);
});

test('times table: weak means a wrong answer among the latest three; marks come from records', () => {
  assert.equal(pointState([]), null);
  assert.equal(pointState([{ correct: true }, { correct: true }, { correct: true }, { correct: false }]), 'ok');
  assert.equal(pointState([{ correct: true }, { correct: false }]), 'weak');
  const byPoint = new Map([['乘法口诀 3×7', [{ correct: false }]], ['乘法口诀 2×2', [{ correct: true }]], ['别的', [{ correct: true }]]]);
  assert.deepEqual(timesTable.marks(byPoint), { '3x7': 'weak', '2x2': 'ok' });
});

test('board: a times table is validated, its marks come from the server, and a segment keeps its ask', () => {
  const board = new Board({ decorate: el => (el.type === 'times_table' ? { ...el, marks: { '3x7': 'weak' } } : el) });
  const segment = normalizeSegment({ speech: '三七？', await: true, ask: { skill: 'times_table', a: 7, b: 3 },
    board: [{ op: 'add', el: { id: 'm1', type: 'times_table', focus: '7x3', marks: { '2x2': 'ok' } } }] }, board);
  assert.deepEqual(segment.board[0].el, { id: 'm1', type: 'times_table', focus: '3x7', reveal: false, marks: { '3x7': 'weak' } });
  assert.deepEqual(segment.ask, { skill: 'times_table', a: 3, b: 7 });
  assert.equal(JSON.stringify(segment).includes('ask'), false, 'the client is not sent the ask');
  assert.equal(normalizeSegment({ speech: '三七二十一。', ask: { skill: 'times_table', a: 3, b: 7 } }, board).ask, null, 'only a question that waits');
  assert.equal(board.apply({ op: 'add', el: { id: 'm2', type: 'times_table', focus: '10x3' } }), null);
});

test('mental math: sums are validated and written plainly', () => {
  const q = raw => normalizeAsk({ skill: 'mental_math', q: raw })?.q ?? null;
  assert.equal(q('38+27'), '38+27');
  assert.equal(q('38 + 27 = ?'), '38+27');
  assert.equal(q('三十八加二十七'), '38+27');
  assert.equal(q('6x7'), '6×7');
  assert.equal(q('17÷5'), '17÷5', 'a plain division may leave a remainder');
  assert.equal(q('（8-3）×4'), '(8-3)×4');
  assert.equal(q('3×4+5'), '3×4+5');
  for (const bad of ['27-38', '17÷5+1', '5÷0', '38', '1+2+3+4+5', '12345+1', '3.5+1', '08+1', 'abc', '(3+4', '3++4', '', null, 7])
    assert.equal(q(bad), null, JSON.stringify(bad));
});

test('mental math: answers are worked out by the program, remainders included', () => {
  const read = (sum, text) => { const r = checkAnswer(normalizeAsk({ skill: 'mental_math', q: sum }), text); return r.answered ? [r.correct, r.given] : null; };
  assert.deepEqual(read('38+27', '六十五'), [true, '65']);
  assert.deepEqual(read('38+27', '三十八加二十七等于六十五'), [true, '65'], 'the whole sum said back');
  assert.deepEqual(read('38+27', '五十五吧'), [false, '55']);
  assert.deepEqual(read('38+27', '我不会'), [false, '']);
  assert.equal(read('38+27', '等一下，我想一想'), null);
  assert.deepEqual(read('(8-3)×4', '二十'), [true, '20']);
  assert.deepEqual(read('3×4+5', '17'), [true, '17']);
  assert.deepEqual(read('17÷5', '三余二'), [true, '3余2']);
  assert.deepEqual(read('17÷5', '十七除以五等于三余二'), [true, '3余2']);
  assert.deepEqual(read('17÷5', '商是三，余数是二'), [true, '3余2']);
  assert.deepEqual(read('17÷5', '三鱼二'), [true, '3余2'], 'speech recognition hears 余 as 鱼');
  assert.deepEqual(read('17÷5', '三'), [false, '3'], 'the remainder is part of the answer');
  assert.deepEqual(read('20÷4', '五'), [true, '5']);
  const result = checkAnswer(normalizeAsk({ skill: 'mental_math', q: '17÷5' }), '三余一');
  assert.equal(result.expected, '3余2');
  assert.equal(result.skill, 'mental_math');
  assert.match(verdictText(result, { asked: 3, right: 2 }), /不对，正确得数是 3余2。不要说出得数.*这次口算答了 3 题，对了 2 题/);
});

test('mental math: each sum is filed under its kind; single-digit products under the times table', () => {
  const point = sum => checkAnswer(normalizeAsk({ skill: 'mental_math', q: sum }), '1').point;
  assert.equal(point('3+4'), '口算 10以内加法');
  assert.equal(point('8+7'), '口算 20以内加法（进位）');
  assert.equal(point('12+5'), '口算 20以内加法（不进位）');
  assert.equal(point('38+27'), '口算 100以内加法（进位）');
  assert.equal(point('32+45'), '口算 100以内加法（不进位）');
  assert.equal(point('52-27'), '口算 100以内减法（退位）');
  assert.equal(point('15-8'), '口算 20以内减法（退位）');
  assert.equal(point('9-4'), '口算 10以内减法');
  assert.equal(point('300+500'), '口算 整十整百数加减');
  assert.equal(point('7×3'), '乘法口诀 3×7');
  assert.equal(point('30×3'), '口算 整十整百数乘一位数');
  assert.equal(point('24×3'), '口算 多位数乘一位数');
  assert.equal(point('21÷3'), '口算 表内除法');
  assert.equal(point('17÷5'), '口算 有余数的除法');
  assert.equal(point('3×4+5'), '口算 先乘除后加减');
  assert.equal(point('(8-3)×4'), '口算 带括号的混合运算');
  assert.equal(point('30+20-15'), '口算 连加连减');
  // The times table lights up from 口算 answers too.
  assert.deepEqual(timesTable.marks(new Map([['乘法口诀 3×7', [{ correct: true, skill: 'mental_math' }]], ['口算 表内除法', [{ correct: false }]]])), { '3x7': 'ok' });
});

test('mental math: a timed round is optional; its first question carries the limit', async () => {
  const { spokenDuration, reminderLeft, reminderSpeech, roundOverText } = await import('../src/skills/round.mjs');
  assert.deepEqual(normalizeAsk({ skill: 'mental_math', q: '38+27' }), { skill: 'mental_math', q: '38+27' }, 'untimed by default');
  assert.deepEqual(normalizeAsk({ skill: 'mental_math', q: '38+27', limit: 180 }), { skill: 'mental_math', q: '38+27', limit: 180 });
  for (const bad of [10, 5000, 90.5, '180']) assert.equal(normalizeAsk({ skill: 'mental_math', q: '38+27', limit: bad }).limit, undefined, String(bad));
  assert.deepEqual([180, 120, 60, 90, 80, 45, 30, 600].map(spokenDuration),
    ['三分钟', '两分钟', '一分钟', '一分半', '一分二十秒', '四十五秒', '三十秒', '十分钟']);
  assert.deepEqual([180, 120, 60, 30, 600].map(reminderLeft), [60, 40, 20, 10, 180], 'about a third left, easy to say');
  assert.equal(reminderSpeech(60), '还有一分钟，加油！');
  const over = roundOverText({ limit: 180, asked: 9, right: 8, unanswered: true });
  assert.match(over, /限时三分钟到了，这一组结束。这一组答了 9 题，对了 8 题，最后一题没来得及答，不算错。不要再出题/);
});
