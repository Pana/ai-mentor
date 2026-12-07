/**
 * 限时一组 (a timed round): the child chose to answer as many questions as they can in, say, three minutes. The
 * bear starts the clock with the first question (`ask.limit`, seconds), reminds the child once when about a third of
 * the time is left, and when the time is up the round ends with a summary. Answers are not timed one by one.
 */

export const MIN_LIMIT = 30, MAX_LIMIT = 1200;

/** A round's length from a skill's ask (`limit`, seconds, 30 s to 20 min), or null when the ask starts none. */
export const roundLimit = raw => (Number.isInteger(raw?.limit) && raw.limit >= MIN_LIMIT && raw.limit <= MAX_LIMIT ? raw.limit : null);

const digits = '零一二三四五六七八九';
/** 0–99 as it is read: 二十, 十五, 四十五. */
function numeral(n) {
  if (n < 10) return digits[n];
  const tens = Math.floor(n / 10), ones = n % 10;
  return `${tens === 1 ? '' : digits[tens]}十${ones ? digits[ones] : ''}`;
}

/** A duration as the bear says it: 三分钟, 一分半, 一分二十秒, 四十秒, 两分钟. */
export function spokenDuration(seconds) {
  const s = Math.max(0, Math.round(seconds)), minutes = Math.floor(s / 60), rest = s % 60;
  const min = minutes === 2 ? '两' : numeral(minutes);
  if (!minutes) return `${numeral(rest)}秒`;
  if (!rest) return `${min}分钟`;
  if (rest === 30) return `${min}分半`;
  return `${min}分${numeral(rest)}秒`;
}

/**
 * When to remind the child: about a third of the time left, rounded so it is easy to say (a whole ten seconds, a
 * whole minute from three minutes up). Returns the seconds left at the reminder.
 */
export function reminderLeft(limit) {
  const third = limit / 3;
  if (third >= 180) return Math.round(third / 60) * 60;
  return Math.max(10, Math.round(third / 10) * 10);
}

/** What the bear says itself at the reminder (not the model: it must come exactly on time). */
export const reminderSpeech = left => `还有${spokenDuration(left)}，加油！`;

/** Told to the bear with each answer during a round, so it can pace itself. */
export const roundLeftText = (round, now) =>
  `（限时还剩 ${spokenDuration(Math.max(0, (round.endAt - now) / 1000))}，这一组已经答了 ${round.asked} 题，对了 ${round.right} 题。）`;

/** Told to the bear when the time is up: the round is over and it sums up. */
export const roundOverText = round =>
  `（系统提示，不是孩子说的：限时${spokenDuration(round.limit)}到了，这一组结束。这一组答了 ${round.asked} 题，对了 ${round.right} 题${
    round.unanswered ? '，最后一题没来得及答，不算错' : ''}。不要再出题：先说时间到了，再用这些数具体地夸孩子，说出哪类题还要再练；问孩子要不要再来一组（再来的话重新问限不限时、限多长）。）`;
