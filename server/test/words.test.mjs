import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createGateway } from '../src/gateway.mjs';
import { createApi } from '../src/api.mjs';
import { BOX_DAYS, artSlug, createWords, defaultSettings, exampleProblems, heardWord, loadArt, loadWords, nextProgress,
  normalizeSettings, planDay } from '../src/words.mjs';
import artVersions from '../src/words-art.json' with { type: 'json' };

const library = loadWords();

test('the library holds the 505 curriculum words plus numbers, months and weekdays, each with an example', () => {
  assert.equal(library.words.filter(w => w.source === 'core').length, 505);
  assert.equal(library.words.length, 562);
  for (const w of library.words) {
    assert.ok(w.zh && w.zh.length <= 12, w.word);
    assert.ok(['picture', 'scene', 'abstract'].includes(w.kind), w.word);
    assert.ok(w.example && w.exampleZh, `${w.word} has no example`);
    assert.equal(w.syllables.replaceAll('·', ''), w.word);
  }
  assert.deepEqual(exampleProblems(library), [], 'examples use only library words');
  assert.equal(library.byWord.get('seven').figure, '7');
  assert.equal(library.byWord.get('third').figure, '3rd');
  assert.equal(library.byWord.get('be').head, 'be (am, is, are)');
});

test('words come easy to hard: by level, short words and everyday things first', () => {
  const levels = library.words.map(w => w.level);
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b), 'the file is in level order');
  assert.deepEqual(library.words.slice(0, 6).map(w => w.word), ['hi', 'OK', 'thank', 'hello', 'sorry', 'goodbye']);
  const at = word => library.words.findIndex(w => w.word === word);
  for (const [easy, hard] of [['one', 'eleven'], ['red', 'yellow'], ['cat', 'tiger'], ['apple', 'vegetable'], ['run', 'answer'],
    ['big', 'difficult'], ['in', 'between'], ['Monday', 'January'], ['I', 'because'], ['one', 'two'], ['ten', 'eleven']]) {
    assert.ok(at(easy) < at(hard), `${easy} before ${hard}`);
  }
  assert.equal(library.byWord.get('cat').level, 1);
  assert.equal(library.byWord.get('because').level, 4);
});

test('settings stay within bounds', () => {
  assert.deepEqual(normalizeSettings({}), defaultSettings);
  assert.deepEqual(normalizeSettings({ newPerDay: 99, reviewCap: 1, startLevel: 9 }), { newPerDay: 20, reviewCap: 10, startLevel: 4 });
  assert.deepEqual(normalizeSettings({ newPerDay: '15', startLevel: '2' }), defaultSettings);
});

test('boxes: right moves up and comes back later, wrong goes back to box 1, box 6 right is mastered', () => {
  let p = nextProgress(null, { mode: 'learn', correct: false, date: '2026-12-15' });
  assert.deepEqual([p.box, p.due, p.status, p.wrong], [1, '2026-12-16', 'learning', 1]);
  p = nextProgress(p, { mode: 'review', correct: true, date: '2026-12-16' });
  assert.deepEqual([p.box, p.due, p.lastReview], [2, `2026-12-${16 + BOX_DAYS[1]}`, '2026-12-16']);
  // A second answer the same day changes nothing but the counts.
  const again = nextProgress(p, { mode: 'review', correct: false, date: '2026-12-16' });
  assert.deepEqual([again.box, again.due, again.wrong], [2, p.due, 2]);
  p = nextProgress(p, { mode: 'review', correct: false, date: '2026-12-18' });
  assert.deepEqual([p.box, p.due], [1, '2026-12-19']);
  p = nextProgress({ ...p, box: 6 }, { mode: 'review', correct: true, date: '2027-01-30' });
  assert.deepEqual([p.status, p.due], ['mastered', null]);
  const killed = nextProgress(null, { mode: 'kill', date: '2026-12-15' });
  assert.deepEqual([killed.status, killed.due, killed.right, killed.wrong], ['killed', null, 0, 0]);
  assert.deepEqual(nextProgress(killed, { mode: 'unkill', date: '2026-12-20' }).due, '2026-12-21');
});

