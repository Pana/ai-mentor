import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cer, chineseNumber, chineseNumbers, corpusCer, editDistance, keywordHits, normalize } from '../eval/text-score.mjs';

test('text score: Chinese numerals become digits', () => {
  assert.equal(chineseNumber('三十八'), '38');
  assert.equal(chineseNumber('十'), '10');
  assert.equal(chineseNumber('十五'), '15');
  assert.equal(chineseNumber('一百零五'), '105');
  assert.equal(chineseNumber('两千零二十六'), '2026');
  assert.equal(chineseNumber('二零二六'), '2026');
  assert.equal(chineseNumber('三万五千'), '35000');
  // Counting and times tables say several numbers in one breath.
  assert.deepEqual(chineseNumbers('七八五十六'), ['7', '8', '56']);
  assert.deepEqual(chineseNumbers('二十二'), ['22']);
});

test('text score: numbers keep their boundaries and decimal points', () => {
  assert.equal(normalize('七八五十六'), normalize('7、8、56'));
  assert.ok(cer('七八五十六', '56').cer > 0, 'losing 七八 costs');
  assert.equal(normalize('一、二、三、十'), '1·2·3·10');
  assert.equal(normalize('三点五'), '3.5');
  assert.ok(cer('3.5', '35').cer > 0, '3.5 is not 35');
  assert.equal(normalize('现在是三点十五分'), normalize('现在是3点15分'), 'a time keeps its 点');
  assert.equal(normalize('3,000元'), '3000元');
  assert.equal(normalize('38 27'), '38·27');
});

test('text score: both sides normalized the same way', () => {
  assert.equal(normalize('三十八加二十七等于多少？'), normalize('38+27=多少'));
  assert.equal(normalize('35-18'), '35减18');
  assert.equal(normalize('五十二-19'), normalize('五十二减十九'), 'a minus after Chinese numerals too');
  assert.deepEqual(keywordHits(['7·8|78'], '七八，五十六').missed, [], 'either form of a keyword counts');
  assert.deepEqual(keywordHits(['7·8|78'], '七八五十六').missed, []);
  assert.equal(normalize('5×6＝30'), '5乘6等于30');
  assert.equal(normalize('嗯，我会了！'), '我会了');
  assert.equal(normalize('嗯，我会了', { keepFillers: true }), '嗯我会了');
  assert.equal(normalize('Apple 苹果'), 'apple苹果');
  assert.equal(normalize('ＡＢＣ'), 'abc');
  assert.equal(normalize('6x7'), '6乘7');
  assert.equal(normalize('六 X 七'), '6乘7');
  assert.equal(normalize('six box'), 'sixbox', 'an x in an English word is a letter');
  assert.equal(normalize('三点零五分'), normalize('3点05分'), 'a time with a leading-zero minute');
  assert.equal(normalize('三点十五分'), '3点15分');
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
  assert.deepEqual(keywordHits(['45', '5', '9'], '45除以6等于9'), { found: ['45', '9'], missed: ['5'] }, '5 is not inside 45');
  assert.deepEqual(keywordHits(['3', '15'], '现在是3点15分').missed, []);
  assert.equal(corpusCer([{ said: '一二三四', heard: '1234' }, { said: '我会了', heard: '我不会' }]), 2 / 7);
});
