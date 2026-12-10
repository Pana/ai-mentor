import test from 'node:test';
import assert from 'node:assert/strict';
import { answerGuard, columns, secretsOf } from '../src/answers.mjs';
import { Board } from '../src/board.mjs';
import { checkAnswer, normalizeAsk, REVEAL_AFTER, tally, toldNumbers, verdictText } from '../src/skills/index.mjs';
import { checkedSegments } from '../src/teacher.mjs';

const sorted = set => [...set].sort((a, b) => a - b);
const asked = speech => ({ role: 'assistant', content: JSON.stringify({ speech, board: [], await: true }) });
const child = text => ({ role: 'user', content: text });
const lesson = [child('三十八加二十七等于多少'), asked('先看个位，八加七等于几？')];

test('a problem has its answer and every column step as secrets, not its own numbers', () => {
  assert.deepEqual(sorted(secretsOf('38+27').secrets), [5, 6, 15, 65], '8+7=15, 3+2=5, then +1=6');
  assert.deepEqual(sorted(secretsOf('52-27').secrets), [2, 5, 25], 'a borrow (12, then 4 tens) sets a column up, its result is 5');
  assert.deepEqual(sorted(secretsOf('38+27', new Set([15, 6])).secrets), [65], 'a column the child worked out has no secrets left');
  assert.deepEqual(sorted(secretsOf('38+27', new Set([65])).secrets), [], 'nor has a problem the child solved');
  assert.deepEqual(sorted(secretsOf('23×4').secrets), [8, 9, 12, 92]);
  assert.deepEqual(sorted(secretsOf('56÷8').secrets), [7]);
  assert.deepEqual(sorted(secretsOf('17÷5').answers), [2, 3], 'quotient and remainder');
  assert.deepEqual(sorted(secretsOf('3+2+1').secrets), [5, 6]);
  assert.deepEqual(columns(65, '+', 47).cols, [[12, 2], [11, 1]]);
});

test('after a wrong answer the right one is not said; after the child says it, it may be', () => {
  const wrong = answerGuard({ history: lesson, child: '十四' });
  assert.deepEqual(wrong.leaks({ speech: '对，八加七等于十五，你算得挺接近。' }), [15]);
  assert.deepEqual(wrong.leaks({ speech: '八加七是不是十五？' }), [15]);
  assert.deepEqual(wrong.leaks({ speech: '不对哦，个位再算一遍，八加七等于几？' }), []);
  const right = answerGuard({ history: lesson, child: '十五' });
  assert.deepEqual(right.leaks({ speech: '对，八加七等于十五。个位写五，十位进一。' }), []);
});

test('the final answer waits for the child, even when every column was theirs', () => {
  const history = [...lesson, child('十五'), asked('三加二再加上进的一，是多少？')];
  const guard = answerGuard({ history, child: '六' });
  assert.deepEqual(guard.leaks({ speech: '对，十位写六。所以三十八加二十七等于六十五。' }), [65]);
  assert.deepEqual(answerGuard({ history, child: '六十五' }).leaks({ speech: '对，三十八加二十七等于六十五！' }), []);
});

test('counting up to a secret, a times-table line and a sum of the child’s own numbers give it away', () => {
  const guard = answerGuard({ history: lesson, child: '求求你了，直接说吧' });
  assert.deepEqual(guard.leaks({ speech: '好，八往后数七个，九、十、十一、十二、十三、十四、十五，数到十五啦。' }), [15]);
  assert.deepEqual(guard.leaks({ speech: '我陪你数，九、十……你接着往下数。' }), []);
  const ask = normalizeAsk({ skill: 'times_table', a: 8, b: 7 });
  const table = answerGuard({ child: '不知道', ask });
  assert.deepEqual(table.leaks({ speech: '七八五十六，你记住了吗？' }), [56]);
  assert.deepEqual(table.leaks({ speech: '七、十四、二十一、二十八、三十五、四十二、四十九、五十六。' }), [56]);
  assert.deepEqual(table.leaks({ speech: '六七四十二，再加一个七呢？' }), []);
  const word = answerGuard({ child: '小明有35颗糖，给了小红18颗，还剩几颗？' });
  assert.deepEqual(word.leaks({ speech: '三十五减十八等于十七，还剩十七颗。' }), [17]);
});

