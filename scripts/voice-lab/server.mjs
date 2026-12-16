#!/usr/bin/env node
// 小熊老师声音实验室 (voice lab): a page on this Mac for recording family members reading prompts, and for labelling
// the conversation recordings downloaded from the server (how-to: docs/releases/phase1.md). Everything stays in the
// data folder on this Mac, outside the repository (default ~/littlebear-voice-lab), readable by this user only;
// nothing is uploaded anywhere.
//
//   node scripts/voice-lab/server.mjs [--data ~/littlebear-voice-lab] [--port 8791]
//   then open http://localhost:8791 (the microphone works on localhost only)
//
// Data folder:
//   prompted/<speaker>/<prompt id>.wav        read from voice-prompts.mjs; prompted/index.jsonl says who read what
//   captured/<child id>/<day>/<…>.wav + .json  conversation recordings from the server (unpack the download here)
//   labels.json                               what was really said in each captured sentence, and who said it
//   reports/                                  replay and voiceprint reports (they quote the children: keep them here)
import { createServer } from 'node:http';
import { chmodSync, closeSync, constants, createReadStream, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { promptsFor } from '../../server/eval/voice-prompts.mjs';
import { wavHeader } from '../../server/src/recordings.mjs';

const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string', default: '8791' } } });
const root = resolve((values.data ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
// Children's voices and words: readable by this user only, whatever the umask.
const PRIVATE_DIR = 0o700, PRIVATE_FILE = 0o600;
/** A folder of the lab's own, made if missing: never a link (whose target would be chmodded and written to). */
const privateDir = path => {
  mkdirSync(path, { recursive: true, mode: PRIVATE_DIR });
  if (!lstatSync(path).isDirectory()) throw new Error(`${relative(root, path) || path} is a link or a file, not a folder`);
  chmodSync(path, PRIVATE_DIR);
};
/** Whether a path is free to write: absent, or a regular file (not a link). */
const plainOrAbsent = path => { const info = lstatSync(path, { throwIfNoEntry: false }); return !info || info.isFile(); };
/** Writes a whole file by way of a new temporary one (0600, made exclusively), renamed over: a link there is replaced, not followed. */
const replaceFile = (path, content) => {
  const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  try { writeFileSync(temporary, content, { mode: PRIVATE_FILE, flag: 'wx' }); renameSync(temporary, path); }
  finally { rmSync(temporary, { force: true }); }
};
/** Appends a line to a file that is not a link (O_NOFOLLOW). */
const appendLine = (path, line) => {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, PRIVATE_FILE);
  try { writeSync(fd, line); } finally { closeSync(fd); }
};
const FOLDERS = ['prompted', 'captured', 'reports'];
const FILES = ['labels.json', 'replay.json'];
const MARKER = '.littlebear-voice-lab';

/**
 * Makes the data folder ready: a folder of its own. An existing folder holding anything but the lab's own files is
 * refused (pointing --data at a project or home folder must not change it). Only the lab's own folders and files are
 * tightened, including what an older version or an unpacked download left readable by others; links are left alone.
 */
function prepare() {
  const refuse = why => { console.error(why); process.exit(2); };
  const rootInfo = lstatSync(root, { throwIfNoEntry: false });
  if (rootInfo && !rootInfo.isDirectory()) refuse(`${root} 是一个链接或文件，不是目录。换一个目录：--data <新目录>`);
  const own = new Set([...FOLDERS, ...FILES, MARKER]);
  const present = existsSync(root) ? readdirSync(root) : [];
  const foreign = present.filter(name => !own.has(name) && !name.startsWith('labels.json.') && name !== '.DS_Store');
  if (!present.includes(MARKER) && foreign.length) {
    console.error(`${root} 里已经有别的东西（${foreign.slice(0, 3).join('、')}…），不是声音实验室自己的目录。换一个空目录：--data <新目录>`);
    process.exit(2);
  }
  // The lab's own folders and files must be what they say: a link among them could point anywhere.
  const linked = [...FOLDERS, ...FILES, MARKER].filter(name => lstatSync(join(root, name), { throwIfNoEntry: false })?.isSymbolicLink());
  if (linked.length) refuse(`${root} 里的 ${linked.join('、')} 是链接。把它换成真正的目录或文件再启动。`);
  privateDir(root);
  if (!existsSync(join(root, MARKER))) writeFileSync(join(root, MARKER), '小熊老师声音实验室的数据目录\n', { mode: PRIVATE_FILE, flag: 'wx' });
  const tighten = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      // Dirents describe the entry itself: a link is neither, so it is never followed or chmodded.
      if (entry.isDirectory()) { chmodSync(full, PRIVATE_DIR); tighten(full); } else if (entry.isFile()) chmodSync(full, PRIVATE_FILE);
    }
  };
  for (const folder of FOLDERS) { privateDir(join(root, folder)); tighten(join(root, folder)); }
  for (const file of FILES) if (lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile()) chmodSync(join(root, file), PRIVATE_FILE);
}
const here = import.meta.dirname;
const MAX_UPLOAD = 60 * 32_000;
/** A label's transcript: well over the 1,000 characters the server keeps of what it recognized. */
const MAX_LABEL = 4000;
const SPEAKER = /^[\p{Letter}\p{Number}_-]{1,24}$/u;
/** One reader, one folder: Kid1 and kid1 are the same reader (a Mac's disk does not tell them apart either). */
const speakerId = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

