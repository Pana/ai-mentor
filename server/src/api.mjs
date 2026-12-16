import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase, transaction } from './db.mjs';
import { skills } from './skills/index.mjs';
import { homeworkSubjects, parseBody, validateParseReply } from './parse.mjs';
import { MAX_POINTS, MAX_SESSIONS, NICKNAME_MAX, ageOn, memoryCard, mergeProfile, profileLists } from './memory.mjs';

/**
 * Phase-1 homework API: families, devices, homework, routines, submissions, reviews, rewards, files and a change feed.
 * The server is the single source of truth; the parent iPhone and the child iPad sync through it.
 */

class ApiError extends Error { constructor(status, code) { super(code); this.status = status; } }
const fail = (status, code) => { throw new ApiError(status, code); };

// ---------- validation ----------
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = value => (typeof value === 'string' && uuidPattern.test(value) ? value.toLowerCase() : fail(400, 'invalid_id'));
function text(value, max, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string' || value.length > max) fail(400, 'invalid_input');
  const trimmed = value.trim();
  if (required && !trimmed) fail(400, 'invalid_input');
  return trimmed;
}
const oneOf = (value, list) => (list.includes(value) ? value : fail(400, 'invalid_input'));
const integer = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : fail(400, 'invalid_input'));
const optionalInteger = (value, min, max) => (value == null ? null : integer(value, min, max));
const bool = value => (typeof value === 'boolean' ? value : fail(400, 'invalid_input'));
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, 'invalid_date');
  if (new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) !== value) fail(400, 'invalid_date');
  return value;
}
const clock = value => (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fail(400, 'invalid_time'));
const uuidList = (value, max) => (Array.isArray(value) && value.length <= max ? [...new Set(value.map(uuid))] : fail(400, 'invalid_input'));

