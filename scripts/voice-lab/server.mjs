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
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROMPTS, promptsFor } from '../../server/eval/voice-prompts.mjs';
import { wavHeader } from '../../server/src/recordings.mjs';

const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string', default: '8791' } } });
const root = resolve((values.data ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
// Children's voices and words: readable by this user only, whatever the umask or wherever --data points.
const PRIVATE_DIR = 0o700, PRIVATE_FILE = 0o600;
const privateDir = path => { mkdirSync(path, { recursive: true, mode: PRIVATE_DIR }); chmodSync(path, PRIVATE_DIR); };
privateDir(root);
for (const folder of ['prompted', 'captured', 'reports']) privateDir(join(root, folder));
/** Tightens what an older version or an unpacked download left readable by others (a mode applies only on creation). */
function tighten(dir) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) { chmodSync(full, PRIVATE_DIR); tighten(full); } else if (entry.isFile()) chmodSync(full, PRIVATE_FILE);
  }
}
tighten(root);
const here = import.meta.dirname;
const MAX_UPLOAD = 60 * 32_000;
const SPEAKER = /^[\p{Letter}\p{Number}_-]{1,24}$/u;
/** One reader, one folder: Kid1 and kid1 are the same reader (a Mac's disk does not tell them apart either). */
const speakerId = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

const inside = path => { const full = resolve(root, path); return full.startsWith(root + sep) ? full : null; };
const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };
const writeJson = (path, value) => { writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: PRIVATE_FILE }); renameSync(`${path}.tmp`, path); };
const labelsPath = join(root, 'labels.json');

/** Every prompted recording, from prompted/index.jsonl (later lines for the same file win). */
export function promptedIndex(base = root) {
  const path = join(base, 'prompted', 'index.jsonl');
  if (!existsSync(path)) return [];
  const byFile = new Map();
  for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { const row = JSON.parse(line); byFile.set(row.file.toLowerCase(), row); } catch { /* a torn line */ } }
  return [...byFile.values()].filter(row => existsSync(join(base, row.file)));
}

/** Every captured sentence (a .json beside a .wav under captured/), with its label if there is one. */
export function capturedList(base = root) {
  const labels = readJson(join(base, 'labels.json'), {});
  const out = [];
  const walk = dir => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.json') && existsSync(full.replace(/\.json$/, '.wav'))) {
        const file = relative(base, full.replace(/\.json$/, '.wav'));
        out.push({ file, meta: readJson(full, {}), label: labels[file] ?? null });
      }
    }
  };
  walk(join(base, 'captured'));
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

/** A WAV, whole or the byte range asked for: Safari's player asks for ranges and gives up on a plain 200. */
function sendAudio(req, res, path) {
  const file = readFileSync(path), size = file.length;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (!range || (!range[1] && !range[2])) {
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    return res.end(file);
  }
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
  start = Math.max(0, start); end = Math.max(start, end);
  res.writeHead(206, { 'Content-Type': 'audio/wav', 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`,
    'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  res.end(file.subarray(start, end + 1));
}

async function body(req, max) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('too large'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}

export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost'); // a malformed target is a 400 below, not a crash
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, readFileSync(join(here, 'index.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/app.mjs') return send(res, 200, readFileSync(join(here, 'app.mjs')), 'text/javascript; charset=utf-8');
    // The same 16 kHz capture as the web teacher, so recordings here match what the teacher hears.
    if (req.method === 'GET' && url.pathname === '/capture-worklet.mjs') return send(res, 200, readFileSync(join(here, '../../web/teacher/capture-worklet.mjs')), 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/info') return send(res, 200, { root });
    if (req.method === 'GET' && url.pathname === '/api/prompts') {
      const speaker = speakerId(url.searchParams.get('speaker')), role = url.searchParams.get('role') === 'adult' ? 'adult' : 'child';
      const done = new Set(promptedIndex().filter(row => speakerId(row.speaker) === speaker).map(row => row.prompt));
      return send(res, 200, { root, prompts: promptsFor(role).map(p => ({ ...p, done: done.has(p.id) })) });
    }
    if (req.method === 'POST' && url.pathname === '/api/prompted') {
      const speaker = speakerId(url.searchParams.get('speaker')), role = url.searchParams.get('role') === 'adult' ? 'adult' : 'child';
      const prompt = PROMPTS.find(p => p.id === url.searchParams.get('prompt'));
      if (!SPEAKER.test(speaker) || !prompt) return send(res, 400, { error: 'bad speaker or prompt' });
      const pcm = await body(req, MAX_UPLOAD);
      if (pcm.length < 3200 || pcm.length % 2) return send(res, 400, { error: 'too short' });
      const file = join('prompted', speaker, `${prompt.id}.wav`);
      privateDir(dirname(join(root, file)));
      writeFileSync(`${join(root, file)}.tmp`, Buffer.concat([wavHeader(pcm.length), pcm]), { mode: PRIVATE_FILE });
      renameSync(`${join(root, file)}.tmp`, join(root, file));
      const row = { file, speaker, role, prompt: prompt.id, kind: prompt.kind, said: prompt.said, keywords: prompt.keywords ?? [],
        ...(prompt.after ? { after: prompt.after } : {}), seconds: +(pcm.length / 32_000).toFixed(2), recordedAt: new Date().toISOString() };
      appendFileSync(join(root, 'prompted', 'index.jsonl'), `${JSON.stringify(row)}\n`, { mode: PRIVATE_FILE });
      return send(res, 200, row);
    }
    if (req.method === 'GET' && url.pathname === '/api/captured') return send(res, 200, { root, sentences: capturedList() });
    if (req.method === 'POST' && url.pathname === '/api/label') {
      const { file, said, speaker, tags, skip } = JSON.parse((await body(req, 20_000)).toString('utf8'));
      if (typeof file !== 'string' || !inside(file) || !file.startsWith(`captured${sep}`) || !existsSync(inside(file))) return send(res, 400, { error: 'bad file' });
      const labels = readJson(labelsPath, {});
      labels[file] = { said: String(said ?? '').slice(0, 500), speaker: ['child', 'other'].includes(speaker) ? speaker : 'child',
        tags: Array.isArray(tags) ? tags.filter(t => typeof t === 'string').slice(0, 10) : [], skip: Boolean(skip), labelledAt: new Date().toISOString() };
      writeJson(labelsPath, labels);
      return send(res, 200, labels[file]);
    }
    if (req.method === 'GET' && url.pathname === '/audio') {
      const file = url.searchParams.get('file') ?? '', full = inside(file);
      const allowed = [`prompted${sep}`, `captured${sep}`].some(folder => file.startsWith(folder));
      if (!full || !allowed || !full.endsWith('.wav') || !existsSync(full) || !statSync(full).isFile()) return send(res, 404, { error: 'not found' });
      return sendAudio(req, res, full);
    }
    send(res, 404, { error: 'not found' });
  } catch (error) { send(res, 400, { error: error.message }); }
});

// A path with spaces or Chinese is percent-encoded in import.meta.url.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Only this Mac: the page records voices and serves the family's recordings.
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`小熊老师声音实验室：http://localhost:${values.port}`);
    console.log(`数据目录：${root}`);
  });
}
