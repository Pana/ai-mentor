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
