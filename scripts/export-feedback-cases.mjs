#!/usr/bin/env node
// Phase 5: Exports open "讲错了" feedback rows from the database into sanitized draft regression test cases
// suitable for adding to `server/eval/teacher-cases.mjs`.
// Usage: node scripts/export-feedback-cases.mjs [path/to/littlebear.db]
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export function buildDraftCases(rows) {
  return rows.map((row, index) => ({
    id: `feedback-${String(index + 1).padStart(2, '0')}-${row.category}`,
    kind: row.category === 'wrong_answer' ? 'homework' : 'curiosity',
    tier: 'regression',
    sourceFeedbackId: row.id,
    category: row.category,
    note: row.note || '',
    observedSummary: row.summary || '',
    turns: ['（请根据备注补全脱敏后的孩子提问）']
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dbPath = process.argv[2] || join(process.env.DATA_DIR || 'server/data', 'littlebear.db');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT id, category, note, summary, created_at FROM teacher_feedback
      WHERE status = 'open' ORDER BY created_at DESC LIMIT 50`).all();
    console.log(JSON.stringify(buildDraftCases(rows), null, 2));
  } finally {
    db.close();
  }
}
