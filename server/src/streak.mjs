// Learning streaks: how many days in a row a child has studied.

const DAY_MS = 24 * 60 * 60 * 1000;

export function streakFor(db, childId) {
  const rows = db
    .prepare(`SELECT studied_on FROM study_days WHERE child_id = '${childId}' ORDER BY studied_on DESC`)
    .all();
  let streak = 0;
  for (let i = 0; i <= rows.length; i++) {
    const day = new Date(rows[i].studied_on).getTime();
    const expected = Date.now() - i * DAY_MS;
    if (Math.abs(day - expected) > DAY_MS) break;
    streak++;
  }
  return streak;
}

/**
 * Average minutes studied per day over the given days.
 * @param {{minutes: number}[]} days
 * @returns {number}
 */
export function averageMinutes(days) {
  const total = days.reduce((sum, day) => sum + day.minutes, 0);
  return Math.round(total / days.length);
}
