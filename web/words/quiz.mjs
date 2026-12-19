// 小熊背单词: the questions. Plain functions with no page in them, so server/test can check them too.

/** What stands for the word without words: its emoji, or a number's figure ("7", "3rd"). Shown when there is no picture. */
export const visualOf = word => word.emoji || word.figure || '';
/** Whether a question can show the word instead of saying it: a picture (word.art), an emoji or a figure. */
const hasPicture = word => !!(word.art || visualOf(word));

/**
 * Question types:
 * - pick-word: see the picture (or the meaning, when there is no picture), choose the English word;
 * - meaning: see the English word, choose its meaning;
 * - hear-word: hear the word, choose the English word (听音选词);
 * - listen: hear the word, choose its meaning;
 * - spell: one letter is missing, choose it (补字母; only for words a child has seen a few times);
 * - say: see the picture (or the meaning), say the word aloud; speech recognition decides (说单词);
 * - from-zh: see the meaning in Chinese, choose the English word (看中文选单词; reviews).
 */
export const TYPES = ['pick-word', 'meaning', 'hear-word', 'say', 'listen', 'spell', 'from-zh'];
export const ASKS = { 'pick-word': '这是哪个单词？', meaning: '这个单词是什么意思？', 'hear-word': '听一听，是哪个单词？',
  listen: '听一听，是什么意思？', spell: '缺了哪个字母？', say: '用英文说出来',
  'from-zh': '哪个单词是这个意思？' };

const spellable = word => /^[a-z]{3,}$/i.test(word.word);

/**
 * Which type to ask. `turn` counts the day's questions, so types take turns. After the cards (learn) and in early
 * reviews: see the picture / see the word / hear the word, each time choosing between four. Once a word sits in box 3
 * also hearing it for its meaning, and spelling. Without audio the hearing ones drop out; without speech recognition
 * (or a microphone) saying it does.
 */
/**
 * The passes over the day's new words: one question type each, every word once per pass: first recognizing it from the
 * picture, then its meaning, then hearing it, last saying it (2026-12-19, the user's order: see it, understand it,
 * hear it, say it). Without audio there is no hearing pass, without speech recognition no saying pass.
 */
export function learnPasses({ audio = true, speech = false } = {}) {
  return ['pick-word', 'meaning', ...(audio ? ['hear-word'] : []), ...(speech ? ['say'] : [])];
}

/**
 * The passes over the day's reviews: two, a quick check that the word is still there (2026-12-19, the user's choice,
 * so 10 new words a day fit with up to 20 reviews): from the picture, then from the Chinese. A word with no picture
 * would get the Chinese twice, so its first pass shows the English for its meaning instead (reviewType).
 */
export const REVIEW_PASSES = ['pick-word', 'from-zh'];
export const reviewType = (type, word) => (type === 'pick-word' && !hasPicture(word) ? 'meaning' : type);

export function chooseType(word, { mode, box = 1, turn = 0, audio = true, speech = false }) {
  const easy = ['pick-word', 'meaning', ...(audio ? ['hear-word'] : []), ...(speech ? ['say'] : [])];
  const all = [...easy, ...(audio ? ['listen'] : []), ...(spellable(word) ? ['spell'] : [])];
  const pool = mode === 'learn' || box < 3 ? easy : all;
  return pool[turn % pool.length];
}

/**
 * The question a child answers before 斩 (我早就会了): not the picture one the card has just shown, but the word's
 * spelling (补字母) when it has one, else its sound (or, without audio, the written word) to its meaning.
 */
export function killType(word, { audio = true } = {}) {
  if (spellable(word)) return 'spell';
  return audio ? 'listen' : 'meaning';
}

function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Three other words to choose from: same theme first, then the same kind; never one with the same word or meaning. */
export function distractors(word, words, random = Math.random, count = 3) {
  const fits = w => w.word.toLowerCase() !== word.word.toLowerCase() && w.zh !== word.zh;
  const sameTheme = shuffle(words.filter(w => w.theme === word.theme && fits(w)), random);
  const sameKind = shuffle(words.filter(w => w.theme !== word.theme && w.kind === word.kind && fits(w)), random);
  const picked = [];
  for (const w of [...sameTheme, ...sameKind]) {
    if (picked.length >= count) break;
    if (!picked.some(p => p.zh === w.zh || p.word.toLowerCase() === w.word.toLowerCase())) picked.push(w);
  }
  return picked;
}

/**
 * One question about `word`: `{type, ask, prompt: {art?, visual?, text?, audio?}, options: [{label, correct}], answer}`.
 * `art` is the picture's url; `visual` the emoji or figure to show instead when there is none or it does not load.
 * `label` is what the child taps; `answer` is the right label.
 */
export function buildQuestion(word, words, { type, random = Math.random }) {
  if (type === 'spell') {
    const letters = word.word.toLowerCase();
    const at = 1 + Math.floor(random() * (letters.length - 1));
    const missing = letters[at];
    const others = shuffle([...'abcdefghijklmnopqrstuvwxyz'].filter(c => c !== missing), random).slice(0, 3);
    const shown = word.word.slice(0, at) + '_' + word.word.slice(at + 1);
    return { type, ask: ASKS.spell, prompt: { ...(word.art ? { art: word.art } : {}), visual: visualOf(word), text: word.zh, spelled: shown },
      options: shuffle([missing, ...others], random).map(label => ({ label, correct: label === missing })), answer: missing };
  }
  if (type === 'say') {
    const picture = hasPicture(word);
    return { type, ask: picture ? '看图，用英文说出来' : '这个意思，用英文怎么说？',
      prompt: picture ? { ...(word.art ? { art: word.art } : {}), visual: visualOf(word) } : { text: word.zh }, options: [], answer: word.word };
  }
  const others = distractors(word, words, random);
  if (type === 'pick-word') {
    const picture = hasPicture(word);
    return { type, ask: picture ? ASKS['pick-word'] : '哪个单词是这个意思？',
      prompt: picture ? { ...(word.art ? { art: word.art } : {}), visual: visualOf(word) } : { text: word.zh },
      options: shuffle([word, ...others], random).map(w => ({ label: w.word, correct: w === word, en: true })), answer: word.word };
  }
  if (type === 'from-zh') {
    return { type, ask: ASKS[type], prompt: { text: word.zh },
      options: shuffle([word, ...others], random).map(w => ({ label: w.word, correct: w === word, en: true })), answer: word.word };
  }
  if (type === 'hear-word') {
    return { type, ask: ASKS[type], prompt: { audio: true },
      options: shuffle([word, ...others], random).map(w => ({ label: w.word, correct: w === word, en: true })), answer: word.word };
  }
  const prompt = type === 'listen' ? { audio: true } : { word: word.word };
  return { type, ask: ASKS[type], prompt,
    options: shuffle([word, ...others], random).map(w => ({ label: w.zh, correct: w === word })), answer: word.zh };
}