// ---------- dates in the family's time zone ----------
export function localParts(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
const weekdayOf = date => new Date(`${date}T12:00:00Z`).getUTCDay();
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ---------- rewards ----------
export const defaultRules = Object.freeze({ finishTime: '19:30', onTime: 5, gradeExcellent: 5, gradeGood: 3, gradeFair: 1,
  checkin: 3, streak7: 10, dailyCap: 30, windowStart: '19:00', windowEnd: '20:30', requireAllSubmitted: true });
function validateRules(input) {
  if (!input || typeof input !== 'object') fail(400, 'invalid_input');
  const rules = {};
  for (const key of ['onTime', 'gradeExcellent', 'gradeGood', 'gradeFair', 'checkin', 'streak7']) rules[key] = integer(input[key], 0, 120);
  rules.dailyCap = integer(input.dailyCap, 0, 240);
  for (const key of ['finishTime', 'windowStart', 'windowEnd']) rules[key] = clock(input[key]);
  if (rules.windowStart >= rules.windowEnd) fail(400, 'invalid_window');
  rules.requireAllSubmitted = bool(input.requireAllSubmitted);
  return rules;
}
const gradePoints = (rules, grade) => ({ EXCELLENT: rules.gradeExcellent, GOOD: rules.gradeGood, FAIR: rules.gradeFair, TRY_AGAIN: 0 })[grade];

// ---------- files ----------
const fileKinds = {
  'image/jpeg': { kind: 'IMAGE', max: 2_000_000, check: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { kind: 'PNG', max: 4_000_000, check: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'audio/mp4': { kind: 'AUDIO', max: 10_000_000, check: b => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  // Up to 30 minutes, which the apps compress to 480p at about 0.8 Mbps (about 200 MB) before uploading.
  'video/mp4': { kind: 'VIDEO', max: 300_000_000, check: b => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  'application/octet-stream': { kind: 'DATA', max: 1_000_000, check: () => true }
};

const hash = value => createHash('sha256').update(value).digest('hex');

// ---------- parent accounts ----------
// Mainland mobile numbers; spaces and dashes typed by the parent are dropped.
function phoneNumber(value) {
  const digits = typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
  return /^1[3-9]\d{9}$/.test(digits) ? digits : fail(400, 'invalid_phone');
}
const password = value => (typeof value === 'string' && value.length >= 8 && value.length <= 64 && value.trim() ? value : fail(400, 'weak_password'));
const maskPhone = phone => `${phone.slice(0, 3)}****${phone.slice(7)}`;
// scrypt with N = 2^14, r = 8, p = 1 (about 16 MB and 50 ms per check), stored as scrypt$N$r$p$salt$key.
const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1 };
async function hashPassword(plain) {
  const salt = randomBytes(16);
  const key = await scryptAsync(plain, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
// A fixed hash for unknown phone numbers, so a login takes as long whether or not the number has an account.
const DUMMY_HASH = `scrypt$16384$8$1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;
async function checkPassword(plain, stored) {
  const [scheme, N, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await scryptAsync(plain, Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return timingSafeEqual(actual, expected);
}
const json = value => JSON.stringify(value);
const list = value => JSON.parse(value || '[]');

const onlineKinds = ['TIMER', 'RECORDING', 'VIDEO'];
/** How long an upload may wait for the homework, submission or review that uses it before {@link sweepFiles} removes it. */
export const FILE_GRACE_MS = 24 * 3600_000;
// A list thumbnail is about 480 px on the long side, 10–40 KB.
const THUMB_MAX = 300_000;

async function readBody(req, max) {
  if (Number(req.headers?.['content-length']) > max) fail(413, 'body_too_large');
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail(413, 'body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The phase-1 family API (homework, rewards, devices, accounts) on one SQLite database in `dataDir`.
 * @param {object} options
 * @param {string} options.dataDir database and uploaded files
 * @param {string} [options.bootstrapToken] `PARENT_BOOTSTRAP_TOKEN`; empty disables connecting a parent phone with it
 * @param {object} [options.model] chat-completions model `{apiUrl, apiKey, model}` for parsing homework text
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now] clock in milliseconds, for tests
 * @param {{seal: Function, open: Function} | null} [options.voiceprint] the voiceprint engine (voiceprint.mjs), or null
 *   when the server cannot do voiceprint; it encrypts the stored voiceprints
 * @returns {{handle: Function, db: object, deviceFor: Function, learnerContext: Function, voiceprintFor: Function,
 *   saveVoiceprint: Function, saveTeacherMemory: Function, saveTeacherAlert: Function, recordPractice: Function,
 *   practiceByPoint: Function, sweepFiles: Function, close: Function}} `handle(req, res)` answers `/v1/*` requests
 *   (resolves false for paths it does not own); the rest serve the voice teacher and maintenance
 */
export function createApi({ dataDir, bootstrapToken = '', model = {}, fetchImpl = fetch, now = Date.now, voiceprint = null }) {
  if (bootstrapToken && (bootstrapToken.length < 24 || /\s/.test(bootstrapToken))) throw new Error('PARENT_BOOTSTRAP_TOKEN must contain at least 24 non-space characters');
  mkdirSync(join(dataDir, 'files'), { recursive: true });
  const db = openDatabase(join(dataDir, 'littlebear.db'));
  const q = sql => db.prepare(sql);
  const iso = () => new Date(now()).toISOString();
  const deviceRequests = new Map();
  let anonymousAttempts = [];

  // ---------- helpers bound to the database ----------
  const record = (familyId, entity, id, op = 'UPSERT') => {
    q('INSERT INTO changes (family_id, entity, entity_id, op, at) VALUES (?, ?, ?, ?, ?)').run(familyId, entity, id, op, iso());
    wake(familyId);
  };
  // Long-polling /v1/changes: requests waiting for a family's next change. Woken on the next turn of the event loop,
  // after the synchronous transaction that recorded the change has committed.
  const waiters = new Map();
  const wake = familyId => {
    const waiting = waiters.get(familyId);
    if (!waiting) return;
    waiters.delete(familyId);
    setImmediate(() => { for (const resolve of waiting) resolve(); });
  };
  const nextChange = (familyId, ms, signal) => new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); waiters.get(familyId)?.delete(done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    if (!waiters.has(familyId)) waiters.set(familyId, new Set());
    waiters.get(familyId).add(done);
  });
  const family = familyId => q('SELECT * FROM families WHERE id = ?').get(familyId);
  const rulesFor = familyId => ({ ...defaultRules, ...JSON.parse(q('SELECT rules FROM reward_rules WHERE family_id = ?').get(familyId)?.rules ?? '{}') });
  const today = familyId => localParts(now(), family(familyId).timezone);
  const childIn = (familyId, childId) => q('SELECT * FROM children WHERE id = ? AND family_id = ?').get(uuid(childId), familyId) ?? fail(404, 'child_not_found');
  const homeworkIn = (familyId, id) => q('SELECT * FROM homework WHERE id = ? AND family_id = ?').get(uuid(id), familyId) ?? fail(404, 'homework_not_found');
  function filesIn(familyId, ids, kinds) {
    for (const id of ids) {
      const row = q('SELECT kind FROM files WHERE id = ? AND family_id = ?').get(id, familyId);
      if (!row) fail(400, 'file_not_found');
      if (!kinds.includes(row.kind)) fail(400, 'invalid_file_kind');
    }
    return ids;
  }
  function deleteFiles(familyId, ids) {
    for (const id of ids) {
      q('DELETE FROM files WHERE id = ? AND family_id = ?').run(id, familyId);
      rmSync(join(dataDir, 'files', familyId, id), { force: true });
      rmSync(join(dataDir, 'files', familyId, `${id}.thumb`), { force: true });
    }
  }
  /**
   * Removes uploads that nothing refers to. The apps upload files before the homework, submission or review that uses
   * them, so a save that fails half way leaves its files behind. Only files untouched for `graceMs` go: an upload whose
   * save is still on its way is kept, and a child's queued submission re-uploads its files on every retry, which marks
   * them as fresh again (see putFile). Also clears `.part` files of uploads the server stopped in the middle of.
   * Synchronous, so no request can start using a file between finding it unused and deleting it.
   */
  function sweepFiles({ graceMs = FILE_GRACE_MS } = {}) {
    if (closed) return { files: 0, bytes: 0 };
    const cutoff = now() - graceMs;
    const unused = q(`SELECT id, family_id, bytes FROM files WHERE created_at < ? AND id NOT IN (
        SELECT value FROM homework, json_each(homework.attachment_ids)
        UNION SELECT value FROM submissions, json_each(submissions.file_ids)
        UNION SELECT value FROM reviews, json_each(reviews.annotation_file_ids))`).all(new Date(cutoff).toISOString());
    let bytes = 0;
    for (const row of unused) { deleteFiles(row.family_id, [row.id]); bytes += row.bytes; }
    const root = join(dataDir, 'files');
    for (const family of readdirSync(root, { withFileTypes: true })) {
      if (!family.isDirectory()) continue;
      for (const name of readdirSync(join(root, family.name))) {
        const path = join(root, family.name, name);
        if (name.endsWith('.part') && statSync(path, { throwIfNoEntry: false })?.mtimeMs < cutoff) rmSync(path, { force: true });
      }
    }
    return { files: unused.length, bytes };
  }
  function credit(familyId, childId, minutes, reason, refId) {
    if (minutes <= 0) return;
    const result = q(`INSERT OR IGNORE INTO reward_ledger (id, family_id, child_id, minutes, reason, ref_id, local_date, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), familyId, childId, minutes, reason, refId, today(familyId).date, iso());
    if (result.changes) record(familyId, 'reward', childId);
  }

  function serializeChild(row) { return { id: row.id, name: row.name, grade: row.grade, avatar: row.avatar, updatedAt: row.updated_at, version: row.version }; }
  function serializeRoutine(row) {
    return { id: row.id, childId: row.child_id, title: row.title, subject: row.subject, mode: row.mode, onlineKind: row.online_kind,
      durationMinutes: row.duration_minutes, quantity: row.quantity, weekdays: list(row.weekdays), active: !!row.active,
      sortOrder: row.sort_order, updatedAt: row.updated_at, version: row.version };
  }
  function serializeHomework(row) {
    const submissions = q('SELECT * FROM submissions WHERE homework_id = ? ORDER BY attempt').all(row.id).map(s => {
      const review = q('SELECT * FROM reviews WHERE submission_id = ?').get(s.id);
      return { id: s.id, attempt: s.attempt, fileIds: list(s.file_ids), durationSeconds: s.duration_seconds, submittedAt: s.submitted_at,
        receivedAt: s.received_at, onTime: !!s.on_time,
        review: review ? { id: review.id, grade: review.grade, comment: review.comment, requireCorrection: !!review.require_correction,
          annotationFileIds: list(review.annotation_file_ids), reviewedAt: review.reviewed_at } : null };
    });
    return { id: row.id, childId: row.child_id, subject: row.subject, date: row.date, dueDate: row.due_date, content: row.content,
      rawText: row.raw_text, mode: row.mode, onlineKind: row.online_kind, durationMinutes: row.duration_minutes,
      parentTodo: row.parent_todo, status: row.status, source: row.source, routineId: row.routine_id,
      attachmentIds: list(row.attachment_ids), createdAt: row.created_at, updatedAt: row.updated_at, version: row.version, submissions };
  }

  /** Creates today's homework for each active routine scheduled today. Past and future days are never generated. */
  function materializeRoutines(familyId) {
    const { date } = today(familyId);
    const weekday = weekdayOf(date);
    for (const routine of q('SELECT * FROM routines WHERE family_id = ? AND active = 1').all(familyId)) {
      if (!list(routine.weekdays).includes(weekday)) continue;
      const id = randomUUID();
      const inserted = q(`INSERT OR IGNORE INTO homework (id, family_id, child_id, subject, date, content, mode, online_kind,
        duration_minutes, status, source, routine_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_STARTED', 'ROUTINE', ?, ?, ?)`)
        .run(id, familyId, routine.child_id, routine.subject, date, routine.title, routine.mode, routine.online_kind,
          routine.duration_minutes, routine.id, iso(), iso());
      if (inserted.changes) record(familyId, 'homework', id);
    }
  }

  /** Consecutive scheduled days, ending on `date`, on which this routine's homework was submitted. */
  function streak(routine, date) {
    const weekdays = list(routine.weekdays);
    let count = 0;
    for (let d = date, i = 0; i < 400; i++, d = addDays(d, -1)) {
      if (!weekdays.includes(weekdayOf(d))) continue;
      const done = q(`SELECT 1 FROM homework h JOIN submissions s ON s.homework_id = h.id WHERE h.routine_id = ? AND h.date = ? LIMIT 1`).get(routine.id, d);
      if (!done) break;
      count++;
    }
    return count;
  }

  function issueDevice(familyId, deviceId, role, name, accountId = null) {
    const token = randomBytes(32).toString('hex');
    const existing = q('SELECT family_id FROM devices WHERE id = ?').get(deviceId);
    if (existing && existing.family_id !== familyId) fail(409, 'device_conflict');
    if (existing) q('UPDATE devices SET token_hash = ?, role = ?, name = ?, account_id = ?, revoked_at = NULL WHERE id = ?').run(hash(token), role, name, accountId, deviceId);
    else q('INSERT INTO devices (id, family_id, role, name, token_hash, account_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(deviceId, familyId, role, name, hash(token), accountId, iso());
    return { deviceId, deviceToken: token, role, familyId };
  }

  function createFamily() {
    const id = randomUUID();
    q('INSERT INTO families (id, created_at) VALUES (?, ?)').run(id, iso());
    q('INSERT INTO reward_rules (family_id, rules) VALUES (?, ?)').run(id, json(defaultRules));
    return id;
  }

  function limitAnonymous() {
    anonymousAttempts = anonymousAttempts.filter(t => now() - t < 60_000);
    if (anonymousAttempts.length >= 10) fail(429, 'rate_limited');
    anonymousAttempts.push(now());
  }
  // Registration and login together: at most 30 a minute for the whole server (each one costs a scrypt hash).
  let accountAttempts = [];
  function limitAccounts() {
    accountAttempts = accountAttempts.filter(t => now() - t < 60_000);
    if (accountAttempts.length >= 30) fail(429, 'rate_limited');
    accountAttempts.push(now());
  }
  // Wrong passwords per phone number: after 5 in 15 minutes that number cannot sign in until the oldest one ages out.
  const loginFailures = new Map();
  const recentFailures = phone => (loginFailures.get(phone) ?? []).filter(t => now() - t < 15 * 60_000);
  const serializeAccount = row => ({ id: row.id, phone: row.phone, name: row.name });
  const accountOf = device => (device.account_id ? q('SELECT * FROM accounts WHERE id = ?').get(device.account_id) : null);
  const inviteCode = value => {
    const digits = typeof value === 'string' ? value.replace(/\s/g, '') : '';
    return /^\d{8}$/.test(digits) ? digits : fail(400, 'invalid_invite');
  };
  const openInvite = code => q('SELECT * FROM family_invites WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').get(hash(code), now());

  // ---------- routes ----------
  const routes = [];
  const route = (method, path, roles, handler) => {
    const keys = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, keys, roles, handler });
  };
  const PARENT = ['parent'], ANY = ['parent', 'child'];

  route('POST', '/v1/devices/bootstrap', null, ({ body }) => {
    if (!bootstrapToken) fail(503, 'api_not_configured');
    limitAnonymous();
    const received = Buffer.from(typeof body.token === 'string' ? body.token : '');
    const expected = Buffer.from(bootstrapToken);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) fail(401, 'unauthorized');
    const deviceId = uuid(body.deviceId), name = text(body.name, 60);
    // From before parent accounts: the secret connects to the server's first family (created on first use).
    return transaction(db, () => {
      const familyId = q('SELECT id FROM families ORDER BY created_at LIMIT 1').get()?.id ?? createFamily();
      return issueDevice(familyId, deviceId, 'parent', name);
    });
  });

  // ---------- parent accounts and family members ----------
  // A parent registers with a phone number and password. Without an invite code that makes a new family; with one,
  // the parent joins the family that made the code. Children are added by any parent of the family (PUT /children/:id),
  // and child tablets connect with pairing codes as before.
  route('POST', '/v1/accounts/register', null, async ({ body }) => {
    limitAccounts();
    const phone = phoneNumber(body.phone), plain = password(body.password), name = text(body.name, 20, true);
    const deviceId = uuid(body.deviceId), deviceName = text(body.deviceName, 60);
    const code = body.inviteCode == null || body.inviteCode === '' ? null : inviteCode(body.inviteCode);
    if (q('SELECT 1 FROM accounts WHERE phone = ?').get(phone)) fail(409, 'phone_taken');
    if (code && !openInvite(code)) fail(400, 'invalid_invite');
    const passwordHash = await hashPassword(plain);
    return transaction(db, () => {
      // Checked again: another request may have used the number or the code while the password was hashing.
      if (q('SELECT 1 FROM accounts WHERE phone = ?').get(phone)) fail(409, 'phone_taken');
      const accountId = randomUUID();
      let familyId;
      if (code) {
        const invite = openInvite(code) ?? fail(400, 'invalid_invite');
        q('UPDATE family_invites SET used_at = ?, used_by = ? WHERE code_hash = ?').run(iso(), accountId, invite.code_hash);
        familyId = invite.family_id;
      } else familyId = createFamily();
      q('INSERT INTO accounts (id, family_id, phone, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(accountId, familyId, phone, name, passwordHash, iso(), iso());
      return { ...issueDevice(familyId, deviceId, 'parent', deviceName, accountId), account: { id: accountId, phone, name } };
    });
  });

  route('POST', '/v1/accounts/login', null, async ({ body }) => {
    limitAccounts();
    const phone = phoneNumber(body.phone);
    const plain = typeof body.password === 'string' && body.password.length <= 64 ? body.password : fail(400, 'invalid_input');
    const deviceId = uuid(body.deviceId), deviceName = text(body.deviceName, 60);
    if (recentFailures(phone).length >= 5) fail(429, 'too_many_attempts');
    const account = q('SELECT * FROM accounts WHERE phone = ?').get(phone);
    const matches = await checkPassword(plain, account?.password_hash ?? DUMMY_HASH);
    if (!account || !matches) {
      loginFailures.set(phone, [...recentFailures(phone), now()]);
      fail(401, 'invalid_login');
    }
    loginFailures.delete(phone);
    return transaction(db, () => {
      // Removed from the family while the password was checked.
      const current = q('SELECT * FROM accounts WHERE id = ?').get(account.id) ?? fail(401, 'invalid_login');
      return { ...issueDevice(current.family_id, deviceId, 'parent', deviceName, current.id), account: serializeAccount(current) };
    });
  });

  // A parent phone connected with the bootstrap secret sets a phone number and password for its family. After that the
  // parent signs in with them on other phones, and can stop using the secret.
  route('POST', '/v1/accounts/bind', PARENT, async ({ familyId, device, body }) => {
    if (device.account_id) fail(409, 'already_bound');
    const phone = phoneNumber(body.phone), plain = password(body.password), name = text(body.name, 20, true);
    if (q('SELECT 1 FROM accounts WHERE phone = ?').get(phone)) fail(409, 'phone_taken');
    const passwordHash = await hashPassword(plain);
    return transaction(db, () => {
      if (q('SELECT 1 FROM accounts WHERE phone = ?').get(phone)) fail(409, 'phone_taken');
      if (q('SELECT account_id FROM devices WHERE id = ?').get(device.id).account_id) fail(409, 'already_bound');
      const accountId = randomUUID();
      q('INSERT INTO accounts (id, family_id, phone, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(accountId, familyId, phone, name, passwordHash, iso(), iso());
      q('UPDATE devices SET account_id = ? WHERE id = ?').run(accountId, device.id);
      return { account: { id: accountId, phone, name } };
    });
  });

  route('PUT', '/v1/account', PARENT, ({ device, body }) => {
    const account = accountOf(device) ?? fail(404, 'no_account');
    q('UPDATE accounts SET name = ?, updated_at = ? WHERE id = ?').run(text(body.name, 20, true), iso(), account.id);
    return { account: serializeAccount(q('SELECT * FROM accounts WHERE id = ?').get(account.id)) };
  });

  // Changing the password signs the account out everywhere else: its other phones have to sign in again.
  route('POST', '/v1/account/password', PARENT, async ({ device, body }) => {
    const account = accountOf(device) ?? fail(404, 'no_account');
    const old = typeof body.oldPassword === 'string' && body.oldPassword.length <= 64 ? body.oldPassword : fail(400, 'invalid_input');
    const next = password(body.newPassword);
    if (recentFailures(account.phone).length >= 5) fail(429, 'too_many_attempts');
    if (!await checkPassword(old, account.password_hash)) {
      loginFailures.set(account.phone, [...recentFailures(account.phone), now()]);
      fail(401, 'wrong_password');
    }
    const passwordHash = await hashPassword(next);
    transaction(db, () => {
      q('UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, iso(), account.id);
      q('UPDATE devices SET revoked_at = ? WHERE account_id = ? AND id != ? AND revoked_at IS NULL').run(iso(), account.id, device.id);
    });
    return { ok: true };
  });

  route('GET', '/v1/family/parents', PARENT, ({ familyId, device }) => ({
    parents: q('SELECT * FROM accounts WHERE family_id = ? ORDER BY created_at').all(familyId).map(a => ({
      id: a.id, name: a.name, phone: maskPhone(a.phone), createdAt: a.created_at, self: a.id === device.account_id,
      devices: q("SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND revoked_at IS NULL").get(a.id).n })),
    // Parent phones still connected with the bootstrap secret, not signed in to any account.
    unboundDevices: q("SELECT COUNT(*) AS n FROM devices WHERE family_id = ? AND role = 'parent' AND account_id IS NULL AND revoked_at IS NULL").get(familyId).n
  }));

  // Eight digits, valid for 24 hours, single use: the parent sends it to the other parent (WeChat, a text message).
  route('POST', '/v1/family/invites', PARENT, ({ familyId, device }) => {
    const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
    const expiresAt = now() + 24 * 3_600_000;
    q('INSERT OR REPLACE INTO family_invites (code_hash, family_id, created_by, expires_at) VALUES (?, ?, ?, ?)')
      .run(hash(code), familyId, device.account_id, expiresAt);
    return { code, expiresAt: new Date(expiresAt).toISOString() };
  });

  // Removes another parent from the family: the account is deleted and its phones are signed out. The number can register
  // again later (into a new family, or this one with a new invite code). A parent cannot remove themself.
  route('DELETE', '/v1/family/parents/:id', PARENT, ({ familyId, device, params }) => transaction(db, () => {
    const id = uuid(params.id);
    if (id === device.account_id) fail(400, 'cannot_remove_self');
    const account = q('SELECT * FROM accounts WHERE id = ? AND family_id = ?').get(id, familyId) ?? fail(404, 'parent_not_found');
    q('UPDATE devices SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL').run(iso(), account.id);
    q('DELETE FROM accounts WHERE id = ?').run(account.id);
    return { ok: true };
  }));

  route('POST', '/v1/devices/pairing-codes', PARENT, ({ familyId }) => {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = now() + 10 * 60_000;
    q('INSERT OR REPLACE INTO pairing_codes (code_hash, family_id, expires_at) VALUES (?, ?, ?)').run(hash(code), familyId, expiresAt);
    return { code, expiresAt: new Date(expiresAt).toISOString() };
  });

  route('POST', '/v1/devices/pair', null, ({ body }) => {
    limitAnonymous();
    const code = typeof body.code === 'string' && /^\d{6}$/.test(body.code) ? body.code : fail(400, 'invalid_code');
    const deviceId = uuid(body.deviceId), name = text(body.name, 60);
    return transaction(db, () => {
      const row = q('SELECT * FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').get(hash(code), now());
      if (!row) fail(401, 'invalid_code');
      q('UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?').run(iso(), row.code_hash);
      return issueDevice(row.family_id, deviceId, 'child', name);
    });
  });

  route('GET', '/v1/devices', PARENT, ({ familyId, device }) => ({
    devices: q('SELECT * FROM devices WHERE family_id = ? AND revoked_at IS NULL ORDER BY created_at').all(familyId)
      .map(d => ({ id: d.id, role: d.role, name: d.name, createdAt: d.created_at, lastSeenAt: d.last_seen_at, self: d.id === device.id, lock: lockStatus(d),
        accountName: d.account_id ? q('SELECT name FROM accounts WHERE id = ?').get(d.account_id)?.name ?? null : null }))
  }));

  // Signing out on this device: its credential stops working.
  route('DELETE', '/v1/devices/self', ANY, ({ device }) => {
    q('UPDATE devices SET revoked_at = ? WHERE id = ?').run(iso(), device.id);
    return { ok: true };
  });

  route('DELETE', '/v1/devices/:id', PARENT, ({ familyId, params }) => {
    const result = q('UPDATE devices SET revoked_at = ? WHERE id = ? AND family_id = ? AND revoked_at IS NULL').run(iso(), uuid(params.id), familyId);
    if (!result.changes) fail(404, 'device_not_found');
    return { ok: true };
  });

  route('PUT', '/v1/devices/self/push-token', ANY, ({ device, body }) => {
    const token = text(body.pushToken, 200);
    q('UPDATE devices SET push_token = ? WHERE id = ?').run(token || null, device.id);
    return { ok: true };
  });

  // ---------- reward-time lock heartbeat (Android child tablets) ----------
  // A tablet whose parent picked apps to lock reports whether the lock is running. `problem` is what the parent should
  // hear about: the service is off, the system paused it, or the tablet has not reported for a day (checked on read).
  const LOCK_SILENT_MS = 24 * 3_600_000;
  function lockStatus(row) {
    if (!row.lock_state) return null;
    const s = JSON.parse(row.lock_state);
    if (!s.lockedApps) return null;
    const problem = !s.enabled ? 'off' : s.stalled ? 'paused' : now() - Date.parse(row.lock_reported_at) > LOCK_SILENT_MS ? 'silent' : null;
    return { deviceId: row.id, name: row.name, enabled: s.enabled, lockedApps: s.lockedApps, stalled: s.stalled,
      adminActive: s.adminActive, reportedAt: row.lock_reported_at, problem };
  }
  const familyLocks = familyId => q("SELECT * FROM devices WHERE family_id = ? AND role = 'child' AND revoked_at IS NULL ORDER BY created_at")
    .all(familyId).map(lockStatus).filter(Boolean);

  route('PUT', '/v1/devices/self/lock', ['child'], ({ familyId, device, body }) => {
    const state = { enabled: body.enabled === true, lockedApps: integer(body.lockedApps, 0, 500), stalled: body.stalled === true,
      adminActive: body.adminActive === true };
    const at = iso();
    const before = lockStatus(device), after = lockStatus({ ...device, lock_state: json(state), lock_reported_at: at });
    q('UPDATE devices SET lock_state = ?, lock_reported_at = ? WHERE id = ?').run(json(state), at, device.id);
    // Routine heartbeats change nothing the parent sees; only a change in what is shown goes into the feed.
    if ((before === null) !== (after === null) || before?.problem !== after?.problem || before?.lockedApps !== after?.lockedApps)
      record(familyId, 'device', device.id);
    return { ok: true };
  });

  route('GET', '/v1/me', ANY, ({ familyId, device }) => {
    const f = family(familyId);
    // `cursor` is the latest change seq: a client doing a full refresh starts its change feed here.
    const cursor = q('SELECT COALESCE(MAX(seq), 0) AS n FROM changes WHERE family_id = ?').get(familyId).n;
    return { cursor, device: { id: device.id, role: device.role, name: device.name },
      family: { id: f.id, name: f.name, timezone: f.timezone, today: today(familyId).date },
      children: q('SELECT * FROM children WHERE family_id = ? ORDER BY created_at').all(familyId).map(serializeChild),
      rules: rulesFor(familyId), locks: device.role === 'parent' ? familyLocks(familyId) : [],
      // What the voice teacher flagged and no parent has dismissed yet; never sent to a child tablet.
      alerts: device.role === 'parent' ? unreadAlerts(familyId) : [],
      // The signed-in parent account; null on child tablets and on parent phones connected with the bootstrap secret.
      account: device.role === 'parent' && accountOf(device) ? serializeAccount(accountOf(device)) : null };
  });

  route('GET', '/v1/children', ANY, ({ familyId }) => ({
    children: q('SELECT * FROM children WHERE family_id = ? ORDER BY created_at').all(familyId).map(serializeChild)
  }));

  route('PUT', '/v1/children/:id', PARENT, ({ familyId, params, body }) => {
    const id = uuid(params.id), name = text(body.name, 20, true), grade = integer(body.grade, 1, 6), avatar = text(body.avatar, 20);
    return transaction(db, () => {
      const existing = q('SELECT family_id FROM children WHERE id = ?').get(id);
      if (existing && existing.family_id !== familyId) fail(404, 'child_not_found');
      if (existing) q('UPDATE children SET name = ?, grade = ?, avatar = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(name, grade, avatar, iso(), id);
      else q('INSERT INTO children (id, family_id, name, grade, avatar, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, familyId, name, grade, avatar, iso(), iso());
      record(familyId, 'child', id);
      return serializeChild(q('SELECT * FROM children WHERE id = ?').get(id));
    });
  });

  function deleteHomeworkRows(familyId, hw) {
    const files = list(hw.attachment_ids);
    for (const s of q('SELECT * FROM submissions WHERE homework_id = ?').all(hw.id)) {
      files.push(...list(s.file_ids));
      const review = q('SELECT annotation_file_ids FROM reviews WHERE submission_id = ?').get(s.id);
      if (review) files.push(...list(review.annotation_file_ids));
    }
    q('DELETE FROM reviews WHERE homework_id = ?').run(hw.id);
    q('DELETE FROM submissions WHERE homework_id = ?').run(hw.id);
    q('DELETE FROM homework WHERE id = ?').run(hw.id);
    deleteFiles(familyId, files);
    record(familyId, 'homework', hw.id, 'DELETE');
  }

  route('DELETE', '/v1/children/:id', PARENT, ({ familyId, params }) => transaction(db, () => {
    const child = childIn(familyId, params.id);
    for (const hw of q('SELECT * FROM homework WHERE child_id = ?').all(child.id)) deleteHomeworkRows(familyId, hw);
    for (const r of q('SELECT id FROM routines WHERE child_id = ?').all(child.id)) record(familyId, 'routine', r.id, 'DELETE');
    q('DELETE FROM routines WHERE child_id = ?').run(child.id);
    q('DELETE FROM reward_ledger WHERE child_id = ?').run(child.id);
    forgetTeacherMemory(child.id);
    q('DELETE FROM teacher_alerts WHERE child_id = ?').run(child.id);
    q('DELETE FROM practice_records WHERE child_id = ?').run(child.id);
    q('DELETE FROM voiceprints WHERE child_id = ?').run(child.id);
    q('DELETE FROM teacher_settings WHERE child_id = ?').run(child.id);
    q('DELETE FROM teacher_usage WHERE child_id = ?').run(child.id);
    q('DELETE FROM teacher_feedback WHERE child_id = ?').run(child.id);
    q('DELETE FROM children WHERE id = ?').run(child.id);
    record(familyId, 'child', child.id, 'DELETE');
    return { ok: true };
  }));

  // What the voice teacher remembers about a child (see `saveTeacherMemory`, memory.mjs). The parent reads it, corrects
  // the profile, deletes single points or conversation summaries, or clears all of it. `card` and `sessions` (how many
  // conversations wrote it) are what parent apps from before the three-part memory show.
  const memoryReply = (familyId, childId) => {
    const memory = teacherMemoryOf(familyId, childId), { date } = today(familyId);
    const profile = { nickname: memory.profile.nickname ?? '', age: ageOn(memory.profile.age, date) };
    for (const key of Object.keys(profileLists)) profile[key] = memory.profile[key] ?? [];
    return { card: memoryCard(memory, date), sessions: memory.conversations, updatedAt: memory.updatedAt,
      profile, locked: memory.locked, points: memory.points, conversations: memory.sessions };
  };
  route('GET', '/v1/children/:id/teacher-memory', PARENT, ({ familyId, params }) => memoryReply(familyId, childIn(familyId, params.id).id));
  route('DELETE', '/v1/children/:id/teacher-memory', PARENT, ({ familyId, params }) => transaction(db, () => {
    forgetTeacherMemory(childIn(familyId, params.id).id);
    return { ok: true };
  }));
  // The parent corrects the profile. Only the fields sent change. A nickname or age the parent sets (or clears) is theirs:
  // the teacher no longer changes it. Items the parent takes out of a list are never written back by the teacher.
  route('PATCH', '/v1/children/:id/teacher-memory/profile', PARENT, ({ familyId, params, body }) => {
    const child = childIn(familyId, params.id), { date } = today(familyId);
    const changes = {};
    if ('nickname' in body) changes.nickname = text(body.nickname, NICKNAME_MAX);
    if ('age' in body) changes.age = optionalInteger(body.age, 3, 16);
    for (const [key, [count, max]] of Object.entries(profileLists)) {
      if (!(key in body)) continue;
      // The limit applies to the list as kept, after duplicates are dropped; the raw list is only bounded loosely.
      if (!Array.isArray(body[key]) || body[key].length > count * 4) fail(400, 'invalid_input');
      changes[key] = [...new Set(body[key].map(item => text(item, max, true)))];
      if (changes[key].length > count) fail(400, 'invalid_input');
    }
    return transaction(db, () => {
      const memory = teacherMemoryOf(familyId, child.id);
      const profile = { ...memory.profile }, locked = new Set(memory.locked);
      let forgotten = memory.forgotten;
      if ('nickname' in changes) { profile.nickname = changes.nickname; locked.add('nickname'); }
      if ('age' in changes) { profile.age = changes.age ? { value: changes.age, asOf: date } : null; locked.add('age'); }
      for (const key of Object.keys(profileLists)) {
        if (!(key in changes)) continue;
        const removed = (profile[key] ?? []).filter(item => !changes[key].includes(item));
        forgotten = [...forgotten.filter(item => !changes[key].includes(item)), ...removed].slice(-50);
        profile[key] = changes[key];
      }
      q(`INSERT INTO child_profiles (child_id, family_id, profile, locked, forgotten, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (child_id) DO UPDATE SET profile = excluded.profile, locked = excluded.locked, forgotten = excluded.forgotten,
        updated_at = excluded.updated_at`).run(child.id, familyId, json(profile), json([...locked]), json(forgotten), iso());
      return memoryReply(familyId, child.id);
    });
  });
  route('DELETE', '/v1/children/:id/teacher-memory/points/:point', PARENT, ({ familyId, params }) => {
    const child = childIn(familyId, params.id);
    if (!q('DELETE FROM knowledge_points WHERE id = ? AND child_id = ?').run(uuid(params.point), child.id).changes) fail(404, 'not_found');
    return { ok: true };
  });
  route('DELETE', '/v1/children/:id/teacher-memory/conversations/:conversation', PARENT, ({ familyId, params }) => {
    const child = childIn(familyId, params.id);
    if (!q('DELETE FROM teacher_sessions WHERE id = ? AND child_id = ?').run(uuid(params.conversation), child.id).changes) fail(404, 'not_found');
    return { ok: true };
  });

  // Voiceprint (声纹): the voice teacher listens only to this child's voice. The parent turns it on or off; the child
  // enrolls on the tablet the next time they talk to the teacher (teacher.mjs). DELETE forgets the voice, so the child
  // enrolls again. `available` is false when the server cannot do voiceprint (no model or key). `enrolled` means a
  // voiceprint is stored that the current key opens, whether or not it is switched on: turning it off keeps it, so
  // turning it back on needs no new enrollment. The teacher session reports `enrolled` the same way.
  const voiceprintState = childId => {
    const row = q('SELECT enabled, embedding, enrolled_at FROM voiceprints WHERE child_id = ?').get(childId);
    const enrolled = Boolean(voiceprint?.open(row?.embedding ?? null, childId));
    return { available: Boolean(voiceprint), enabled: !!row?.enabled, enrolled, enrolledAt: enrolled ? row.enrolled_at : null };
  };
  route('GET', '/v1/children/:id/voiceprint', PARENT, ({ familyId, params }) => voiceprintState(childIn(familyId, params.id).id));
  route('PUT', '/v1/children/:id/voiceprint', PARENT, ({ familyId, params, body }) => {
    const child = childIn(familyId, params.id), enabled = bool(body.enabled);
    q(`INSERT INTO voiceprints (child_id, family_id, enabled, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (child_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).run(child.id, familyId, enabled ? 1 : 0, iso());
    return voiceprintState(child.id);
  });
  route('DELETE', '/v1/children/:id/voiceprint', PARENT, ({ familyId, params }) => {
    const child = childIn(familyId, params.id);
    q('UPDATE voiceprints SET embedding = NULL, enrolled_at = NULL, updated_at = ? WHERE child_id = ?').run(iso(), child.id);
    return voiceprintState(child.id);
  });

  // The mistake book: what the child practised with the voice teacher, weak points first.
  route('GET', '/v1/children/:id/practice', PARENT, ({ familyId, params }) => practiceSummary(childIn(familyId, params.id).id));

  // A parent saw the voice teacher's alert: it leaves every parent's list (they share one family).
  route('POST', '/v1/teacher-alerts/:id/read', PARENT, ({ familyId, params }) => {
    const row = q('SELECT id FROM teacher_alerts WHERE id = ? AND family_id = ?').get(params.id, familyId) ?? fail(404, 'not_found');
    q('UPDATE teacher_alerts SET read_at = COALESCE(read_at, ?) WHERE id = ?').run(iso(), row.id);
    record(familyId, 'alert', row.id);
    return { ok: true };
  });

  // Phase 3: guardian consent, daily duration limits and usage summaries for the voice teacher.
  const CONSENT_VERSION = '2026-12-16';
  const DEFAULT_DAILY_LIMIT = 45;
  const DEFAULT_REST_REMIND = 20;
  const teacherSettingsFor = (familyId, childId) => {
    const row = q('SELECT consent_at, consent_version, consent_by, daily_limit_minutes, rest_remind_minutes, updated_at FROM teacher_settings WHERE child_id = ?').get(childId);
    const { date } = today(familyId);
    const since = addDays(date, -6);
    const usageRows = q('SELECT local_date, seconds, sessions FROM teacher_usage WHERE child_id = ? AND local_date >= ? ORDER BY local_date DESC').all(childId, since);
    const todayRow = usageRows.find(r => r.local_date === date);
    const usedSecondsToday = todayRow?.seconds ?? 0;
    return {
      consent: Boolean(row?.consent_at),
      consentAt: row?.consent_at ?? null,
      consentVersion: row?.consent_version || CONSENT_VERSION,
      consentBy: row?.consent_by ?? '',
      dailyLimitMinutes: row?.daily_limit_minutes ?? DEFAULT_DAILY_LIMIT,
      restRemindMinutes: row?.rest_remind_minutes ?? DEFAULT_REST_REMIND,
      usedSecondsToday,
      usedMinutesToday: Math.round(usedSecondsToday / 60),
      recentUsage: usageRows.map(r => ({ date: r.local_date, seconds: r.seconds, minutes: Math.round(r.seconds / 60), sessions: r.sessions }))
    };
  };
  route('GET', '/v1/children/:id/teacher-settings', PARENT, ({ familyId, params }) => teacherSettingsFor(familyId, childIn(familyId, params.id).id));
  route('PUT', '/v1/children/:id/teacher-settings', PARENT, ({ familyId, device, params, body }) => {
    const child = childIn(familyId, params.id);
    const current = q('SELECT consent_at, consent_version, consent_by, daily_limit_minutes, rest_remind_minutes FROM teacher_settings WHERE child_id = ?').get(child.id);
    const dailyLimit = body.dailyLimitMinutes === undefined ? (current?.daily_limit_minutes ?? DEFAULT_DAILY_LIMIT) : integer(body.dailyLimitMinutes, 10, 120);
    const restRemind = body.restRemindMinutes === undefined ? (current?.rest_remind_minutes ?? DEFAULT_REST_REMIND) : integer(body.restRemindMinutes, 5, 60);
    let consentAt = current?.consent_at ?? null;
    let consentVersion = current?.consent_version || '';
    let consentBy = current?.consent_by || '';
    if ('consent' in body) {
      const agreed = bool(body.consent);
      consentAt = agreed ? (consentAt ?? iso()) : null;
      consentVersion = agreed ? CONSENT_VERSION : '';
      consentBy = agreed ? (device.name || device.id) : '';
    }
    q(`INSERT INTO teacher_settings (child_id, family_id, consent_at, consent_version, consent_by, daily_limit_minutes, rest_remind_minutes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (child_id) DO UPDATE SET consent_at = excluded.consent_at, consent_version = excluded.consent_version,
      consent_by = excluded.consent_by, daily_limit_minutes = excluded.daily_limit_minutes,
      rest_remind_minutes = excluded.rest_remind_minutes, updated_at = excluded.updated_at`)
      .run(child.id, familyId, consentAt, consentVersion, consentBy, dailyLimit, restRemind, iso());
    return teacherSettingsFor(familyId, child.id);
  });

  // Phase 5: "讲错了" feedback loop (child or parent reports a bad explanation, mispronunciation, mishearing or slow turn).
  const feedbackCategories = ['wrong_answer', 'bad_pronunciation', 'misheard', 'too_slow', 'other'];
  const feedbackStatuses = ['open', 'resolved', 'exported'];
  route('POST', '/v1/teacher-feedback', ANY, ({ familyId, body }) => {
    const child = childIn(familyId, body.childId);
    const category = oneOf(body.category ?? 'other', feedbackCategories);
    const note = text(body.note, 300);
    const summary = text(body.summary, 600);
    const timing = body.timing && typeof body.timing === 'object' && !Array.isArray(body.timing) ? json(body.timing).slice(0, 1000) : '{}';
    const id = randomUUID(), createdAt = iso();
    q(`INSERT INTO teacher_feedback (id, family_id, child_id, category, note, summary, timing_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`).run(id, familyId, child.id, category, note, summary, timing, createdAt);
    return { id, childId: child.id, category, note, summary, status: 'open', createdAt };
  });
  route('GET', '/v1/teacher-feedback', PARENT, ({ familyId, query }) => {
    const childFilter = query.get('childId');
    const statusFilter = query.get('status');
    const clauses = ['f.family_id = ?'], values = [familyId];
    if (childFilter) { clauses.push('f.child_id = ?'); values.push(childIn(familyId, childFilter).id); }
    if (statusFilter && feedbackStatuses.includes(statusFilter)) { clauses.push('f.status = ?'); values.push(statusFilter); }
    const rows = q(`SELECT f.id, f.child_id, c.name AS child_name, f.category, f.note, f.summary, f.timing_json, f.status, f.created_at, f.resolved_at
      FROM teacher_feedback f JOIN children c ON c.id = f.child_id WHERE ${clauses.join(' AND ')} ORDER BY f.created_at DESC LIMIT 100`).all(...values);
    return {
      items: rows.map(r => ({ id: r.id, childId: r.child_id, childName: r.child_name, category: r.category, note: r.note,
        summary: r.summary, timing: (() => { try { return JSON.parse(r.timing_json || '{}'); } catch { return {}; } })(),
        status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at }))
    };
  });
  route('PATCH', '/v1/teacher-feedback/:id', PARENT, ({ familyId, params, body }) => {
    const row = q('SELECT id FROM teacher_feedback WHERE id = ? AND family_id = ?').get(uuid(params.id), familyId) ?? fail(404, 'not_found');
    const status = oneOf(body.status, feedbackStatuses);
    const resolvedAt = status === 'open' ? null : iso();
    q('UPDATE teacher_feedback SET status = ?, resolved_at = ? WHERE id = ?').run(status, resolvedAt, row.id);
    return { id: row.id, status, resolvedAt };
  });

  route('POST', '/v1/homework/parse', PARENT, async ({ body, familyId, signal }) => {
    const input = { text: text(body.text, 5000, true), date: body.date == null ? today(familyId).date : day(body.date) };
    if (!model.apiUrl || !model.apiKey || !model.model) fail(503, 'model_not_configured');
    // Some vendors (e.g. DeepSeek JSON mode) occasionally return whitespace-only content; retry that once.
    for (let attempt = 0; ; attempt++) {
      const upstream = await fetchImpl(model.apiUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` }, body: json(parseBody(input, model)) });
      if (!upstream.ok) fail(502, 'model_unavailable');
      const data = JSON.parse((await readBody(upstream.body, 65_536)).toString('utf8'));
      const content = data.choices?.[0]?.message?.content;
      if (attempt === 0 && typeof content === 'string' && !content.trim()) continue;
      try { return validateParseReply(content, input); } catch { fail(502, 'invalid_model_reply'); }
    }
  });

  function homeworkFields(familyId, input, base = {}) {
    const merged = { ...base, ...input };
    const mode = oneOf(merged.mode, ['OFFLINE', 'ONLINE']);
    const date = day(merged.date);
    const dueDate = merged.dueDate == null ? null : day(merged.dueDate);
    if (dueDate && dueDate < date) fail(400, 'invalid_due_date');
    return {
      subject: oneOf(merged.subject, homeworkSubjects), date, dueDate, content: text(merged.content, 2000, true),
      mode, onlineKind: mode === 'ONLINE' ? oneOf(merged.onlineKind, onlineKinds) : null,
      durationMinutes: optionalInteger(merged.durationMinutes, 1, 120), parentTodo: text(merged.parentTodo, 500),
      attachmentIds: filesIn(familyId, uuidList(merged.attachmentIds ?? [], 9), ['IMAGE'])
    };
  }

  route('POST', '/v1/homework', PARENT, ({ familyId, body }) => {
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 20) fail(400, 'invalid_input');
    return transaction(db, () => ({ items: body.items.map(item => {
      const id = uuid(item.id);
      const existing = q('SELECT * FROM homework WHERE id = ?').get(id);
      if (existing) return existing.family_id === familyId ? serializeHomework(existing) : fail(409, 'id_conflict');
      const child = childIn(familyId, item.childId);
      const f = homeworkFields(familyId, item);
      const rawText = text(item.rawText, 5000);
      q(`INSERT INTO homework (id, family_id, child_id, subject, date, due_date, content, raw_text, mode, online_kind, duration_minutes,
        parent_todo, status, source, attachment_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_STARTED', ?, ?, ?, ?)`)
        .run(id, familyId, child.id, f.subject, f.date, f.dueDate, f.content, rawText, f.mode, f.onlineKind, f.durationMinutes,
          f.parentTodo, rawText ? 'PASTE' : 'MANUAL', json(f.attachmentIds), iso(), iso());
      record(familyId, 'homework', id);
      return serializeHomework(q('SELECT * FROM homework WHERE id = ?').get(id));
    }) }));
  });

  route('PATCH', '/v1/homework/:id', PARENT, ({ familyId, params, body }) => transaction(db, () => {
    const hw = homeworkIn(familyId, params.id);
    const base = { subject: hw.subject, date: hw.date, dueDate: hw.due_date, content: hw.content, mode: hw.mode, onlineKind: hw.online_kind,
      durationMinutes: hw.duration_minutes, parentTodo: hw.parent_todo, attachmentIds: list(hw.attachment_ids) };
    const allowed = Object.fromEntries(Object.entries(body).filter(([key]) => key in base));
    const f = homeworkFields(familyId, allowed, base);
    q(`UPDATE homework SET subject = ?, date = ?, due_date = ?, content = ?, mode = ?, online_kind = ?, duration_minutes = ?, parent_todo = ?,
      attachment_ids = ?, updated_at = ?, version = version + 1 WHERE id = ?`).run(f.subject, f.date, f.dueDate, f.content, f.mode,
      f.onlineKind, f.durationMinutes, f.parentTodo, json(f.attachmentIds), iso(), hw.id);
    deleteFiles(familyId, list(hw.attachment_ids).filter(id => !f.attachmentIds.includes(id)));
    record(familyId, 'homework', hw.id);
    return serializeHomework(q('SELECT * FROM homework WHERE id = ?').get(hw.id));
  }));

  route('DELETE', '/v1/homework/:id', PARENT, ({ familyId, params }) => transaction(db, () => {
    deleteHomeworkRows(familyId, homeworkIn(familyId, params.id));
    return { ok: true };
  }));

  route('GET', '/v1/homework', ANY, ({ familyId, query }) => {
    const from = day(query.get('from')), to = day(query.get('to'));
    if (to < from || to > addDays(from, 62)) fail(400, 'invalid_range');
    const childId = query.get('childId');
    const { date } = today(familyId);
    if (from <= date && date <= to) transaction(db, () => materializeRoutines(familyId));
    const rows = childId
      ? q('SELECT * FROM homework WHERE family_id = ? AND child_id = ? AND date BETWEEN ? AND ? ORDER BY date DESC, created_at').all(familyId, uuid(childId), from, to)
      : q('SELECT * FROM homework WHERE family_id = ? AND date BETWEEN ? AND ? ORDER BY date DESC, created_at').all(familyId, from, to);
    return { items: rows.map(serializeHomework) };
  });

  route('GET', '/v1/homework/:id', ANY, ({ familyId, params }) => serializeHomework(homeworkIn(familyId, params.id)));

  route('GET', '/v1/routines', ANY, ({ familyId, query }) => {
    const childId = query.get('childId');
    const rows = childId
      ? q('SELECT * FROM routines WHERE family_id = ? AND child_id = ? ORDER BY sort_order, created_at').all(familyId, uuid(childId))
      : q('SELECT * FROM routines WHERE family_id = ? ORDER BY sort_order, created_at').all(familyId);
    return { routines: rows.map(serializeRoutine) };
  });

  route('PUT', '/v1/routines/:id', PARENT, ({ familyId, params, body }) => transaction(db, () => {
    const id = uuid(params.id);
    const existing = q('SELECT * FROM routines WHERE id = ?').get(id);
    if (existing && existing.family_id !== familyId) fail(404, 'routine_not_found');
    const child = childIn(familyId, body.childId);
    if (existing && existing.child_id !== child.id) fail(400, 'invalid_input');
    const mode = oneOf(body.mode, ['OFFLINE', 'ONLINE']);
    const weekdays = Array.isArray(body.weekdays) && body.weekdays.length ? [...new Set(body.weekdays.map(d => integer(d, 0, 6)))].sort() : fail(400, 'invalid_input');
    const r = { title: text(body.title, 40, true), subject: oneOf(body.subject, homeworkSubjects), mode,
      onlineKind: mode === 'ONLINE' ? oneOf(body.onlineKind, onlineKinds) : null,
      durationMinutes: optionalInteger(body.durationMinutes, 1, 120), quantity: optionalInteger(body.quantity, 1, 200),
      active: body.active == null ? true : bool(body.active), sortOrder: body.sortOrder == null ? 0 : integer(body.sortOrder, 0, 1000) };
    if (r.active) {
      const others = q('SELECT COUNT(*) AS n FROM routines WHERE child_id = ? AND active = 1 AND id != ?').get(child.id, id).n;
      if (others >= 5) fail(409, 'routine_limit');
    }
    if (existing) {
      q(`UPDATE routines SET title = ?, subject = ?, mode = ?, online_kind = ?, duration_minutes = ?, quantity = ?, weekdays = ?, active = ?,
        sort_order = ?, updated_at = ?, version = version + 1 WHERE id = ?`).run(r.title, r.subject, r.mode, r.onlineKind, r.durationMinutes,
        r.quantity, json(weekdays), r.active ? 1 : 0, r.sortOrder, iso(), id);
    } else {
      q(`INSERT INTO routines (id, family_id, child_id, title, subject, mode, online_kind, duration_minutes, quantity, weekdays, active,
        sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, familyId, child.id, r.title, r.subject,
        r.mode, r.onlineKind, r.durationMinutes, r.quantity, json(weekdays), r.active ? 1 : 0, r.sortOrder, iso(), iso());
    }
    record(familyId, 'routine', id);
    return serializeRoutine(q('SELECT * FROM routines WHERE id = ?').get(id));
  }));

  route('DELETE', '/v1/routines/:id', PARENT, ({ familyId, params }) => transaction(db, () => {
    const routine = q('SELECT * FROM routines WHERE id = ? AND family_id = ?').get(uuid(params.id), familyId) ?? fail(404, 'routine_not_found');
    // Past check-ins stay as history; today's untouched item goes away with the routine.
    for (const hw of q("SELECT * FROM homework WHERE routine_id = ? AND date = ? AND status = 'NOT_STARTED'").all(routine.id, today(familyId).date)) deleteHomeworkRows(familyId, hw);
    q('DELETE FROM routines WHERE id = ?').run(routine.id);
    record(familyId, 'routine', routine.id, 'DELETE');
    return { ok: true };
  }));

  route('POST', '/v1/homework/:id/submissions', ANY, ({ familyId, params, body }) => transaction(db, () => {
    const hw = homeworkIn(familyId, params.id);
    const id = uuid(body.id);
    const existing = q('SELECT * FROM submissions WHERE id = ?').get(id);
    if (existing) return existing.homework_id === hw.id ? serializeHomework(hw) : fail(409, 'id_conflict');
    if (!['NOT_STARTED', 'NEEDS_CORRECTION'].includes(hw.status)) fail(409, 'not_submittable');
    const fileIds = uuidList(body.fileIds ?? [], 6);
    const durationSeconds = optionalInteger(body.durationSeconds, 0, 6 * 3600);
    if (hw.mode === 'OFFLINE') {
      if (!fileIds.length) fail(400, 'photo_required');
      filesIn(familyId, fileIds, ['IMAGE']);
    }
    if (hw.online_kind === 'RECORDING') {
      if (fileIds.length !== 1) fail(400, 'recording_required');
      filesIn(familyId, fileIds, ['AUDIO']);
    }
    if (hw.online_kind === 'VIDEO') {
      if (fileIds.length !== 1) fail(400, 'video_required');
      filesIn(familyId, fileIds, ['VIDEO']);
    }
    if (hw.online_kind === 'TIMER') {
      if (fileIds.length) fail(400, 'invalid_input');
      if (hw.duration_minutes && (durationSeconds ?? 0) < hw.duration_minutes * 60) fail(409, 'duration_not_met');
    }
    // Device time is trusted (one family), so a submission queued offline is judged by when it was made, never in the future.
    const claimed = Date.parse(typeof body.submittedAt === 'string' ? body.submittedAt : '');
    const submittedMs = Number.isFinite(claimed) ? Math.min(claimed, now()) : now();
    const f = family(familyId), rules = rulesFor(familyId);
    const local = localParts(submittedMs, f.timezone);
    const onTime = local.date < hw.date || (local.date === hw.date && local.time <= rules.finishTime);
    const attempt = (q('SELECT MAX(attempt) AS n FROM submissions WHERE homework_id = ?').get(hw.id).n ?? 0) + 1;
    q(`INSERT INTO submissions (id, family_id, homework_id, attempt, file_ids, duration_seconds, submitted_at, received_at, on_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, familyId, hw.id, attempt, json(fileIds), durationSeconds,
      new Date(submittedMs).toISOString(), iso(), onTime ? 1 : 0);
    // A timer has nothing for a parent to look at, so it completes on submission.
    const status = hw.online_kind === 'TIMER' ? 'REVIEWED' : 'SUBMITTED';
    q('UPDATE homework SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(status, iso(), hw.id);
    record(familyId, 'homework', hw.id);
    if (attempt === 1 && hw.source === 'ROUTINE') {
      credit(familyId, hw.child_id, rules.checkin, 'CHECKIN', hw.id);
      const routine = q('SELECT * FROM routines WHERE id = ?').get(hw.routine_id);
      const days = routine ? streak(routine, hw.date) : 0;
      if (days > 0 && days % 7 === 0) credit(familyId, hw.child_id, rules.streak7, 'STREAK7', `${routine.id}:${hw.date}`);
    } else if (attempt === 1 && onTime) {
      credit(familyId, hw.child_id, rules.onTime, 'ON_TIME', hw.id);
    }
    return serializeHomework(q('SELECT * FROM homework WHERE id = ?').get(hw.id));
  }));

  route('POST', '/v1/submissions/:id/review', PARENT, ({ familyId, params, body }) => transaction(db, () => {
    const submission = q('SELECT * FROM submissions WHERE id = ? AND family_id = ?').get(uuid(params.id), familyId) ?? fail(404, 'submission_not_found');
    const hw = homeworkIn(familyId, submission.homework_id);
    const latest = q('SELECT MAX(attempt) AS n FROM submissions WHERE homework_id = ?').get(hw.id).n;
    if (submission.attempt !== latest) fail(409, 'not_latest_submission');
    if (hw.status !== 'SUBMITTED' || q('SELECT 1 FROM reviews WHERE submission_id = ?').get(submission.id)) fail(409, 'already_reviewed');
    const grade = oneOf(body.grade, ['EXCELLENT', 'GOOD', 'FAIR', 'TRY_AGAIN']);
    const requireCorrection = body.requireCorrection == null ? false : bool(body.requireCorrection);
    const annotations = filesIn(familyId, uuidList(body.annotationFileIds ?? [], 12), ['PNG', 'DATA']);
    q(`INSERT INTO reviews (id, family_id, submission_id, homework_id, grade, comment, require_correction, annotation_file_ids, reviewed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), familyId, submission.id, hw.id, grade, text(body.comment, 500),
      requireCorrection ? 1 : 0, json(annotations), iso());
    q('UPDATE homework SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(requireCorrection ? 'NEEDS_CORRECTION' : 'REVIEWED', iso(), hw.id);
    record(familyId, 'homework', hw.id);
    // Grade rewards never go down; a better grade after a correction tops up the difference.
    const earned = q("SELECT COALESCE(SUM(minutes), 0) AS n FROM reward_ledger WHERE reason = 'GRADE' AND ref_id LIKE ? AND family_id = ?").get(`${hw.id}:%`, familyId).n;
    credit(familyId, hw.child_id, gradePoints(rulesFor(familyId), grade) - earned, 'GRADE', `${hw.id}:${submission.attempt}`);
    return serializeHomework(q('SELECT * FROM homework WHERE id = ?').get(hw.id));
  }));

  route('GET', '/v1/reward-rules', ANY, ({ familyId }) => rulesFor(familyId));
  route('PUT', '/v1/reward-rules', PARENT, ({ familyId, body }) => {
    const rules = validateRules(body);
    q('INSERT INTO reward_rules (family_id, rules) VALUES (?, ?) ON CONFLICT (family_id) DO UPDATE SET rules = excluded.rules').run(familyId, json(rules));
    record(familyId, 'rules', familyId);
    return rules;
  });

  function rewardSummary(familyId, childId) {
    const { date } = today(familyId);
    const sum = (sql, ...args) => q(sql).get(...args).n;
    return {
      childId,
      balance: sum('SELECT COALESCE(SUM(minutes), 0) AS n FROM reward_ledger WHERE child_id = ?', childId),
      earnedToday: sum('SELECT COALESCE(SUM(minutes), 0) AS n FROM reward_ledger WHERE child_id = ? AND local_date = ? AND minutes > 0', childId, date),
      // Time the child played (SPEND) or a parent recorded as played (USED) counts toward the daily cap; a penalty (ADJUST) does not.
      usedToday: -sum("SELECT COALESCE(SUM(minutes), 0) AS n FROM reward_ledger WHERE child_id = ? AND local_date = ? AND reason IN ('SPEND', 'USED')", childId, date),
      entries: q('SELECT * FROM reward_ledger WHERE child_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50').all(childId)
        .map(e => ({ id: e.id, minutes: e.minutes, reason: e.reason, refId: e.ref_id, note: e.note, date: e.local_date, createdAt: e.created_at }))
    };
  }

  route('GET', '/v1/rewards', ANY, ({ familyId, query }) => rewardSummary(familyId, childIn(familyId, query.get('childId')).id));

  // A parent adds (minutes > 0) or takes away (minutes < 0) reward time by hand, with an optional note the child sees.
  // Taking time away is either a penalty (ADJUST) or, with `countsAsUsed`, time the child already used some other way,
  // e.g. on the TV (USED): that counts toward today's "used" and the daily cap like a session would.
  // Taking away more than the balance leaves it negative: what the child earns next pays that back first.
  route('POST', '/v1/rewards/adjustments', PARENT, ({ familyId, body }) => transaction(db, () => {
    const id = uuid(body.id);
    const child = childIn(familyId, body.childId);
    const minutes = integer(body.minutes, -240, 240);
    if (!minutes) fail(400, 'invalid_input');
    const countsAsUsed = body.countsAsUsed == null ? false : bool(body.countsAsUsed);
    if (countsAsUsed && minutes > 0) fail(400, 'invalid_input');
    const note = text(body.note, 50);
    // A retry of the same request (same id) is not counted twice.
    if (!q("SELECT 1 FROM reward_ledger WHERE reason IN ('ADJUST', 'USED') AND ref_id = ? AND family_id = ?").get(id, familyId)) {
      q(`INSERT INTO reward_ledger (id, family_id, child_id, minutes, reason, ref_id, note, local_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), familyId, child.id, minutes, countsAsUsed ? 'USED' : 'ADJUST', id, note, today(familyId).date, iso());
      record(familyId, 'reward', child.id);
    }
    return rewardSummary(familyId, child.id);
  }));

  route('POST', '/v1/rewards/sessions', ANY, ({ familyId, body }) => transaction(db, () => {
    const id = uuid(body.id);
    const child = childIn(familyId, body.childId);
    const minutes = integer(body.minutes, 1, 60);
    const previous = q("SELECT * FROM reward_ledger WHERE reason = 'SPEND' AND ref_id = ? AND family_id = ?").get(id, familyId);
    if (previous) return { id, minutes: -previous.minutes, endsAt: new Date(Date.parse(previous.created_at) - previous.minutes * 60_000).toISOString() };
    const rules = rulesFor(familyId);
    const local = today(familyId);
    if (local.time < rules.windowStart || local.time >= rules.windowEnd) fail(409, 'outside_window');
    if (rules.requireAllSubmitted) {
      materializeRoutines(familyId);
      const pending = q("SELECT COUNT(*) AS n FROM homework WHERE child_id = ? AND date = ? AND status IN ('NOT_STARTED', 'NEEDS_CORRECTION')").get(child.id, local.date).n;
      if (pending) fail(409, 'homework_pending');
    }
    const summary = rewardSummary(familyId, child.id);
    if (summary.usedToday + minutes > rules.dailyCap) fail(409, 'daily_cap');
    if (summary.balance < minutes) fail(409, 'insufficient_balance');
    q(`INSERT INTO reward_ledger (id, family_id, child_id, minutes, reason, ref_id, local_date, created_at) VALUES (?, ?, ?, ?, 'SPEND', ?, ?, ?)`)
      .run(randomUUID(), familyId, child.id, -minutes, id, local.date, iso());
    record(familyId, 'reward', child.id);
    return { id, minutes, endsAt: new Date(now() + minutes * 60_000).toISOString() };
  }));

  // `wait` (seconds, ≤25): with nothing new yet, hold the request until the family's next change or the time runs out.
  route('GET', '/v1/changes', ANY, async ({ familyId, query, signal }) => {
    const since = Number(query.get('since') ?? 0), wait = Number(query.get('wait') ?? 0);
    if (!Number.isInteger(since) || since < 0 || !Number.isInteger(wait) || wait < 0) fail(400, 'invalid_input');
    const read = () => q('SELECT seq, entity, entity_id, op FROM changes WHERE family_id = ? AND seq > ? ORDER BY seq LIMIT 501').all(familyId, since);
    let rows = read();
    if (!rows.length && wait > 0 && !closed) { await nextChange(familyId, Math.min(wait, 25) * 1000, signal); if (!closed) rows = read(); }
    const page = rows.slice(0, 500);
    return { changes: page.map(c => ({ seq: c.seq, entity: c.entity, id: c.entity_id, op: c.op })),
      next: page.at(-1)?.seq ?? since, hasMore: rows.length > 500 };
  });

  // Files are uploaded and downloaded as raw bytes, not JSON.
  async function putFile(req, ctx, id) {
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const spec = fileKinds[type] ?? fail(415, 'unsupported_file_type');
    if (Number(req.headers?.['content-length']) > spec.max) fail(413, 'body_too_large');
    // Streamed to disk as it arrives: a video can be a few hundred MB.
    const dir = join(dataDir, 'files', ctx.familyId);
    mkdirSync(dir, { recursive: true });
    const part = join(dir, `${id}.${randomUUID()}.part`);
    const digest = createHash('sha256');
    let size = 0, head = Buffer.alloc(0);
    const out = createWriteStream(part);
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > spec.max) fail(413, 'body_too_large');
        if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
        digest.update(chunk);
        if (!out.write(chunk)) await once(out, 'drain');
      }
      await new Promise((resolve, reject) => out.end(error => (error ? reject(error) : resolve())));
      if (!size || !spec.check(head)) fail(400, 'invalid_file');
    } catch (error) {
      out.destroy();
      rmSync(part, { force: true });
      throw error;
    }
    const sha = digest.digest('hex');
    const existing = q('SELECT * FROM files WHERE id = ?').get(id);
    if (existing) {
      rmSync(part, { force: true });
      if (existing.family_id !== ctx.familyId || existing.sha256 !== sha) fail(409, 'id_conflict');
      // Sending the same file again (a queued submission retrying) marks it as in use now, so sweepFiles keeps it
      // until the submission that follows the upload arrives.
      q('UPDATE files SET created_at = ? WHERE id = ?').run(iso(), id);
      return { id, kind: existing.kind, bytes: existing.bytes };
    }
    renameSync(part, join(dir, id));
    q('INSERT INTO files (id, family_id, kind, mime, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, ctx.familyId, spec.kind, type, size, sha, iso());
    return { id, kind: spec.kind, bytes: size };
  }

  /**
   * A small JPEG of a photo, made by the app that uploaded it (Node has no image decoder): lists show it instead of
   * the full page. Optional: a photo from an older app has none, and the client then loads the photo itself.
   */
  async function putThumb(req, ctx, id) {
    const row = q('SELECT * FROM files WHERE id = ? AND family_id = ?').get(id, ctx.familyId) ?? fail(404, 'file_not_found');
    if (row.kind !== 'IMAGE') fail(400, 'invalid_file_kind');
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'image/jpeg') fail(415, 'unsupported_file_type');
    const bytes = await readBody(req, THUMB_MAX);
    if (!bytes.length || !fileKinds['image/jpeg'].check(bytes)) fail(400, 'invalid_file');
    const dir = join(dataDir, 'files', ctx.familyId);
    const part = join(dir, `${id}.${randomUUID()}.part`);
    writeFileSync(part, bytes);
    renameSync(part, join(dir, `${id}.thumb`));
    return { id, bytes: bytes.length };
  }

  function getThumb(res, ctx, id) {
    q('SELECT id FROM files WHERE id = ? AND family_id = ?').get(id, ctx.familyId) ?? fail(404, 'file_not_found');
    const path = join(dataDir, 'files', ctx.familyId, `${id}.thumb`);
    let size;
    try { size = statSync(path).size; } catch { fail(404, 'thumb_not_found'); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': size, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    createReadStream(path).pipe(res);
  }

  /** Supports a single byte range, so a video can play while it downloads. */
  function getFile(req, res, ctx, id) {
    const row = q('SELECT * FROM files WHERE id = ? AND family_id = ?').get(id, ctx.familyId) ?? fail(404, 'file_not_found');
    const path = join(dataDir, 'files', ctx.familyId, row.id);
    const headers = { 'Content-Type': row.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      const last = row.bytes - 1;
      const start = range[1] ? Number(range[1]) : Math.max(0, row.bytes - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), last) : last;
      if (start > end || start > last) {
        res.writeHead(416, { 'Content-Range': `bytes */${row.bytes}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${row.bytes}`, 'Content-Length': end - start + 1 });
      return createReadStream(path, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': row.bytes });
    createReadStream(path).pipe(res);
  }

  function authenticate(req) {
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) fail(401, 'unauthorized');
    const device = q('SELECT * FROM devices WHERE token_hash = ? AND revoked_at IS NULL').get(hash(header.slice(7)));
    if (!device) fail(401, 'unauthorized');
    return touch(device);
  }
  function touch(device) {
    const recent = (deviceRequests.get(device.id) ?? []).filter(t => now() - t < 60_000);
    if (recent.length >= 300) fail(429, 'rate_limited');
    recent.push(now());
    deviceRequests.set(device.id, recent);
    if (!device.last_seen_at || now() - Date.parse(device.last_seen_at) > 60_000) q('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(iso(), device.id);
    return { device, familyId: device.family_id, role: device.role };
  }

  async function handle(req, res) {
    const send = (status, body) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(json(body));
    };
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    try {
      const url = new URL(req.url, 'http://localhost');
      const file = url.pathname.match(/^\/v1\/files\/([^/]+)(\/thumb)?$/);
      if (file) {
        const ctx = authenticate(req);
        const id = uuid(file[1]);
        if (file[2]) {
          if (req.method === 'PUT') return send(200, await putThumb(req, ctx, id));
          if (req.method === 'GET') return getThumb(res, ctx, id);
        } else {
          if (req.method === 'PUT') return send(200, await putFile(req, ctx, id));
          if (req.method === 'GET') return getFile(req, res, ctx, id);
        }
        fail(405, 'method_not_allowed');
      }
      let matched = null, params = {};
      for (const r of routes) {
        const m = url.pathname.match(r.pattern);
        if (!m) continue;
        if (r.method !== req.method) { matched ??= 'wrong_method'; continue; }
        matched = r; params = Object.fromEntries(r.keys.map((key, i) => [key, decodeURIComponent(m[i + 1])]));
        break;
      }
      if (!matched) fail(404, 'not_found');
      if (matched === 'wrong_method') fail(405, 'method_not_allowed');
      const ctx = matched.roles ? authenticate(req) : {};
      if (matched.roles && !matched.roles.includes(ctx.role)) fail(403, 'forbidden');
      let body = {};
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'json_required');
        try { body = JSON.parse((await readBody(req, 1_000_000)).toString('utf8') || '{}'); } catch (e) { if (e instanceof ApiError) throw e; fail(400, 'invalid_json'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'invalid_json');
      }
      send(200, await matched.handler({ ...ctx, params, body, query: url.searchParams, signal: controller.signal }));
    } catch (error) {
      if (error instanceof ApiError) return send(error.status, { error: error.message });
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return send(504, { error: 'timeout' });
      console.error('api error', error?.code ?? error?.name);
      send(500, { error: 'internal' });
    }
  }

  /** The device for a WebSocket upgrade's credential, or null. Same rate limit as HTTP requests. */
  function deviceFor(req) {
    try { return authenticate(req); } catch { return null; }
  }

  /**
   * What the voice teacher knows about a child: name and grade, recent and upcoming homework with status and the
   * parent's latest review, the mistake book's weak points, and the teacher's own memory (`teacherMemoryOf`).
   */
  function learnerContext(familyId, childId) {
    const row = q('SELECT * FROM children WHERE id = ? AND family_id = ?').get(childId, familyId);
    if (!row) return null;
    materializeRoutines(familyId);
    const { date } = today(familyId);
    const items = q(`SELECT * FROM homework WHERE family_id = ? AND child_id = ? AND date BETWEEN ? AND ?
      ORDER BY date DESC, created_at DESC LIMIT 30`).all(familyId, row.id, addDays(date, -7), addDays(date, 1));
    const homework = items.map(h => {
      const review = q(`SELECT r.* FROM reviews r JOIN submissions s ON s.id = r.submission_id WHERE r.homework_id = ?
        ORDER BY s.attempt DESC LIMIT 1`).get(h.id);
      return { date: h.date, dueDate: h.due_date, subject: h.subject, content: h.content.slice(0, 300), status: h.status,
        ...(review ? { review: { grade: review.grade, comment: review.comment.slice(0, 200), requireCorrection: !!review.require_correction } } : {}) };
    });
    const memory = teacherMemoryOf(familyId, row.id);
    const { weak, practised } = practiceSummary(row.id);
    return { child: { id: row.id, name: row.name, grade: row.grade }, today: date, homework, memory,
      practice: { weak: weak.slice(0, 12), practised } };
  }

  /**
   * The mistake book for a child: per knowledge point its attempts and wrong answers (last 90 days), and whether it is
   * weak (a wrong answer among its latest three). `weak` comes first, most recent first; `points` is every point.
   */
  function practiceSummary(childId) {
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const byPoint = practiceByPoint(childId, null, since);
    const points = [...byPoint].map(([point, records]) => ({ point, subject: records[0].subject, skill: records[0].skill,
      attempts: records.length, wrong: records.filter(r => !r.correct).length,
      weak: records.slice(0, 3).some(r => !r.correct), lastAt: records[0].createdAt,
      lastWrong: records.find(r => !r.correct)?.given ?? null }));
    points.sort((a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0));
    // What each skill's board shows of the record, e.g. the times table's lit and weak cells: {times_table: {"3x7": "weak"}}.
    const marks = Object.fromEntries(skills.filter(skill => skill.marks).map(skill =>
      [skill.id, skill.marks(new Map([...byPoint].filter(([, records]) => records[0].skill === skill.id)))]));
    return { weak: points.filter(p => p.weak), practised: points.length, points, marks };
  }

  /** A child's practice records grouped by point, newest first (optionally one skill's, since a time). */
  function practiceByPoint(childId, skill = null, since = '') {
    const rows = q(`SELECT * FROM practice_records WHERE child_id = ? AND (? IS NULL OR skill = ?) AND created_at >= ?
      ORDER BY created_at DESC, rowid DESC LIMIT 2000`).all(childId, skill, skill, since);
    const byPoint = new Map();
    for (const r of rows) {
      if (!byPoint.has(r.point)) byPoint.set(r.point, []);
      byPoint.get(r.point).push({ subject: r.subject, skill: r.skill, question: r.question, given: r.given,
        correct: !!r.correct, createdAt: r.created_at });
    }
    return byPoint;
  }

  /** One answer the voice teacher's skill checked (skills/index.mjs `checkAnswer`), into the mistake book. */
  function recordPractice(familyId, childId, result) {
    if (closed || !result?.answered || !q('SELECT 1 FROM children WHERE id = ? AND family_id = ?').get(childId, familyId)) return false;
    q(`INSERT INTO practice_records (id, family_id, child_id, subject, skill, point, question, given, correct, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), familyId, childId, result.subject, result.skill,
      result.point.slice(0, 60), result.question.slice(0, 60), String(result.given ?? '').slice(0, 20), result.correct ? 1 : 0, iso());
    return true;
  }

  /**
   * The voice teacher's memory of a child (memory.mjs): profile, knowledge points (most recently seen first, dates
   * local), the latest conversation summaries, and the old single card if it has not been folded in yet.
   */
  function teacherMemoryOf(familyId, childId) {
    const { timezone } = family(familyId);
    const row = q('SELECT * FROM child_profiles WHERE child_id = ?').get(childId);
    const legacy = q('SELECT * FROM teacher_memory WHERE child_id = ?').get(childId);
    const points = q('SELECT * FROM knowledge_points WHERE child_id = ? ORDER BY last_seen DESC, rowid DESC LIMIT ?').all(childId, MAX_POINTS)
      .map(p => ({ id: p.id, subject: p.subject, point: p.point, status: p.status, note: p.note, seen: p.seen,
        firstSeen: p.first_seen, lastSeen: p.last_seen }));
    const sessions = q('SELECT * FROM teacher_sessions WHERE child_id = ? ORDER BY ended_at DESC, rowid DESC LIMIT ?').all(childId, MAX_SESSIONS)
      .map(s => ({ id: s.id, date: localParts(Date.parse(s.ended_at), timezone).date, startedAt: s.started_at, endedAt: s.ended_at,
        turns: s.turns, summary: s.summary, next: s.next_step }));
    const updated = [row?.updated_at, legacy?.updated_at].filter(Boolean).sort().pop() ?? null;
    return { profile: JSON.parse(row?.profile ?? '{}'), locked: list(row?.locked), forgotten: list(row?.forgotten), points, sessions,
      legacyCard: legacy?.card ?? '', conversations: (row?.conversations ?? 0) + (legacy?.sessions ?? 0), updatedAt: updated };
  }

  function forgetTeacherMemory(childId) {
    for (const table of ['teacher_memory', 'child_profiles', 'knowledge_points', 'teacher_sessions']) q(`DELETE FROM ${table} WHERE child_id = ?`).run(childId);
  }

  /**
   * After a conversation: applies the teacher's memory update (memory.mjs `parseMemory`): the profile merged (fields and
   * items the parent set stay), each knowledge point it saw upserted, the conversation's summary added. The old card,
   * which the update was written from, is folded in and deleted. Keeps at most MAX_POINTS points (mastered and
   * long-unseen go first) and MAX_SESSIONS summaries. Returns false when the child is gone.
   */
  function saveTeacherMemory(familyId, childId, update, { startedAt = iso(), turns = 0 } = {}) {
    if (closed || !update || !q('SELECT 1 FROM children WHERE id = ? AND family_id = ?').get(childId, familyId)) return false;
    const { date } = today(familyId);
    return transaction(db, () => {
      const memory = teacherMemoryOf(familyId, childId);
      const profile = mergeProfile(memory.profile, update.profile, { locked: memory.locked, forgotten: memory.forgotten, today: date });
      const folded = q('SELECT sessions FROM teacher_memory WHERE child_id = ?').get(childId)?.sessions ?? 0;
      q(`INSERT INTO child_profiles (child_id, family_id, profile, conversations, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (child_id) DO UPDATE SET profile = excluded.profile, conversations = conversations + excluded.conversations,
        updated_at = excluded.updated_at`).run(childId, familyId, json(profile), 1 + folded, iso());
      q('DELETE FROM teacher_memory WHERE child_id = ?').run(childId);
      for (const p of update.points ?? []) {
        q(`INSERT INTO knowledge_points (id, family_id, child_id, subject, point, status, note, seen, first_seen, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT (child_id, subject, point) DO UPDATE SET status = excluded.status,
          note = CASE WHEN excluded.note = '' THEN note ELSE excluded.note END, seen = seen + 1, last_seen = excluded.last_seen`)
          .run(randomUUID(), familyId, childId, p.subject, p.point, p.status, p.note, date, date);
      }
      q(`DELETE FROM knowledge_points WHERE id IN (SELECT id FROM knowledge_points WHERE child_id = ?
        ORDER BY status = 'mastered' DESC, last_seen ASC, rowid ASC LIMIT max(0, (SELECT count(*) FROM knowledge_points WHERE child_id = ?) - ?))`)
        .run(childId, childId, MAX_POINTS);
      if (update.session) {
        q(`INSERT INTO teacher_sessions (id, family_id, child_id, started_at, ended_at, turns, summary, next_step)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), familyId, childId, startedAt, iso(), turns, update.session.summary, update.session.next);
        q(`DELETE FROM teacher_sessions WHERE child_id = ? AND id NOT IN (SELECT id FROM teacher_sessions WHERE child_id = ?
          ORDER BY ended_at DESC, rowid DESC LIMIT ?)`).run(childId, childId, MAX_SESSIONS);
      }
      return true;
    });
  }

  const unreadAlerts = familyId => q(`SELECT a.*, c.name AS child_name FROM teacher_alerts a JOIN children c ON c.id = a.child_id
    WHERE a.family_id = ? AND a.read_at IS NULL ORDER BY a.created_at DESC, a.rowid DESC LIMIT 20`).all(familyId)
    .map(a => ({ id: a.id, childId: a.child_id, childName: a.child_name, kind: a.kind, words: a.words, createdAt: a.created_at }));

  /** The voice teacher heard that a child may be at risk: every parent device sees it in `/v1/me` until one dismisses it. */
  function saveTeacherAlert(familyId, childId, kind, words) {
    if (closed || !q('SELECT 1 FROM children WHERE id = ? AND family_id = ?').get(childId, familyId)) return null;
    const id = randomUUID();
    q('INSERT INTO teacher_alerts (id, family_id, child_id, kind, words, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, familyId, childId, kind, words, iso());
    record(familyId, 'alert', id);
    return id;
  }

  let closed = false;
  function close() {
    closed = true;
    for (const waiting of waiters.values()) for (const resolve of waiting) resolve();
    waiters.clear();
    db.close();
  }

  /**
   * The child's voiceprint setting as it is now (a parent may change it during a conversation).
   * @param {string} childId
   * @returns {{enabled: boolean, embedding: Float32Array | null, updatedAt: string | null}} `embedding` is the decrypted
   *   voiceprint, null before enrolling or when the current key does not open it
   */
  function voiceprintFor(childId) {
    const row = q('SELECT enabled, embedding, updated_at FROM voiceprints WHERE child_id = ?').get(childId);
    return { enabled: !!row?.enabled, embedding: voiceprint?.open(row?.embedding ?? null, childId) ?? null, updatedAt: row?.updated_at ?? null };
  }

  /**
   * The child finished enrolling: store their voiceprint, encrypted.
   * @param {string} familyId
   * @param {string} childId
   * @param {ArrayLike<number>} embedding the voiceprint vector
   * @returns {boolean} false when the child is gone, a parent turned voiceprint off meanwhile, or there is no engine
   */
  function saveVoiceprint(familyId, childId, embedding) {
    if (closed || !voiceprint || !q('SELECT 1 FROM children WHERE id = ? AND family_id = ?').get(childId, familyId)) return false;
    return q('UPDATE voiceprints SET embedding = ?, enrolled_at = ?, updated_at = ? WHERE child_id = ? AND family_id = ? AND enabled = 1')
      .run(voiceprint.seal(embedding, childId), iso(), iso(), childId, familyId).changes > 0;
  }

  /** Records seconds spent in one voice teacher session under the family's local date (Phase 3 compliance). */
  function recordTeacherUsage(familyId, childId, seconds) {
    const secs = Math.max(0, Math.min(4 * 3600, Math.round(Number(seconds) || 0)));
    if (closed || secs <= 0 || !q('SELECT 1 FROM children WHERE id = ? AND family_id = ?').get(childId, familyId)) return;
    const { date } = today(familyId);
    q(`INSERT INTO teacher_usage (child_id, family_id, local_date, seconds, sessions, updated_at) VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT (child_id, local_date) DO UPDATE SET seconds = seconds + excluded.seconds, sessions = sessions + 1, updated_at = excluded.updated_at`)
      .run(childId, familyId, date, secs, iso());
  }

  return { handle, db, deviceFor, learnerContext, voiceprintFor, saveVoiceprint, teacherSettingsFor, recordTeacherUsage,
    saveTeacherMemory, saveTeacherAlert, recordPractice, practiceByPoint, sweepFiles, close };
}