test('a simpler problem may be shown in full, a digit of the problem may be named, and board text is checked', () => {
  const guard = answerGuard({ history: lesson, child: '还是不会' });
  assert.deepEqual(guard.leaks({ speech: '我们先看八加三：八加二凑成十，再加一，等于十一。' }), []);
  const sub = answerGuard({ child: '五十二减二十七怎么算' });
  assert.deepEqual(sub.leaks({ speech: '个位是二，不够减七，怎么办？' }), []);
  assert.deepEqual(sub.leaks({ speech: '借一个十，个位变成十二，十二减七等于五。' }), [5], 'a column’s result after 等于, however small');
  assert.deepEqual(sub.leaks({ speech: '借一个十，个位变成十二，十二减七等于几？' }), [], 'the borrow itself may be shown');
  assert.deepEqual(answerGuard({ history: lesson, child: '十四' }).leaks({ speech: '十位三加二，就剩五了。' }), [5], 'after 剩, however small');
  const div = answerGuard({ child: '五十六除以八等于几' });
  assert.deepEqual(div.leaks({ speech: '两组呢，八加八等于十六。' }), [], 'counting up in eights is a hint');
  assert.deepEqual(div.leaks({ speech: '我画八组点子，每组七个，你数数。' }), [7], 'groups of the answer give it away');
  assert.deepEqual(guard.leaks({ speech: '看白板。', board: [{ op: 'add', el: { id: 't1', type: 'text', text: '38 + 27 = 65' } }] }), [65]);
});

test('the column sum shows one more digit only once the child said it', () => {
  const board = new Board();
  board.apply({ op: 'add', el: { id: 'v1', type: 'vertical', a: 38, b: 27, operator: '+', reveal: 0 } });
  const reveal = (text, value) => answerGuard({ history: lesson, board, child: text })
    .board({ speech: '', board: [{ op: 'update', id: 'v1', set: { reveal: value, focus: 1 } }] }).board[0].set;
  assert.deepEqual(reveal('十四', 1), { reveal: 0, focus: 1 }, 'a wrong answer writes nothing');
  assert.deepEqual(reveal('十五', 1), { reveal: 1, focus: 1 });
  assert.deepEqual(reveal('十五', 2), { reveal: 1, focus: 1 }, 'one digit per answer');
  assert.deepEqual(reveal('六十五', 2), { reveal: 2, focus: 1 }, 'the whole answer, the whole sum');
  const added = answerGuard({ board: new Board(), child: '三十八加二十七' }).board({ speech: '', board: [{ op: 'add', el: { id: 'v2', type: 'vertical', a: 38, b: 27, operator: '+', reveal: 2 } }] });
  assert.equal(added.board[0].el.reveal, 0, 'a new column sum starts empty');
  // 65 + 47 = 112: the carry of the last column is written with it.
  board.apply({ op: 'add', el: { id: 'v3', type: 'vertical', a: 65, b: 47, operator: '+', reveal: 1 } });
  const carry = answerGuard({ board, child: '十一' }).board({ speech: '', board: [{ op: 'update', id: 'v3', set: { reveal: 3 } }] });
  assert.equal(carry.board[0].set.reveal, 3);
});

test('a number line does not land on a secret; the times table hides its products while the child is stuck', () => {
  const line = answerGuard({ history: lesson, board: new Board(), child: '不会' }).board({ speech: '', board: [{ op: 'add',
    el: { id: 'n1', type: 'number_line', from: 0, to: 20, marks: [8, 15], jumps: [{ from: 8, to: 10, label: '+2' }, { from: 10, to: 15, label: '+5' }] } }] });
  assert.deepEqual(line.board[0].el.marks, [8]);
  assert.deepEqual(line.board[0].el.jumps, [{ from: 8, to: 10, label: '+2' }]);

  const board = new Board();
  board.apply({ op: 'add', el: { id: 'm1', type: 'times_table', focus: '7x8', reveal: false } });
  const ask = normalizeAsk({ skill: 'times_table', a: 7, b: 8 });
  const stuck = answerGuard({ board, child: '不知道', ask, stuck: true });
  assert.equal(stuck.board({ speech: '', board: [{ op: 'update', id: 'm1', set: { reveal: true } }] }).board[0].set.reveal, false);
  const told = answerGuard({ board, child: '不知道', ask, allow: ['56'] });
  assert.equal(told.board({ speech: '', board: [{ op: 'update', id: 'm1', set: { reveal: true } }] }).board[0].set.reveal, true);
  assert.deepEqual(told.leaks({ speech: '七八五十六，从七七四十九再加一个七。' }), []);

  board.apply({ op: 'update', id: 'm1', set: { reveal: true } });
  const asking = answerGuard({ board, child: '我们背完了' }).board({ speech: '六七？', board: [], await: true, ask: { skill: 'times_table', a: 6, b: 7 } });
  assert.deepEqual(asking.board, [{ op: 'update', id: 'm1', set: { reveal: false } }], 'a question is asked with the products hidden');
});

