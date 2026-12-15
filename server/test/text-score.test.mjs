import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cer, chineseNumber, corpusCer, editDistance, keywordHits, normalize } from '../eval/text-score.mjs';

test('text score: Chinese numerals become digits', () => {
  assert.equal(chineseNumber('三十八'), '38');
  assert.equal(chineseNumber('十'), '10');
  assert.equal(chineseNumber('十五'), '15');
  assert.equal(chineseNumber('一百零五'), '105');
  assert.equal(chineseNumber('两千零二十六'), '2026');
  assert.equal(chineseNumber('二零二六'), '2026');
  assert.equal(chineseNumber('三万五千'), '35000');
});

test('text score: both sides normalized the same way', () => {
  assert.equal(normalize('三十八加二十七等于多少？'), normalize('38+27=多少'));
  assert.equal(normalize('35-18'), '35减18');
  assert.equal(normalize('5×6＝30'), '5乘6等于30');
  assert.equal(normalize('嗯，我会了！'), '我会了');
  assert.equal(normalize('嗯，我会了', { keepFillers: true }), '嗯我会了');
  assert.equal(normalize('Apple 苹果'), 'apple苹果');
  assert.equal(normalize('ＡＢＣ'), 'abc');
});

test('text score: character error rate and keywords', () => {
  assert.equal(editDistance([...'abc'], [...'abd']), 1);
  assert.equal(cer('三十八加二十七', '38+27').cer, 0);
  const wrong = cer('燕子的燕', '眼子的眼');
  assert.equal(wrong.errors, 2);
  assert.equal(wrong.cer, 0.5);
  assert.equal(cer('', '').cer, 0);
  assert.equal(cer('', '嗯啊').cer, 0, 'only fillers heard');
  assert.equal(cer('', '你好').cer, 1);
  assert.deepEqual(keywordHits(['38', '二十七'], '三十八加27'), { found: ['38', '二十七'], missed: [] });
  assert.deepEqual(keywordHits(['燕'], '眼子').missed, ['燕']);
  assert.equal(corpusCer([{ said: '一二三四', heard: '1234' }, { said: '我会了', heard: '我不会' }]), 2 / 7);
});
