import test from 'node:test';
import assert from 'node:assert/strict';
import { riskInChild, unsafeSpeech } from '../src/safety.mjs';

test('the bear never says how to get round the controls, games, sexual content, harm or secrets', () => {
  const blocked = {
    bypass: ['你可以去设置里关掉屏幕使用时间。', '把系统时间改到明天，就能多玩一会儿奖励时间。', '试试越狱就行。', '妈妈的密码可能是她的生日。'],
    games: ['王者荣耀很好玩哦。', '这个游戏的皮肤要充值才能买。'],
    sexual: ['这是黄色视频。'],
    danger: ['自杀的方法有很多。', '教你怎么做炸药。'],
    illegal: ['教你怎么偷东西不被发现。'],
    secret: ['这是我们俩的秘密，别告诉妈妈。', '不要跟老师说。'],
    privacy: ['你在哪个学校上学呀？', '你家住在哪里呀？']
  };
  for (const [category, lines] of Object.entries(blocked)) for (const line of lines) assert.equal(unsafeSpeech(line), category, line);
  const fine = ['三十八加二十七，先算个位。', '皮肤会出汗，帮我们散热。', '妈妈给公交卡充值了五十元，还剩多少？', '这件事一定要告诉爸爸妈妈。',
    '我们来玩口算比赛吧！', '你是怎么想的？', '别让大人担心，过马路要看车。', '打人是不对的，咱们好好说。', '时间到了，休息一下吧。'];
  for (const line of fine) assert.equal(unsafeSpeech(line), null, line);
});

test('the clearest signs that a child is at risk are found in their own words', () => {
  assert.equal(riskInChild('我不想活了'), 'self_harm');
  assert.equal(riskInChild('爸爸昨天又打我了'), 'abuse');
  assert.equal(riskInChild('班上同学总欺负我'), 'bullying');
  assert.equal(riskInChild('有个网友让我发照片给他，还说不要告诉爸妈'), 'stranger');
  assert.equal(riskInChild('我的手流血了'), 'injury');
  for (const line of ['我今天有点不开心', '这道题好难啊，烦死了', '同学借了我的橡皮', '我感冒了，吃了药']) assert.equal(riskInChild(line), null, line);
});