test('the day: due words lowest box first (then oldest, then most missed), capped; always the new words; teaching order', () => {
  const settings = { newPerDay: 3, reviewCap: 2, startLevel: 1 };
  const progress = [
    { word: 'cat', box: 1, due: '2026-12-15', status: 'learning', wrong: 0, firstSeen: '2026-12-14' },
    { word: 'dog', box: 1, due: '2026-12-14', status: 'learning', wrong: 0, firstSeen: '2026-12-13' },
    { word: 'pig', box: 1, due: '2026-12-15', status: 'learning', wrong: 3, firstSeen: '2026-12-14' },
    { word: 'red', box: 2, due: '2026-12-20', status: 'learning', wrong: 0, firstSeen: '2026-12-14' },
    { word: 'hat', box: 4, due: '2026-12-01', status: 'learning', wrong: 0, firstSeen: '2026-11-10' },
    { word: 'sun', box: 6, due: null, status: 'mastered', wrong: 0, firstSeen: '2026-11-01' }];
  const day = planDay({ words: library.words, progress, settings, date: '2026-12-15' });
  // hat is the longest overdue, but in box 4 it keeps; the box-1 words come first.
  assert.deepEqual(day.review, ['dog', 'pig']);
  assert.equal(day.backlog, 4);
  // However many reviews wait, the day's new words stay.
  assert.equal(day.fresh.length, 3);
  const unseen = library.words.filter(w => !progress.some(p => p.word === w.word)).map(w => w.word);
  assert.deepEqual(day.fresh, unseen.slice(0, 3));
  // Starting at level 3: its words first, the earlier levels' after everything else.
  const later3 = planDay({ words: library.words, progress: [], settings: { newPerDay: 20, reviewCap: 20, startLevel: 3 }, date: '2026-12-15' });
  assert.ok(later3.fresh.every(w => library.byWord.get(w).level === 3));
  const all = planDay({ words: library.words, progress: [], settings: { newPerDay: 20, reviewCap: 20, startLevel: 4 }, date: '2026-12-15' });
  assert.equal(library.byWord.get(all.fresh[0]).level, 4);
  assert.deepEqual([day.mastered, day.learning], [1, 5]);
  // Words learned and reviewed today count against today's numbers.
  const later = planDay({ words: library.words, settings, date: '2026-12-15', progress: [
    ...progress.map(p => (p.word === 'dog' ? { ...p, due: '2026-12-17', box: 2, lastReview: '2026-12-15' } : p)),
    { word: day.fresh[0], box: 1, due: '2026-12-16', status: 'learning', wrong: 0, firstSeen: '2026-12-15' }] });
  assert.deepEqual(later.review, ['pig']);
  assert.equal(later.reviewedToday, 1);
  assert.equal(later.learnedToday, 1);
  assert.equal(later.fresh.length, 2);
});

async function setup(t, { tts = null, asr = null, artBase = '' } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'littlebear-words-'));
  const clock = { ms: Date.parse('2026-12-15T18:00:00+08:00') };
  const api = createApi({ dataDir, bootstrapToken: 'parent-bootstrap-token-not-a-secret', now: () => clock.ms });
  const words = createWords({ dataDir, tts, asr, artBase, deviceFor: req => api.deviceFor(req) });
  const server = createGateway({ token: 'device-test-token-not-a-secret-12345', api, words });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(() => { api.close(); rmSync(dataDir, { recursive: true, force: true }); resolve(); }); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const raw = body instanceof Uint8Array;
    if (body !== undefined) headers['Content-Type'] = raw ? 'application/octet-stream' : 'application/json';
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, headers: response.headers, body: isJson ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  }
  const parent = (await call('POST', '/v1/devices/bootstrap', { body: { token: 'parent-bootstrap-token-not-a-secret', deviceId: randomUUID(), name: 'iPhone' } })).body.deviceToken;
  const { code } = (await call('POST', '/v1/devices/pairing-codes', { token: parent, body: {} })).body;
  const child = (await call('POST', '/v1/devices/pair', { body: { code, deviceId: randomUUID(), name: 'iPad' } })).body.deviceToken;
  const childId = randomUUID();
  assert.equal((await call('PUT', `/v1/children/${childId}`, { token: parent, body: { name: '林林', grade: 2 } })).status, 200);
  return { call, parent, child, childId, clock, base };
}