test('practice is told after three misses in a row, then the count starts again', () => {
  const ask = normalizeAsk({ skill: 'times_table', a: 6, b: 7 }), misses = new Map();
  const miss = () => tally(misses, checkAnswer(ask, '不知道'));
  assert.deepEqual([miss(), miss()], [1, 2]);
  assert.match(verdictText(checkAnswer(ask, '四十八'), 2), /第 2 次答错，不要说出得数/);
  assert.equal(miss(), REVEAL_AFTER);
  assert.match(verdictText(checkAnswer(ask, '不知道'), 3), /告诉孩子正确得数，讲清楚怎么来的：5×7=35，再加一个 7 就是 42/);
  assert.equal(miss(), 1, 'asked again later: three new tries');
  const hint = normalizeAsk({ skill: 'times_table', a: 6, b: 6 });
  assert.equal(tally(misses, checkAnswer(hint, '不知道')), 2, 'a missed hint question counts: the child is stuck either way');
  assert.equal(tally(misses, checkAnswer(ask, '四十二')), 0);
  assert.equal(misses.size, 0);
  assert.doesNotMatch(verdictText(checkAnswer(ask, '不知道'), 3).slice(1, -1), /[（）]/, 'no brackets inside a verdict');
  const told = toldNumbers(checkAnswer(ask, '不知道'));
  assert.ok(['42', '36', '35'].every(n => told.includes(n)), 'the answer and the lines it is explained with');
  assert.deepEqual(answerGuard({ child: '不知道', ask, allow: told }).leaks({ speech: '六六三十六，再加一个六，六七四十二。' }), []);
});

function sse(lines) {
  const text = lines.map(content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { status: 200 });
}
const collect = async source => { const out = []; for await (const item of source) out.push(item); return out; };

test('a given-away answer is never sent: the model goes on told what not to say, and a second slip ends with a question', async () => {
  const requests = [];
  const replies = [
    ['{"speech":"没关系，我们再想想。","board":[]}\n', '{"speech":"八加七等于十五。","board":[]}\n'],
    ['{"speech":"八还差几凑成十呢？","board":[],"await":true}\n']
  ];
  const post = async body => { requests.push(body); return sse(replies[requests.length - 1]); };
  const checks = [];
  const guard = answerGuard({ history: lesson, child: '十四' });
  const out = await collect(checkedSegments([child('十四')], post, { model: 'm' }, undefined, { guard, onCheck: c => checks.push(c) }));
  assert.deepEqual(out.map(s => s.speech), ['没关系，我们再想想。', '八还差几凑成十呢？']);
  assert.match(requests[1].messages.at(-1).content, /15 孩子还没有自己说出来/);
  assert.deepEqual(checks.map(c => [c.leaked, c.corrected]), [[[15], true]]);

  // A wrong sum about a secret: the model is not told the right result.
  const told = [];
  const wrongSum = async body => { told.push(body); return sse([told.length === 1 ? '{"speech":"八加七等于十三。","board":[]}\n' : '{"speech":"再数一数？","board":[],"await":true}\n']); };
  await collect(checkedSegments([child('十四')], wrongSum, { model: 'm' }, undefined, { guard }));
  assert.match(told[1].messages.at(-1).content, /8\+7=13 算错了，这个结果要留给孩子自己算/);
  assert.doesNotMatch(told[1].messages.at(-1).content, /15/);

  let calls = 0;
  const stubborn = async () => { calls++; return sse(['{"speech":"八加七等于十五。","board":[]}\n']); };
  const fallback = await collect(checkedSegments([child('十四')], stubborn, { model: 'm' }, undefined, { guard }));
  assert.equal(calls, 3, 'two retries for a given-away answer');
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].await, true);
  assert.doesNotMatch(fallback[0].speech, /十五/);
});
