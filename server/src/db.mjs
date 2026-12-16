import { DatabaseSync } from 'node:sqlite';

/** Schema for phase 1 (homework management). Bump `version` and append a migration when it changes. */
const migrations = [`
  CREATE TABLE families (
    id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    created_at TEXT NOT NULL);
  CREATE TABLE children (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, name TEXT NOT NULL, grade INTEGER NOT NULL, avatar TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE devices (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, role TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    token_hash TEXT NOT NULL UNIQUE, push_token TEXT, created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT);
  CREATE TABLE pairing_codes (
    code_hash TEXT PRIMARY KEY, family_id TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at TEXT);
  CREATE TABLE homework (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, subject TEXT NOT NULL, date TEXT NOT NULL,
    due_date TEXT, content TEXT NOT NULL, raw_text TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL, online_kind TEXT,
    duration_minutes INTEGER, parent_todo TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, source TEXT NOT NULL,
    routine_id TEXT, attachment_ids TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
  CREATE INDEX homework_child_date ON homework (child_id, date);
  CREATE UNIQUE INDEX homework_routine_day ON homework (routine_id, date) WHERE routine_id IS NOT NULL;
  CREATE TABLE routines (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, title TEXT NOT NULL, subject TEXT NOT NULL,
    mode TEXT NOT NULL, online_kind TEXT, duration_minutes INTEGER, quantity INTEGER, weekdays TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE submissions (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, homework_id TEXT NOT NULL, attempt INTEGER NOT NULL,
    file_ids TEXT NOT NULL DEFAULT '[]', duration_seconds INTEGER, submitted_at TEXT NOT NULL, received_at TEXT NOT NULL,
    on_time INTEGER NOT NULL, UNIQUE (homework_id, attempt));
  CREATE TABLE reviews (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, submission_id TEXT NOT NULL UNIQUE, homework_id TEXT NOT NULL,
    grade TEXT NOT NULL, comment TEXT NOT NULL DEFAULT '', require_correction INTEGER NOT NULL,
    annotation_file_ids TEXT NOT NULL DEFAULT '[]', reviewed_at TEXT NOT NULL);
  CREATE TABLE reward_rules (family_id TEXT PRIMARY KEY, rules TEXT NOT NULL);
  CREATE TABLE reward_ledger (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, minutes INTEGER NOT NULL, reason TEXT NOT NULL,
    ref_id TEXT NOT NULL, local_date TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (family_id, reason, ref_id));
  CREATE INDEX ledger_child ON reward_ledger (child_id, local_date);
  CREATE TABLE files (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, family_id TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
    op TEXT NOT NULL, at TEXT NOT NULL);
  CREATE INDEX changes_family ON changes (family_id, seq);
`, `
  CREATE TABLE hanzi_answers (
    query TEXT PRIMARY KEY, answer TEXT NOT NULL, created_at TEXT NOT NULL);
`, `
  -- What the voice teacher remembers about a child: one short card of notes, rewritten after each conversation.
  -- The conversations themselves (audio, transcripts) are never stored.
  CREATE TABLE teacher_memory (
    child_id TEXT PRIMARY KEY, family_id TEXT NOT NULL, card TEXT NOT NULL, sessions INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL);
`, `
  -- Reward-time lock heartbeat from a child tablet (Android): JSON with enabled / lockedApps / stalled / adminActive.
  -- The parent app shows a warning when the lock is off, was paused by the system, or the tablet stopped reporting.
  ALTER TABLE devices ADD COLUMN lock_state TEXT;
  ALTER TABLE devices ADD COLUMN lock_reported_at TEXT;
`, `
  -- 小熊读诗的讲解（模型生成）。key = 讲解版本 + 诗的 id + 诗文摘要，诗文或提示词改了就是新的一条。
  CREATE TABLE poem_explanations (
    key TEXT PRIMARY KEY, poem_id TEXT NOT NULL, explanation TEXT NOT NULL, created_at TEXT NOT NULL);
`, `
  -- Parent accounts (phone number + password). A family is the unit: several parents, several children.
  -- An account belongs to one family; each parent phone it signs in on gets its own device credential.
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX accounts_family ON accounts (family_id);
  -- NULL for child tablets and for parent phones connected with PARENT_BOOTSTRAP_TOKEN before accounts existed.
  ALTER TABLE devices ADD COLUMN account_id TEXT;
  -- Invite codes a parent shares so another parent can register into the same family. Single use.
  CREATE TABLE family_invites (
    code_hash TEXT PRIMARY KEY, family_id TEXT NOT NULL, created_by TEXT, expires_at INTEGER NOT NULL,
    used_at TEXT, used_by TEXT);
`, `
  -- The voice teacher heard that a child may be at risk (wants to hurt themselves, is hit or bullied, a stranger
  -- contacted them, is hurt): the parents are told. \`words\` is the child's sentence that raised it, the only place a
  -- child's words are kept, so a parent knows what happened. Read by parent devices only.
  CREATE TABLE teacher_alerts (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, kind TEXT NOT NULL, words TEXT NOT NULL,
    created_at TEXT NOT NULL, read_at TEXT);
  CREATE INDEX teacher_alerts_family ON teacher_alerts (family_id, read_at);
`, `
  -- The mistake book (错题本): every answer a child gave to a question the voice teacher's skills check
  -- (server/src/skills), right or wrong. \`point\` is the knowledge point ("乘法口诀 3×7"); weak points are the ones
  -- with a wrong answer among their latest three. Only the question and the child's answer are kept, not what was said.
  CREATE TABLE practice_records (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, subject TEXT NOT NULL, skill TEXT NOT NULL,
    point TEXT NOT NULL, question TEXT NOT NULL, given TEXT NOT NULL, correct INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX practice_records_child ON practice_records (child_id, skill, created_at);
`, `
  -- Why a parent added or took away reward time by hand (reason ADJUST or USED); empty for the automatic entries.
  ALTER TABLE reward_ledger ADD COLUMN note TEXT NOT NULL DEFAULT '';
`, `
  -- Voiceprint (声纹): the voice teacher only listens to this child. A parent turns it on (\`enabled\`); the child then
  -- reads three sentences on the tablet and \`embedding\` is their voice as a vector, encrypted with VOICEPRINT_KEY
  -- (AES-256-GCM bound to the child id, voiceprint.mjs); the key is not in DATA_DIR. The recordings are never kept.
  -- Clearing \`embedding\` (or changing the key) makes the child enroll again next time.
  CREATE TABLE voiceprints (
    child_id TEXT PRIMARY KEY, family_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, embedding BLOB,
    enrolled_at TEXT, updated_at TEXT NOT NULL);
`, `
  -- The voice teacher's long-term memory of a child, in three parts, written after each conversation (memory.mjs).
  -- It replaces the single \`teacher_memory\` card, which is folded into these the next time the child talks and then deleted.
  -- Audio and transcripts are still never stored.
  -- Who the child is: nickname, age, interests, what teaching works. JSON (memory.mjs: nickname, age and \`profileLists\`). \`locked\`: the
  -- fields a parent set, which the teacher no longer changes; \`forgotten\`: items a parent removed, never written again.
  -- \`conversations\`: how many conversations wrote this memory.
  CREATE TABLE child_profiles (
    child_id TEXT PRIMARY KEY, family_id TEXT NOT NULL, profile TEXT NOT NULL DEFAULT '{}', locked TEXT NOT NULL DEFAULT '[]',
    forgotten TEXT NOT NULL DEFAULT '[]', conversations INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
  -- What the teacher saw of each knowledge point in conversation (talking a problem through, a photo of homework):
  -- learning / shaky / stuck / mastered, and how the child got it wrong. Skill-checked answers stay in practice_records.
  CREATE TABLE knowledge_points (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, subject TEXT NOT NULL, point TEXT NOT NULL,
    status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL DEFAULT 1, first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL, UNIQUE (child_id, subject, point));
  -- One short summary per conversation in the teacher's own words (not the child's): what was done, where it stopped,
  -- what comes next. The latest ten per child are kept.
  CREATE TABLE teacher_sessions (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
    turns INTEGER NOT NULL, summary TEXT NOT NULL, next_step TEXT NOT NULL DEFAULT '');
  CREATE INDEX teacher_sessions_child ON teacher_sessions (child_id, ended_at);
`, `
  -- Phase 3 & 5: guardian consent, daily duration limits, daily usage summary, and "讲错了" feedback loop.
  CREATE TABLE IF NOT EXISTS teacher_settings (
    child_id TEXT PRIMARY KEY, family_id TEXT NOT NULL, consent_at TEXT, consent_version TEXT NOT NULL DEFAULT '',
    consent_by TEXT NOT NULL DEFAULT '', daily_limit_minutes INTEGER NOT NULL DEFAULT 45,
    rest_remind_minutes INTEGER NOT NULL DEFAULT 20, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS teacher_usage (
    child_id TEXT NOT NULL, family_id TEXT NOT NULL, local_date TEXT NOT NULL,
    seconds INTEGER NOT NULL DEFAULT 0, sessions INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (child_id, local_date));
  CREATE INDEX IF NOT EXISTS teacher_usage_family ON teacher_usage (family_id, local_date);
  CREATE TABLE IF NOT EXISTS teacher_feedback (
    id TEXT PRIMARY KEY, family_id TEXT NOT NULL, child_id TEXT NOT NULL, category TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', timing_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, resolved_at TEXT);
  CREATE INDEX IF NOT EXISTS teacher_feedback_family ON teacher_feedback (family_id, status, created_at);
`];

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let version = current; version < migrations.length; version++) {
    transaction(db, () => {
      db.exec(migrations[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
  return db;
}

/** Runs `fn` in one write transaction. node:sqlite is synchronous, so nothing else interleaves. */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