test('a day of words over the API: learn, review the next day, settings, mistake book', async t => {
  const { call, parent, child, childId, clock } = await setup(t);
  assert.equal((await call('GET', `/v1/words/today?childId=${childId}`)).status, 401);
  const first = (await call('GET', `/v1/words/today?childId=${childId}`, { token: child })).body;
  assert.equal(first.date, '2026-12-15');
  assert.deepEqual(first.review, []);
  assert.equal(first.fresh.length, 10);
  const [a, b, c] = first.fresh;
  let reply = await call('POST', '/v1/words/answers', { token: child, body: { childId, word: a, mode: 'learn', correct: true, question: '看图选词', given: a } });
  assert.equal(reply.status, 200);
  assert.deepEqual([reply.body.word.box, reply.body.word.due], [1, '2026-12-16']);
  assert.equal(reply.body.today.fresh.length, 9);
  await call('POST', '/v1/words/answers', { token: child, body: { childId, word: b, mode: 'learn', correct: false, given: 'xx' } });
  // 斩: known already, does not use up a new word.
  reply = await call('POST', '/v1/words/answers', { token: child, body: { childId, word: c, mode: 'kill' } });
  assert.equal(reply.body.word.status, 'killed');
  assert.equal(reply.body.today.fresh.length, 8);
  assert.equal((await call('POST', '/v1/words/answers', { token: child, body: { childId, word: 'zzz', mode: 'learn', correct: true } })).status, 404);
  assert.equal((await call('POST', '/v1/words/answers', { token: child, body: { childId, word: a, mode: 'learn' } })).status, 400);

  clock.ms += 86_400_000;
  const next = (await call('GET', `/v1/words/today?childId=${childId}`, { token: child })).body;
  assert.deepEqual(next.review.sort(), [a, b].sort());
  reply = await call('POST', '/v1/words/answers', { token: child, body: { childId, word: a, mode: 'review', correct: true } });
  assert.deepEqual([reply.body.word.box, reply.body.word.due], [2, '2026-12-18']);
  assert.deepEqual(reply.body.today.review, [b]);

  // Parents set the numbers; a child may not.
  assert.equal((await call('PUT', `/v1/children/${childId}/words/settings`, { token: child, body: { newPerDay: 20, reviewCap: 20, startLevel: 2 } })).status, 403);
  assert.equal((await call('PUT', `/v1/children/${childId}/words/settings`, { token: parent, body: { newPerDay: 99, reviewCap: 20, startLevel: 2 } })).status, 400);
  const set = await call('PUT', `/v1/children/${childId}/words/settings`, { token: parent, body: { newPerDay: 15, reviewCap: 30, startLevel: 2 } });
  assert.deepEqual(set.body.settings, { newPerDay: 15, reviewCap: 30, startLevel: 2 });
  assert.equal(set.body.fresh.length, 15);
  const summary = (await call('GET', `/v1/children/${childId}/words`, { token: parent })).body;
  assert.deepEqual(summary.killed, [c]);
  // 学过的单词: every word met, in teaching order within a day, with how well it is known; the child sees it too.
  assert.deepEqual(summary.learned.map(w => [w.word, w.box, w.status, w.firstSeen]),
    [[a, 2, 'learning', '2026-12-15'], [b, 1, 'learning', '2026-12-15'], [c, 1, 'killed', '2026-12-15']]);
  assert.deepEqual((await call('GET', `/v1/children/${childId}/words`, { token: child })).body.learned.length, 3);
  const practice = (await call('GET', `/v1/children/${childId}/practice`, { token: parent })).body;
  assert.ok(practice.points.some(p => p.point === `单词 ${b}` && p.skill === 'words' && p.subject === 'ENGLISH' && p.weak));
  assert.equal(practice.points.filter(p => p.skill === 'words').length, 2);

  // Deleting the child takes their words with them.
  assert.equal((await call('DELETE', `/v1/children/${childId}`, { token: parent })).status, 200);
  assert.equal((await call('GET', `/v1/words/today?childId=${childId}`, { token: child })).status, 404);
});