/**
 * A file the lab may read: `relative` names a regular file (not a link) with this extension under `folder`, and the
 * real path, links resolved, stays there too (an unpacked download could hold a link to anywhere). Returns the
 * canonical relative path and the full path, or null.
 */
function labFile(relative_, folder, extension) {
  if (typeof relative_ !== 'string' || !relative_) return null;
  const full = resolve(root, relative_);
  const base = join(root, folder) + sep;
  if (!full.startsWith(base) || !full.endsWith(extension)) return null;
  try {
    if (!lstatSync(full).isFile()) return null;
    if (!realpathSync(full).startsWith(join(realpathSync(root), folder) + sep)) return null;
  } catch { return null; }
  return { file: relative(root, full), full };
}
/**
 * A file of the lab's own, read only if it is a regular file (never through a link, never a FIFO that would block):
 * its text, or null when it is not there.
 */
function readOwn(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${relative(root, path)} 不能读（${error.code === 'ELOOP' ? '是一个链接' : error.code}）`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${relative(root, path)} 不是普通文件`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
/**
 * The labels: {} only when there are none yet. A labels.json that cannot be read or is not an object stops the page
 * with an error instead, so saving one label never replaces all the others.
 */
function readLabels() {
  const text = readOwn(labelsPath);
  if (text === null) return {};
  let labels;
  try { labels = JSON.parse(text); } catch { throw new Error('labels.json 不是有效的 JSON（手改过？）：先修好它，标注不会被覆盖'); }
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) throw new Error('labels.json 的内容不对：先修好它，标注不会被覆盖');
  return labels;
}
const writeJson = (path, value) => replaceFile(path, `${JSON.stringify(value, null, 2)}\n`);
const labelsPath = join(root, 'labels.json');

/**
 * A reader keeps the role they were first recorded with: the voiceprint curve enrolls children only, so a parent
 * recorded as a child (or the other way) would skew it. A reader in the wrong role is recorded under a new name.
 */
function roleClash(speaker, role) {
  const earlier = promptedIndex().find(row => speakerId(row.speaker) === speaker && row.role && row.role !== role);
  return earlier ? `${speaker} 之前是按${earlier.role === 'adult' ? '大人' : '孩子'}录的。换回原来的身份，或者用一个新名字重录` : null;
}

/** Every prompted recording, from prompted/index.jsonl (later lines for the same file win). */
export function promptedIndex(base = root) {
  const text = readOwn(join(base, 'prompted', 'index.jsonl'));
  if (text === null) return [];
  const byFile = new Map();
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const row = JSON.parse(line); byFile.set(row.file.toLowerCase(), row); } catch { /* a torn line */ } }
  return [...byFile.values()].filter(row => existsSync(join(base, row.file)));
}

/**
 * Every captured sentence (a .json beside a .wav under captured/), with its notes; read without blocking, and a
 * sidecar only when it is new or changed since the last listing (an export can hold tens of thousands).
 */
const sidecars = new Map(); // file → {mtime, meta}
export async function capturedList(base = root) {
  const out = [], seen = new Set();
  const walk = async dir => {
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full); // a link to a folder is not followed
      else if (entry.isFile() && entry.name.endsWith('.json')) {
        const wav = await lstat(full.replace(/\.json$/, '.wav')).catch(() => null);
        if (!wav?.isFile()) continue; // no audio, or a link
        const file = relative(base, full.replace(/\.json$/, '.wav'));
        // Removed since it was listed (a child's recordings deleted meanwhile): left out like a missing WAV.
        const notes = await lstat(full).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (!notes) continue;
        const { mtimeMs } = notes;
        let cached = sidecars.get(file);
        if (!cached || cached.mtime !== mtimeMs) {
          const meta = await readFile(full, 'utf8').then(JSON.parse).catch(() => ({}));
          cached = { mtime: mtimeMs, meta: meta && typeof meta === 'object' ? meta : {} };
          sidecars.set(file, cached);
        }
        seen.add(file);
        out.push({ file, meta: cached.meta });
      }
    }
  };
  await walk(join(base, 'captured'));
  for (const file of sidecars.keys()) if (!seen.has(file)) sidecars.delete(file);
  return out.sort(byName);
}
/**
 * By name, in code-unit order: the same order as the paging cursor's `s.file > after` (localeCompare is not).
 */
