import { canRecord, hasVoice, pcm16, play, record } from './mic.mjs';
import { REVIEW_PASSES, buildQuestion, chooseType, killType, learnPasses, reviewType, visualOf } from './quiz.mjs';

// 小熊背单词 web page (docs/words-plan.md): connect the device, pick the child, then today's reviews come first and
// the new words after; each new word is a card and then a question. Progress is kept by the server (/v1/words/*).

const $ = id => document.getElementById(id);
const store = {
  get(key) { try { return localStorage.getItem(`words.${key}`) ?? localStorage.getItem(`teacher.${key}`); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem(`words.${key}`) : localStorage.setItem(`words.${key}`, value); } catch { /* private mode */ } }
};

// ---------- API ----------

class ApiError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }
async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError(0, 'network'); }
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, value.error ?? '');
  return value;
}
const messages = { invalid_code: '配对码不对或已经过期，请家长重新生成。', rate_limited: '试得太多了，等一分钟再试。', invalid_input: '填写的内容不符合要求。' };
const describe = error => messages[error?.code] || (error?.code === 'network' ? '连不上服务器，请检查网络。' : '出了点问题，请再试一次。');

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Inside the apps the page runs in a WebView that hands over the device's credential and the child (as the teacher page).
const host = (() => { try { return window.LittleBearHost?.token?.() ? window.LittleBearHost : null; } catch { return null; } })();
let token = host ? host.token() : store.get('token');
let role = '', children = [], child = null, library = null, byWord = new Map(), day = null, limits = null, killed = [], learned = [];

// ---------- screens ----------

const screens = ['connect', 'home', 'learned', 'card', 'quiz', 'done'];
// Each screen (each card, each question) has its own number: a recording still going when the child moves on is
// dropped, rather than played back or answered on the next screen.
let view = 0, recordingNow = null;
function show(name) {
  view++;
  recordingNow?.stop(); recordingNow = null;
  for (const s of screens) $(`screen-${s}`).hidden = s !== name;
  $('progress').hidden = !['card', 'quiz'].includes(name);
  $('leave').hidden = !(host || ['card', 'quiz'].includes(name));
  $('leave-text').textContent = ['card', 'quiz'].includes(name) ? '休息一下' : '结束';
  window.scrollTo(0, 0);
}
function connectStep(step, error = '') {
  show('connect');
  $('connect-loading').hidden = step !== 'loading';
  $('pair-form').hidden = step !== 'pair';
  $('pick').hidden = step !== 'pick';
  $('connect-error').hidden = !error;
  $('connect-error').textContent = error;
}

// ---------- sound ----------