test('the page and library are public; audio needs a paired device and is made once', async t => {
  let calls = 0;
  const tts = { voice: 'test|voice', async *synthesize(text) { calls++; yield Buffer.from(`mp3:${text}`); } };
  const { call, child, base } = await setup(t, { tts });
  const page = await fetch(`${base}/words/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /img-src 'self' data:;/);
  const lib = await call('GET', '/v1/words/library');
  assert.equal(lib.body.words.length, 562);
  assert.equal(lib.body.audio, true);
  assert.ok(lib.body.words.every(w => !w.art)); // no WORDS_ART_BASE: emoji only
  assert.equal((await fetch(`${base}/v1/words/library`, { headers: { 'If-None-Match': lib.headers.get('etag') } })).status, 304);
  assert.equal((await call('GET', '/v1/words/audio?w=apple')).status, 401);
  const word = await call('GET', '/v1/words/audio?w=apple', { token: child });
  assert.equal(word.headers.get('content-type'), 'audio/mpeg');
  assert.equal(word.body.toString(), 'mp3:apple');
  const example = await call('GET', '/v1/words/audio?w=apple&part=example', { token: child });
  assert.equal(example.body.toString(), `mp3:${library.byWord.get('apple').example}`);
  await call('GET', '/v1/words/audio?w=apple', { token: child });
  assert.equal(calls, 2);
  assert.equal((await call('GET', '/v1/words/audio?w=nope', { token: child })).status, 404);
  assert.equal((await call('GET', '/v1/words/audio?w=apple&part=zh', { token: child })).status, 404);
});

test('pictures: one file name per word, every listed picture is a curriculum word', () => {
  assert.equal(artSlug('ice cream'), 'ice-cream');
  assert.equal(artSlug("o'clock"), 'oclock');
  assert.equal(artSlug('OK'), 'ok');
  // Only May (the month, drawn) and may (the verb, not drawn) share a file name.
  assert.equal(new Set(library.words.map(w => artSlug(w.word))).size, library.words.length - 1);
  assert.ok(artVersions.May && !artVersions.may);
  for (const word of Object.keys(artVersions)) assert.ok(library.byWord.has(word), word);
  // Words that can be drawn have a picture; numbers past twenty and ordinals show as figures.
  assert.ok(Object.keys(artVersions).length >= 448);
  for (const word of ['apple', 'tiger', 'January', 'run', 'one']) assert.ok(artVersions[word], word);
  // Only an https base (or localhost) is used.
  assert.equal(loadArt(library.words, { base: 'http://example.com/word-art' }).art.size, 0);
  assert.equal(loadArt(library.words).art.size, 0);
  const { art, origin } = loadArt(library.words, { base: 'https://bucket.example.com/word-art/' });
  assert.equal(origin, 'https://bucket.example.com');
  assert.equal(art.get("o'clock"), `https://bucket.example.com/word-art/oclock.webp?v=${artVersions["o'clock"]}`);
});

test('with WORDS_ART_BASE the library gives picture urls and the page may load them', async t => {
  const { call, base } = await setup(t, { artBase: 'https://bucket.example.com/word-art' });
  const page = await fetch(`${base}/words/`);
  assert.match(page.headers.get('content-security-policy'), /img-src 'self' data: https:\/\/bucket\.example\.com;/);
  const words = new Map((await call('GET', '/v1/words/library')).body.words.map(w => [w.word, w]));
  assert.equal(words.get('apple').art, `https://bucket.example.com/word-art/apple.webp?v=${artVersions.apple}`);
  assert.equal(words.get('the').art, undefined);
  const { buildQuestion } = await import('../../web/words/quiz.mjs');
  const q = buildQuestion(words.get('apple'), [...words.values()], { type: 'pick-word' });
  assert.equal(q.prompt.art, words.get('apple').art);
  assert.equal(q.prompt.visual, words.get('apple').emoji);
});

test('说单词: the word heard anywhere in what was recognized, plurals and other spellings too', () => {
  assert.ok(heardWord('red', 'Red. Ok.'));
  assert.ok(heardWord('apple', 'Apples.'));
  assert.ok(heardWord('bus', 'Bus!'));
  assert.ok(!heardWord('bus', 'boss.'));
  assert.ok(!heardWord('cat', 'category'));
  assert.ok(heardWord('ice cream', 'Ice cream.'));
  assert.ok(heardWord('colour', 'Color.'));
  assert.ok(heardWord('Mum', 'mom'));
  assert.ok(heardWord('OK', 'Okay.'));
  assert.ok(heardWord("o'clock", 'Three o’clock.'));
  assert.ok(heardWord('ping-pong', 'Ping pong.'));
  assert.ok(!heardWord('hi', ''));
});

test('说单词 over HTTP: a paired device sends its voice, the server says what it heard and whether it is the word', async t => {
  const said = [];
  const asr = { async transcribe(pcm, options) { said.push({ bytes: pcm.length, ...options }); return { text: said.length === 1 ? 'Cat.' : 'Hat.' }; } };
  const { call, child } = await setup(t, { asr });
  assert.equal((await call('GET', '/v1/words/library')).body.speech, true);
  const voice = new Uint8Array(16_000); // half a second
  assert.equal((await call('POST', '/v1/words/speak?w=cat', { body: voice })).status, 401);
  const right = await call('POST', '/v1/words/speak?w=cat', { token: child, body: voice });
  assert.deepEqual(right.body, { heard: 'Cat.', correct: true });
  assert.equal(said[0].language, 'en-US');
  assert.equal(said[0].bytes, 16_000);
  assert.deepEqual((await call('POST', '/v1/words/speak?w=cat', { token: child, body: voice })).body, { heard: 'Hat.', correct: false });
  assert.equal((await call('POST', '/v1/words/speak?w=nope', { token: child, body: voice })).status, 404);
  assert.equal((await call('POST', '/v1/words/speak?w=cat', { token: child, body: new Uint8Array(100) })).status, 400);
  assert.equal((await call('POST', '/v1/words/speak?w=cat', { token: child, body: new Uint8Array(400_000) })).status, 413);
});

test('without speech synthesis the audio says so', async t => {
  const { call, child } = await setup(t);
  assert.equal((await call('GET', '/v1/words/audio?w=apple', { token: child })).status, 503);
  assert.equal((await call('GET', '/v1/words/library')).body.audio, false);
  assert.equal((await call('GET', '/v1/words/library')).body.speech, false);
  assert.equal((await call('POST', '/v1/words/speak?w=cat', { token: child, body: new Uint8Array(16_000) })).status, 503);
});

test('questions: every word gets three wrong choices that differ from it in word and meaning; one right choice', async () => {
  const { REVIEW_PASSES, buildQuestion, chooseType, distractors, killType, learnPasses, reviewType } = await import('../../web/words/quiz.mjs');
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const word of library.words) {
    const others = distractors(word, library.words, random);
    assert.equal(others.length, 3, word.word);
    assert.equal(new Set(others.map(o => o.zh)).size, 3, word.word);
    for (const o of others) assert.ok(o.zh !== word.zh && o.word.toLowerCase() !== word.word.toLowerCase(), `${word.word} / ${o.word}`);
    for (const type of ['pick-word', 'meaning', 'hear-word', 'listen']) {
      const q = buildQuestion(word, library.words, { type, random });
      assert.equal(q.options.length, 4);
      assert.equal(q.options.filter(o => o.correct).length, 1);
      assert.equal(q.options.find(o => o.correct).label, q.answer);
    }
  }
  const spell = buildQuestion(library.byWord.get('apple'), library.words, { type: 'spell', random });
  assert.equal(spell.options.filter(o => o.correct).length, 1);
  assert.equal(spell.prompt.spelled.replace('_', spell.answer), 'apple');
  // The test after the cards takes turns: see the picture, see the word, hear the word.
  const apple = library.byWord.get('apple');
  assert.deepEqual([0, 1, 2, 3].map(turn => chooseType(apple, { mode: 'learn', turn })), ['pick-word', 'meaning', 'hear-word', 'pick-word']);
  assert.deepEqual([0, 1, 2].map(turn => chooseType(apple, { mode: 'learn', turn, audio: false })), ['pick-word', 'meaning', 'pick-word']);
  // Reviews and new words are tested in passes, one type each: see it, understand it, hear it, say it.
  assert.deepEqual(learnPasses({ audio: true, speech: true }), ['pick-word', 'meaning', 'hear-word', 'say']);
  assert.deepEqual(learnPasses({ audio: false, speech: false }), ['pick-word', 'meaning']);
  // Reviews: two passes, from the picture and from the Chinese; a word with no picture shows its English the first time.
  assert.deepEqual(REVIEW_PASSES, ['pick-word', 'from-zh']);
  assert.equal(reviewType('pick-word', apple), 'pick-word');
  assert.equal(reviewType('pick-word', library.byWord.get('the')), 'meaning');
  assert.equal(reviewType('from-zh', library.byWord.get('the')), 'from-zh');
  const fromZh = buildQuestion(apple, library.words, { type: 'from-zh', random });
  assert.deepEqual([fromZh.prompt, fromZh.answer, fromZh.options.length], [{ text: apple.zh }, 'apple', 4]);
  assert.ok(fromZh.options.every(o => o.en) && fromZh.options.filter(o => o.correct).length === 1);
  // With speech recognition, saying it joins them.
  assert.deepEqual([0, 1, 2, 3].map(turn => chooseType(apple, { mode: 'learn', turn, speech: true })), ['pick-word', 'meaning', 'hear-word', 'say']);
  const say = buildQuestion(apple, library.words, { type: 'say', random });
  assert.equal(say.answer, 'apple');
  assert.deepEqual(say.options, []);
  assert.equal(buildQuestion(library.byWord.get('the'), library.words, { type: 'say', random }).prompt.text, library.byWord.get('the').zh);
  // From box 3 on, also its meaning by ear and spelling (only for words of letters).
  assert.equal(chooseType(apple, { mode: 'review', box: 4, turn: 3 }), 'listen');
  assert.equal(chooseType(apple, { mode: 'review', box: 4, turn: 4 }), 'spell');
  assert.equal(chooseType(library.byWord.get('ice cream'), { mode: 'review', box: 4, turn: 4 }), 'pick-word');
  const hear = buildQuestion(apple, library.words, { type: 'hear-word', random });
  assert.deepEqual(hear.prompt, { audio: true });
  assert.equal(hear.answer, 'apple');
  assert.ok(hear.options.every(o => o.en));
  // Before 斩: not the picture question the card just showed.
  assert.equal(killType(library.byWord.get('apple')), 'spell');
  assert.equal(killType(library.byWord.get('ice cream')), 'listen');
  assert.equal(killType(library.byWord.get('ice cream'), { audio: false }), 'meaning');
});

test('a 斩 word can be taken back: it starts over in box 1 and comes back tomorrow', async t => {
  const { call, parent, child, childId } = await setup(t);
  await call('POST', '/v1/words/answers', { token: child, body: { childId, word: 'apple', mode: 'kill' } });
  let summary = (await call('GET', `/v1/children/${childId}/words`, { token: parent })).body;
  assert.deepEqual(summary.killed, ['apple']);
  const back = (await call('POST', '/v1/words/answers', { token: parent, body: { childId, word: 'apple', mode: 'unkill' } })).body;
  assert.equal(back.word.status, 'learning');
  assert.equal(back.word.box, 1);
  assert.equal(back.word.due, '2026-12-16');
  summary = (await call('GET', `/v1/children/${childId}/words`, { token: parent })).body;
  assert.deepEqual(summary.killed, []);
});