function byName(a, b) {
  if (a.file === b.file) return 0;
  return a.file < b.file ? -1 : 1;
}
/** The captured list, sorted, kept between pages: read again from disk only when the page asks (entering the tab, 刷新). */
let listed = null;
/**
 * One page of the captured list, with labels, after the cursor `after` (the last file the page has; empty for the
 * first page): labelling rows meanwhile never shifts it. `todo` leaves out labelled ones, except files in `keep`
 * (unsaved edits). `remaining` counts what the queue still holds after this page.
 */
async function capturedPage({ after, limit, todo, keep, refresh }) {
  if (refresh || !listed) listed = await capturedList();
  const labels = readLabels();
  const all = listed.map(s => ({ ...s, label: labels[s.file] ?? null }));
  const queue = todo ? all.filter(s => !s.label || keep.has(s.file)) : all;
  const rest = after ? queue.filter(s => s.file > after) : queue;
  return { root, total: all.length, labelled: all.filter(s => s.label).length, queued: queue.length,
    sentences: rest.slice(0, limit), remaining: Math.max(0, rest.length - limit) };
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  // No other page may show the lab in a frame and have its clicks land on the lab's buttons.
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

/**
 * A WAV, whole or the byte range asked for: Safari's player asks for ranges and gives up on a plain 200. Only the bytes
 * asked for are read, streamed from the file opened once (without following links), so a probe of a few bytes never
 * reads a whole recording and other requests are not held up.
 */
function sendAudio(req, res, path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let size;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a regular file');
    size = stat.size;
  } catch (error) { closeSync(fd); throw error; }
  const stream = (start, end) => {
    const reader = createReadStream(null, { fd, start, end, autoClose: true });
    reader.on('error', () => res.destroy());
    res.on('close', () => reader.destroy());
    reader.pipe(res);
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (!range || (!range[1] && !range[2])) {
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    if (!size) { closeSync(fd); return res.end(); }
    return stream(0, size - 1);
  }
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) { closeSync(fd); res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
  start = Math.max(0, start); end = Math.max(start, end);
  res.writeHead(206, { 'Content-Type': 'audio/wav', 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`,
    'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  stream(start, end);
}

/**
 * The request body, or null when it is over `max`: the rest is read and dropped rather than the stream destroyed, so
 * the page gets the 413 instead of a dropped connection.
 */
async function body(req, max) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size <= max) chunks.push(chunk); }
  return size > max ? null : Buffer.concat(chunks);
}

/**
 * Only this Mac's own page: the Host must be this port on localhost (a page on another site that renames itself to
 * 127.0.0.1 by DNS still says its own name here), and anything that writes must come from the lab's page.
 */
const ORIGINS = ['localhost', '127.0.0.1', '[::1]'].map(host => `${host}:${values.port}`);
const fromLab = req => ORIGINS.includes(String(req.headers.host ?? '').toLowerCase());
const writtenByLab = req => ORIGINS.some(host => req.headers.origin === `http://${host}`);

export const server = createServer(async (req, res) => {
  try {
    if (!fromLab(req)) return send(res, 421, { error: 'wrong host' });
    if (req.method !== 'GET' && !writtenByLab(req)) return send(res, 403, { error: 'not from the lab page' });
    const url = new URL(req.url ?? '/', 'http://localhost'); // a malformed target is a 400 below, not a crash
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, readFileSync(join(here, 'index.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/app.mjs') return send(res, 200, readFileSync(join(here, 'app.mjs')), 'text/javascript; charset=utf-8');
    // The same 16 kHz capture as the web teacher, so recordings here match what the teacher hears.
    if (req.method === 'GET' && url.pathname === '/capture-worklet.mjs') return send(res, 200, readFileSync(join(here, '../../web/teacher/capture-worklet.mjs')), 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/info') return send(res, 200, { root });
    if (req.method === 'GET' && url.pathname === '/api/prompts') {
      const speaker = speakerId(url.searchParams.get('speaker')), role = url.searchParams.get('role') === 'adult' ? 'adult' : 'child';
      if (roleClash(speaker, role)) return send(res, 409, { error: roleClash(speaker, role) });
      const done = new Set(promptedIndex().filter(row => speakerId(row.speaker) === speaker).map(row => row.prompt));
      return send(res, 200, { root, prompts: promptsFor(role).map(p => ({ ...p, done: done.has(p.id) })) });
    }
    if (req.method === 'POST' && url.pathname === '/api/prompted') {
      const speaker = speakerId(url.searchParams.get('speaker')), role = url.searchParams.get('role') === 'adult' ? 'adult' : 'child';
      // Only a prompt of this role's list: a child is never filed under an adult-only line, or the other way.
      const prompt = promptsFor(role).find(p => p.id === url.searchParams.get('prompt'));
      if (!SPEAKER.test(speaker) || !prompt) return send(res, 400, { error: 'bad speaker or prompt' });
      if (roleClash(speaker, role)) return send(res, 409, { error: roleClash(speaker, role) });
      const pcm = await body(req, MAX_UPLOAD);
      if (!pcm) return send(res, 413, { error: `一句最长 ${MAX_UPLOAD / 32_000} 秒` });
      if (pcm.length < 3200 || pcm.length % 2) return send(res, 400, { error: 'too short' });
      const file = join('prompted', speaker, `${prompt.id}.wav`);
      privateDir(join(root, 'prompted'));
      privateDir(dirname(join(root, file)));
      if (!plainOrAbsent(join(root, file)) || !plainOrAbsent(join(root, 'prompted', 'index.jsonl'))) return send(res, 400, { error: 'not a plain file' });
      replaceFile(join(root, file), Buffer.concat([wavHeader(pcm.length), pcm]));
      const row = { file, speaker, role, prompt: prompt.id, kind: prompt.kind, said: prompt.said, keywords: prompt.keywords ?? [],
        ...(prompt.before ? { before: prompt.before } : {}), ...(prompt.after ? { after: prompt.after } : {}), seconds: +(pcm.length / 32_000).toFixed(2), recordedAt: new Date().toISOString() };
      appendLine(join(root, 'prompted', 'index.jsonl'), `${JSON.stringify(row)}\n`);
      return send(res, 200, row);
    }
    if (req.method === 'GET' && url.pathname === '/api/captured') {
      const limit = Math.min(200, Math.max(1, Math.floor(Number(url.searchParams.get('limit') ?? 50)) || 50));
      const keep = new Set(url.searchParams.getAll('keep').slice(0, 200));
      return send(res, 200, await capturedPage({ after: url.searchParams.get('after') ?? '', limit, todo: url.searchParams.get('todo') === '1',
        keep, refresh: url.searchParams.get('refresh') === '1' }));
    }
    if (req.method === 'POST' && url.pathname === '/api/label') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'json only' });
      const text = await body(req, 40_000);
      if (!text) return send(res, 413, { error: 'too large' });
      const { file: asked, said, speaker, tags, skip } = JSON.parse(text.toString('utf8'));
      // Kept whole: a transcript too long is refused (the page keeps it as an unsaved draft), never cut short.
      if (String(said ?? '').length > MAX_LABEL) return send(res, 413, { error: `最多 ${MAX_LABEL} 个字` });
      // A captured sentence the lab lists: a WAV with its notes beside it, under its one canonical name.
      const found = labFile(asked, 'captured', '.wav');
      if (!found || !labFile(found.file.replace(/\.wav$/, '.json'), 'captured', '.json')) return send(res, 400, { error: 'bad file' });
      const { file } = found;
      const labels = readLabels();
      // What the request leaves out stays as it was: correcting a transcript keeps its tags and its skip.
      const before = labels[file] && typeof labels[file] === 'object' ? labels[file] : {};
      let kept = Array.isArray(before.tags) ? before.tags : [];
      if (Array.isArray(tags)) kept = tags;
      labels[file] = { said: String(said ?? before.said ?? ''), speaker: ['child', 'other'].includes(speaker) ? speaker : (before.speaker ?? 'child'),
        tags: kept.filter(t => typeof t === 'string').slice(0, 10), skip: skip === undefined ? Boolean(before.skip) : Boolean(skip),
        labelledAt: new Date().toISOString() };
      writeJson(labelsPath, labels);
      return send(res, 200, labels[file]);
    }
    if (req.method === 'GET' && url.pathname === '/audio') {
      const file = url.searchParams.get('file') ?? '';
      const found = labFile(file, 'prompted', '.wav') ?? labFile(file, 'captured', '.wav');
      if (!found) return send(res, 404, { error: 'not found' });
      return sendAudio(req, res, found.full);
    }
    send(res, 404, { error: 'not found' });
  } catch (error) { send(res, 400, { error: error.message }); }
});

// A path with spaces or Chinese is percent-encoded in import.meta.url.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  prepare();
  // Only this Mac: the page records voices and serves the family's recordings.
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`小熊老师声音实验室：http://localhost:${values.port}`);
    console.log(`数据目录：${root}`);
  });
}