// One <audio> element, unlocked by the first tap (iOS only lets an element play later if it played inside a tap).
const player = new Audio();
const clips = new Map();
let unlocked = false;
function unlock() {
  if (unlocked) return;
  unlocked = true;
  // 0.1 s of silence, made here: the page's policy allows blob: media only.
  const rate = 8000, samples = 800, data = new DataView(new ArrayBuffer(44 + samples));
  const text = (at, s) => [...s].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); data.setUint32(4, 36 + samples, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, rate, true); data.setUint32(28, rate, true);
  data.setUint16(32, 1, true); data.setUint16(34, 8, true); text(36, 'data'); data.setUint32(40, samples, true);
  for (let i = 0; i < samples; i++) data.setUint8(44 + i, 128);
  player.src = URL.createObjectURL(new Blob([data], { type: 'audio/wav' }));
  player.play().catch(() => {});
}
async function clip(word, part) {
  const key = `${word}|${part}`;
  if (!clips.has(key)) {
    clips.set(key, fetch(`/v1/words/audio?w=${encodeURIComponent(word)}&part=${part}&v=${library.audioVersion}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status))))).then(blob => URL.createObjectURL(blob))
      .catch(error => { clips.delete(key); throw error; }));
  }
  return clips.get(key);
}
/** Says the word (or its example). The server's voice when it has one, else the browser's own, else nothing. */
async function say(entry, part = 'word') {
  const text = part === 'word' ? entry.word : entry.example;
  if (library.audio) {
    try {
      player.src = await clip(entry.word, part);
      await player.play();
      return;
    } catch { /* fall back below */ }
  }
  if ('speechSynthesis' in window) {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US'; u.rate = 0.85;
    speechSynthesis.speak(u);
  }
}
/** Fetches the next few clips ahead, so the sound comes at once. */
// The next few words' sound and picture, so they are there when the card turns.
const preload = list => {
  for (const w of list.slice(0, 3)) {
    if (library?.audio) clip(w, 'word').catch(() => {});
    const art = byWord.get(w)?.art;
    if (art) new Image().src = art;
  }
};

// ---------- start ----------

async function boot() {
  if (!token) return connectStep('pair');
  connectStep('loading');
  try {
    const [me, lib] = await Promise.all([api('GET', '/v1/me'), library ? library : fetch('/v1/words/library').then(r => r.json())]);
    library = lib; byWord = new Map(lib.words.map(w => [w.word, w]));
    role = me.device.role; children = me.children;
  } catch (error) {
    if (error.status === 401) { store.set('token', null); token = null; return connectStep('pair', '这台设备的连接已失效，请重新连接。'); }
    return connectStep('pair', describe(error));
  }
  if (!children.length) return connectStep('pair', '家里还没有添加孩子，请家长先在家长端添加。');
  const given = host && children.find(c => c.id === host.childId?.());
  const remembered = children.find(c => c.id === store.get('child'));
  if (given || remembered || children.length === 1) return choose(given ?? remembered ?? children[0]);
  pick();
}

function pick() {
  $('children').replaceChildren(...children.map(c => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'secondary';
    button.textContent = `${c.name} · ${c.grade} 年级`;
    button.addEventListener('click', () => choose(c));
    return button;
  }));
  connectStep('pick');
}

async function choose(selected) {
  child = selected;
  store.set('child', child.id);
  $('who').textContent = child.name;
  await home();
}

async function home() {
  try {
    const summary = await api('GET', `/v1/children/${child.id}/words`);
    day = summary.today; limits = summary.limits; killed = summary.killed ?? []; learned = summary.learned ?? [];
  } catch (error) { return connectStep('pair', describe(error)); }
  const left = day.review.length + day.fresh.length;
  $('home-title').textContent = left ? `${child.name}，今天的单词` : `${child.name}，今天的单词背完啦`;
  $('count-review').textContent = day.review.length;
  $('count-new').textContent = day.fresh.length;
  const waiting = day.backlog - day.review.length;
  $('home-note').textContent = (!left ? '明天再来，小熊会提醒你复习。'
    : !day.review.length ? '先把新词一个个看一遍，看完一起考。' : !day.fresh.length ? '今天只复习，不学新词。' : '先复习，再学新词。')
    + (left && waiting > 0 ? `还有 ${waiting} 个词排着队，以后接着复习。` : '');
  $('start').hidden = !left;
  const met = day.learning + day.mastered;
  $('stats').replaceChildren(...[['学过', met], ['记牢了', day.mastered], ['斩掉', day.killed], ['一共', day.total]].map(([label, n]) => {
    const div = document.createElement('div');
    div.className = 'stat';
    div.innerHTML = '<strong></strong><span></span>';
    div.firstChild.textContent = n; div.lastChild.textContent = label;
    return div;
  }));
  $('open-learned').hidden = !learned.length;
  $('learned-entry-count').textContent = `${learned.length} 个，点开看看`;
  if (role === 'parent') { fillSettings(); fillKilled(); }
  $('settings').hidden = role !== 'parent';
  $('killed-box').hidden = role !== 'parent' || !killed.length;
  $('switch').hidden = children.length < 2 || !!host;
  show('home');
  preload([...day.review, ...day.fresh]);
}

function fillSettings() {
  const options = (select, { min, max }, step, value) => {
    select.replaceChildren();
    for (let n = min; n <= max; n += step) select.append(new Option(String(n), String(n), false, n === value));
  };
  options($('set-new'), limits.newPerDay, 1, day.settings.newPerDay);
  options($('set-review'), limits.reviewCap, 5, day.settings.reviewCap);
  $('set-level').value = String(day.settings.startLevel);
  $('settings-saved').textContent = '';
}

/** The 斩 words, for a parent to take back one tapped by mistake. */
// ---------- 学过的单词 ----------

// How well a word is known, for the list: 斩掉 / 记牢了 / 还在记 (with its box out of 6 as dots).
const FILTERS = [['all', '全部'], ['learning', '还在记'], ['mastered', '记牢了'], ['killed', '斩掉']];
let learnedFilter = 'all';
const dayLabel = date => {
  if (date === day?.date) return '今天';
  const [, m, d] = date.split('-').map(Number);
  return `${m} 月 ${d} 日`;
};

function showLearned() {
  $('learned-count').textContent = `${learned.length} 个`;
  $('learned-filters').replaceChildren(...FILTERS.map(([key, label]) => {
    const n = key === 'all' ? learned.length : learned.filter(w => w.status === key).length;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'filter'; b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(key === learnedFilter));
    b.textContent = `${label} ${n}`;
    b.disabled = !n && key !== 'all';
    b.onclick = () => { learnedFilter = key; showLearned(); };
    return b;
  }));
  const shown = learned.filter(w => learnedFilter === 'all' || w.status === learnedFilter);
  const days = new Map();
  for (const w of shown) days.set(w.firstSeen, [...(days.get(w.firstSeen) ?? []), w]);
  $('learned-list').replaceChildren(...[...days].map(([date, list]) => {
    const section = document.createElement('section');
    const h = document.createElement('h2');
    h.textContent = `${dayLabel(date)} · ${list.length} 个`;
    const ul = document.createElement('ul');
    ul.className = 'learned-words';
    ul.append(...list.map(learnedRow).filter(Boolean));
    section.append(h, ul);
    return section;
  }));
  show('learned');
}

function learnedRow(progress) {
  const word = byWord.get(progress.word);
  if (!word) return null;
  const li = document.createElement('li');
  const row = document.createElement('button');
  row.type = 'button'; row.className = 'learned-word';
  const pic = document.createElement('span');
  showVisual(pic, word);
  pic.classList.add('thumb');
  pic.hidden = false;
  const text = document.createElement('span');
  text.className = 'learned-text';
  text.innerHTML = '<b lang="en"></b><span></span>';
  text.firstChild.textContent = word.word;
  text.lastChild.textContent = word.zh;
  const tag = document.createElement('span');
  tag.className = `tag ${progress.status}`;
  if (progress.status === 'learning') {
    tag.innerHTML = '<span class="dots"></span><span class="label"></span>';
    tag.firstChild.textContent = '●'.repeat(progress.box) + '○'.repeat(Math.max(0, 6 - progress.box));
    tag.lastChild.textContent = progress.wrong >= 2 ? '常错' : '还在记';
    if (progress.wrong >= 2) tag.classList.add('hard');
  } else tag.textContent = progress.status === 'mastered' ? '记牢了' : '斩掉';
  row.append(pic, text, tag);
  const example = document.createElement('p');
  example.className = 'learned-example'; example.hidden = true;
  example.innerHTML = '<span lang="en"></span><span></span>';
  example.firstChild.textContent = word.example ?? '';
  example.lastChild.textContent = word.exampleZh ?? '';
  // Tap: hear it and see its example; tap the example to hear that.
  row.onclick = () => {
    unlock();
    say(word);
    for (const open of $('learned-list').querySelectorAll('.learned-example:not([hidden])')) if (open !== example) open.hidden = true;
    example.hidden = !word.example || !example.hidden;
  };
  example.onclick = () => say(word, 'example');
  li.append(row, example);
  return li;
}

function fillKilled() {
  $('killed-count').textContent = killed.length ? `${killed.length} 个` : '';
  $('killed-list').replaceChildren(...killed.map(w => {
    const li = document.createElement('li');
    li.innerHTML = '<b lang="en"></b><span></span><button type="button" class="secondary small">恢复</button>';
    li.children[0].textContent = w;
    li.children[1].textContent = byWord.get(w)?.zh ?? '';
    const button = li.children[2];
    button.onclick = async () => {
      button.disabled = true;
      try {
        await api('POST', '/v1/words/answers', { childId: child.id, word: w, mode: 'unkill' });
        await home();
      } catch (error) { button.disabled = false; button.textContent = describe(error); }
    };
    return li;
  }));
}

// ---------- a session ----------

/**
 * Today's steps: first the reviews in two passes (REVIEW_PASSES: 看图选词, 看中文选单词), every review word once a pass;
 * then every new word's card, one after another; then the new words in four passes (learnPasses). Each pass has its own order,
 * so the child recalls the word rather than repeats what was just seen. Words missed today come back once more at the
 * end (not sent again). A word's first answer of the day is what counts (it moves the word's box); later misses are
 * sent too, for the mistake book, and change nothing else (the server keeps only the day's first review). A word 斩 on its card skips its passes (`killedNow`); a missed 斩 question counts as
 * its first answer (`sent`).
 */
let steps = [], at = 0, results = { reviewed: 0, reviewRight: 0, learned: 0, killed: 0 }, again = [], turn = 0;
let killedNow = new Set(), sent = new Set();

function shuffled(list, last = list.at(-1)) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  // Not straight after the word just seen (the last card, or the end of the last pass): that one is still in mind.
  if (out.length > 1 && out[0] === last) [out[0], out[1]] = [out[1], out[0]];
  return out;
}

function startSession() {
  unlock();
  const inPasses = (passes, words, kind, last) => passes.flatMap(type => {
    const order = shuffled(words, last);
    last = order.at(-1);
    return order.map(word => ({ kind, word, type }));
  });
  steps = [...inPasses(REVIEW_PASSES, day.review, 'review', null), ...day.fresh.map(word => ({ kind: 'card', word })),
    ...inPasses(learnPasses({ audio: !!library.audio, speech: speechOn() }), day.fresh, 'learn', day.fresh.at(-1))];
  at = 0; again = []; turn = 0; killedNow = new Set(); sent = new Set();
  results = { reviewed: 0, reviewRight: 0, learned: 0, killed: 0 };
  next();
}

function next() {
  while (at < steps.length && steps[at].kind === 'learn' && killedNow.has(steps[at].word)) at++;
  if (at >= steps.length && again.length) {
    steps.push(...again.map(word => ({ kind: 'again', word })));
    again = [];
  }
  if (at >= steps.length) return finish();
  const step = steps[at++];
  const done = Math.min(at, steps.length);
  $('progress-fill').style.width = `${Math.round(100 * done / steps.length)}%`;
  $('progress-text').textContent = `${done} / ${steps.length}`;
  preload([...new Set(steps.slice(at).map(s => s.word))]);
  if (step.kind === 'card') return card(byWord.get(step.word));
  // Which pass this is: 复习 第 2 遍 / 共 4 遍, 新词 第 1 遍 / 共 4 遍.
  const passes = [...new Set(steps.filter(s => s.kind === step.kind && s.type).map(s => s.type))];
  $('quiz-pass').hidden = !step.type;
  $('quiz-pass').textContent = step.type
    ? `${step.kind === 'review' ? '复习' : '新词'} 第 ${passes.indexOf(step.type) + 1} 遍 / 共 ${passes.length} 遍` : '';
  const word = byWord.get(step.word);
  quiz(word, step.kind, step.kind === 'review' ? reviewType(step.type, word) : step.type);
}

/**
 * Fill `el` with the word's picture, or its emoji or figure when it has none. A picture that fails to load (no network,
 * not uploaded) gives way to the emoji; with nothing to show the box hides and `nothing()` runs (a question then shows
 * the meaning instead).
 */
function showVisual(el, word, art = word.art, nothing = () => {}) {
  const text = visualOf(word);
  const asText = () => {
    el.replaceChildren(text);
    el.className = `visual${!word.emoji && word.figure ? ' figure' : ''}`;
    el.hidden = !text;
    if (!text) nothing();
  };
  if (!art) return asText();
  const img = document.createElement('img');
  img.alt = ''; img.decoding = 'async'; img.draggable = false;
  img.onerror = () => { if (img.isConnected) asText(); };
  img.src = art;
  el.replaceChildren(img);
  el.className = 'visual art';
  el.hidden = false;
}

function card(word) {
  showVisual($('card-visual'), word);
  $('card-word').textContent = word.word;
  $('card-syllables').textContent = word.syllables && word.syllables !== word.word ? word.syllables : '';
  $('card-meaning').textContent = word.zh;
  $('card-example-en').textContent = word.example ?? '';
  $('card-example-zh').textContent = word.exampleZh ?? '';
  $('card-example').hidden = !word.example;
  $('card-say').onclick = () => say(word);
  $('card-example').onclick = () => say(word, 'example');
  // 斩 only after a right answer to a harder question (see quiz and answer), so a tap by mistake does not lose the word.
  $('card-kill').onclick = () => quiz(word, 'kill');
  const lastCard = steps[at]?.kind !== 'card';
  $('card-next').textContent = lastCard ? '都学完了，开始考' : '下一个';
  $('card-next').onclick = () => next();
  show('card');
  readAlong(word);
  say(word);
}

/**
 * One question. `kind`: review, learn (right after the card), again (missed earlier today) or kill (the child said
 * 我早就会了: a harder question, see killType, decides whether the word is 斩 or learned like any other).
 */
function quiz(word, kind, passType) {
  const type = passType ?? (kind === 'kill' ? killType(word, { audio: !!library.audio })
    : chooseType(word, { mode: kind === 'review' ? 'review' : 'learn', box: kind === 'again' ? 3 : 1, turn: turn++, audio: !!library.audio,
      speech: speechOn() }));
  showQuestion(word, kind, buildQuestion(word, library.words, { type: kind === 'again' && type === 'spell' ? 'pick-word' : type }));
}

function showQuestion(word, kind, question) {
  $('quiz-ask').textContent = kind === 'kill' ? `真的会了吗？${question.ask}` : question.ask;
  const prompt = $('quiz-prompt');
  prompt.replaceChildren();
  prompt.className = 'prompt';
  if (question.prompt.art || question.prompt.visual) {
    const v = document.createElement('div');
    prompt.append(v);
    showVisual(v, word, question.prompt.art, () => {
      // The picture did not load and there is no emoji: ask by meaning, as for a word with no picture.
      if (question.type !== 'pick-word' || !v.isConnected) return;
      $('quiz-ask').textContent = '哪个单词是这个意思？';
      const t = document.createElement('div');
      t.className = 'prompt-text';
      t.textContent = word.zh;
      v.replaceWith(t);
    });
  }
  if (question.prompt.spelled) {
    const s = document.createElement('div');
    s.className = 'spelled'; s.lang = 'en';
    s.textContent = question.prompt.spelled;
    prompt.append(s);
  }
  if (question.prompt.text) {
    const t = document.createElement('div');
    t.className = 'prompt-text';
    t.textContent = question.prompt.text;
    prompt.append(t);
  }
  if (question.prompt.word) {
    const t = document.createElement('div');
    t.className = 'prompt-word'; t.lang = 'en';
    t.textContent = question.prompt.word;
    prompt.append(t);
  }
  if (question.prompt.audio) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'sound big-sound'; b.setAttribute('aria-label', '再听一遍');
    b.innerHTML = '<svg aria-hidden="true"><use href="#icon-speaker"/></svg>';
    b.onclick = () => say(word);
    prompt.append(b);
    say(word);
  }
  $('quiz-feedback').textContent = '';
  $('quiz-feedback').className = 'feedback';
  $('quiz-next').hidden = true;
  const options = $('quiz-options');
  options.className = `options${question.type === 'spell' ? ' letters' : ''}`;
  if (question.type === 'say') { show('quiz'); return sayQuestion(word, kind, question); }
  options.replaceChildren(...question.options.map(option => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'option';
    if (option.en) b.lang = 'en';
    b.textContent = option.label;
    b.onclick = () => answer(word, kind, question, option, b);
    return b;
  }));
  show('quiz');
}

function answer(word, kind, question, option, button) {
  for (const b of $('quiz-options').children) b.disabled = true;
  const right = option.correct;
  button.classList.add(right ? 'right' : 'wrong');
  if (!right) [...$('quiz-options').children].find((b, i) => question.options[i].correct)?.classList.add('right');
  settle(word, kind, question, right, String(option.label));
}

// ---------- speaking ----------

// 说单词 needs the server's speech recognition and a microphone the child lets the page use; once either fails, the
// rest of the session asks other questions.
let speechOff = false;
const speechOn = () => !!library?.speech && canRecord() && !speechOff;

/**
 * A 说单词 question: tap the microphone, say the word, tap again (or it stops after 4 s). Two tries, since a child's
 * voice is harder to recognize than an adult's; nothing said does not count as a try. The child can also say it is
 * not a good moment to speak, and gets the picture question instead.
 */
function sayQuestion(word, kind, question) {
  const options = $('quiz-options');
  options.className = 'options speak';
  const mic = document.createElement('button');
  mic.type = 'button'; mic.className = 'mic-button';
  mic.innerHTML = '<svg aria-hidden="true"><use href="#icon-mic"/></svg><span>点一下，开始说</span>';
  const note = document.createElement('p');
  note.className = 'speak-note'; note.setAttribute('role', 'status');
  const skip = document.createElement('button');
  skip.type = 'button'; skip.className = 'link'; skip.textContent = '现在不方便说话';
  options.replaceChildren(mic, note, skip);
  let tries = 0, recording = null, busy = false;
  const here = view, gone = () => view !== here;
  const instead = reason => {
    if (gone()) return;
    if (reason) {
      speechOff = true;
      // The rest of the saying pass goes too.
      steps = [...steps.slice(0, at), ...steps.slice(at).filter(step => step.type !== 'say')];
    }
    showQuestion(word, kind, buildQuestion(word, library.words, { type: 'pick-word' }));
  };
  skip.onclick = () => { recording?.stop(); instead(true); };
  const label = text => { mic.lastChild.textContent = text; };
  async function finishRecording() {
    const handle = recording; recording = null;
    mic.classList.remove('listening'); mic.style.setProperty('--level', 0);
    if (recordingNow === handle) recordingNow = null;
    const take = await handle.stop();
    if (gone()) return;
    if (!hasVoice(take) || take.samples.length < take.rate * 0.3) {
      note.textContent = '没听到声音，靠近一点再说一次。'; label('点一下，开始说'); return;
    }
    busy = true; mic.disabled = true; label('小熊在听……');
    let result;
    try {
      const response = await fetch(`/v1/words/speak?w=${encodeURIComponent(word.word)}`, { method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: pcm16(take) });
      if (!response.ok) throw new Error(String(response.status));
      result = await response.json();
    } catch {
      note.textContent = '小熊这会儿听不了，换一种题。';
      return setTimeout(() => instead(true), 1200);
    } finally { busy = false; mic.disabled = false; }
    if (gone()) return;
    tries++;
    const heard = result.heard ? `我听到的是：${result.heard}` : '没听清你说的。';
    if (result.correct) {
      options.replaceChildren(Object.assign(document.createElement('p'), { className: 'speak-note', textContent: heard }));
      return settle(word, kind, question, true, result.heard);
    }
    if (tries < 2) { note.textContent = `${heard} 再说一次试试。`; label('点一下，再说一次'); return; }
    options.replaceChildren(Object.assign(document.createElement('p'), { className: 'speak-note', textContent: heard }));
    settle(word, kind, question, false, result.heard || '（没听清）');
  }
  mic.onclick = async () => {
    if (busy) return;
    if (recording) return finishRecording();
    player.pause();
    note.textContent = '';
    try {
      recording = await record({ maxMs: 4000, onLevel: v => mic.style.setProperty('--level', v.toFixed(2)),
        onAutoStop: () => { if (recording) finishRecording(); } });
      if (gone()) { recording.stop(); recording = null; return; }
      recordingNow = recording;
    } catch {
      note.textContent = '打不开麦克风，换一种题。';
      return setTimeout(() => instead(true), 1200);
    }
    mic.classList.add('listening'); label('说完点一下');
  };
}

/**
 * 跟读 on the card: tap, read the word after the bear, tap again (or it stops after 3 s); then hear yourself and the
 * bear's voice one after the other. Nothing is scored.
 */
function readAlong(word) {
  const button = $('card-repeat');
  const status = $('card-repeat-status');
  let recording = null, playing = false;
  const here = view, gone = () => view !== here;
  const idle = () => { button.classList.remove('listening'); button.lastChild.textContent = '跟读'; button.style.setProperty('--level', 0); };
  idle(); status.textContent = '';
  button.hidden = !canRecord();
  async function stop() {
    const handle = recording; recording = null;
    if (recordingNow === handle) recordingNow = null;
    idle();
    const take = await handle.stop();
    if (gone()) return;
    if (!hasVoice(take)) { status.textContent = '没听到声音，再点“跟读”试试。'; return; }
    playing = true; button.disabled = true;
    status.textContent = '听听你读的……';
    await play(take);
    if (gone()) { playing = false; button.disabled = false; return; }
    status.textContent = '再听小熊读的……';
    await say(word);
    await new Promise(resolve => { player.onended = resolve; setTimeout(resolve, 2500); });
    player.onended = null;
    status.textContent = '像不像？可以再读一遍。';
    playing = false; button.disabled = false;
  }
  button.onclick = async () => {
    if (playing) return;
    if (recording) return stop();
    player.pause();
    try {
      recording = await record({ maxMs: 3000, onLevel: v => button.style.setProperty('--level', v.toFixed(2)),
        onAutoStop: () => { if (recording) stop(); } });
      if (gone()) { recording.stop(); recording = null; return; }
      recordingNow = recording;
    } catch { status.textContent = '打不开麦克风。请允许这个页面使用麦克风。'; return; }
    button.classList.add('listening'); button.lastChild.textContent = '读完点一下';
    status.textContent = '跟着读一遍……';
  };
}

/** After any question: say how it went, count it, send it (the first time today) and move on. */
function settle(word, kind, question, right, given) {
  const feedback = $('quiz-feedback');
  feedback.className = `feedback ${right ? 'right' : 'wrong'}`;
  feedback.replaceChildren(right ? '答对了！' : '再记一记：');
  if (!right || question.type !== 'pick-word') {
    const line = document.createElement('span');
    line.className = 'reveal';
    line.innerHTML = '<b lang="en"></b> <span></span>';
    line.firstChild.textContent = word.word;
    line.lastChild.textContent = word.zh;
    feedback.append(line);
  }
  say(word);
  if (kind === 'kill') {
    if (right) killedNow.add(word.word);
    if (right) feedback.replaceChildren('真会了，斩！以后不用再背它。');
    else feedback.prepend('还不太熟，先当新词学。');
  }
  if (!right && kind !== 'again' && !again.includes(word.word)) again.push(word.word);
  const first = !sent.has(word.word);
  if (kind === 'review' && first) { results.reviewed++; if (right) results.reviewRight++; }
  const learning = kind === 'learn' || (kind === 'kill' && !right);
  if (learning && first) results.learned++;
  if (kind === 'kill' && right) {
    results.killed++;
    api('POST', '/v1/words/answers', { childId: child.id, word: word.word, mode: 'kill' }).catch(() => {});
  } else if ((kind === 'review' || learning) && (first || !right)) {
    // A missed 斩 question counts as the word's first answer, like the first pass it comes before.
    sent.add(word.word);
    api('POST', '/v1/words/answers', { childId: child.id, word: word.word, mode: kind === 'kill' ? 'learn' : kind, correct: right,
      question: `${question.ask} ${word.word}`.slice(0, 60), given: given.slice(0, 40) }).catch(() => {});
  }
  if (right) setTimeout(next, 1100);
  else $('quiz-next').hidden = false;
}

function finish() {
  const lines = [];
  if (results.reviewed) lines.push(`复习了 ${results.reviewed} 个，答对 ${results.reviewRight} 个`);
  if (results.learned) lines.push(`新学了 ${results.learned} 个单词`);
  if (results.killed) lines.push(`斩掉了 ${results.killed} 个早就会的`);
  $('done-lines').textContent = lines.join('，') + (lines.length ? '。' : '');
  $('done-title').textContent = results.reviewed || results.learned ? '今天的单词背完啦！' : '休息一下';
  show('done');
}

// ---------- events ----------

$('pair-form').addEventListener('submit', async event => {
  event.preventDefault();
  const code = $('pair-code').value.trim();
  if (!/^\d{6}$/.test(code)) return connectStep('pair', '配对码是 6 位数字。');
  const button = event.target.querySelector('button');
  button.disabled = true;
  try {
    const grant = await api('POST', '/v1/devices/pair', { code, deviceId: uuid(), name: '网页 · 背单词' });
    token = grant.deviceToken;
    store.set('token', token);
    event.target.reset();
    await boot();
  } catch (error) { connectStep('pair', describe(error)); }
  finally { button.disabled = false; }
});
$('start').addEventListener('click', startSession);
$('quiz-next').addEventListener('click', () => next());
$('done-home').addEventListener('click', () => home());
$('switch').addEventListener('click', () => { store.set('child', null); pick(); });
$('open-learned').addEventListener('click', () => { learnedFilter = 'all'; showLearned(); });
$('learned-back').addEventListener('click', () => show('home'));
$('leave').addEventListener('click', () => {
  if (!$('screen-card').hidden || !$('screen-quiz').hidden) return finish();
  try { host?.close?.(); } catch { /* not in an app */ }
});
$('settings').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    day = await api('PUT', `/v1/children/${child.id}/words/settings`,
      { newPerDay: Number($('set-new').value), reviewCap: Number($('set-review').value), startLevel: Number($('set-level').value) });
    await home();
    $('settings-saved').textContent = '已保存';
  } catch (error) { $('settings-saved').textContent = describe(error); }
});

boot();
