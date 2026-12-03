// Counts how many days in a row a child has practised, ending today.
// days: practice timestamps (ms since epoch), in any order.
export function practiceStreak(days, now = Date.now()) {
  const dayMs = 24 * 60 * 60 * 1000;
  const seen = new Set(days.map((t) => Math.floor(t / dayMs)));
  let streak = 0;
  let day = Math.floor(now / dayMs);
  while (seen.has(day)) {
    streak++;
    day--;
  }
  return streak;
}

// The message the teacher page shows under the streak.
export function streakMessage(streak) {
  if (streak === 0) return "今天还没有练习哦";
  if (streak < 3) return `已经连续练习 ${streak} 天`;
  return `太棒了！连续练习 ${streak} 天`;
}
