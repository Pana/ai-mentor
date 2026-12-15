#!/usr/bin/env node
// 小熊老师声音实验室 (voice lab): a page on this Mac for recording family members reading prompts, and for labelling
// the conversation recordings downloaded from the server (how-to: docs/releases/phase1.md). Everything stays in the data folder on this Mac, outside
// the repository (default ~/littlebear-voice-lab); nothing is uploaded anywhere.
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
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { PROMPTS, promptsFor } from '../../server/eval/voice-prompts.mjs';
import { wavHeader } from '../../server/src/recordings.mjs';

const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string', default: '8791' } } });
const root = resolve((values.data ?? join(homedir(), 'littlebear-voice-lab')).replace(/^~(?=$|\/)/, homedir()));
for (const folder of ['prompted', 'captured', 'reports']) mkdirSync(join(root, folder), { recursive: true });
const here = import.meta.dirname;
const MAX_UPLOAD = 60 * 32_000;
const SPEAKER = /^[\p{Letter}\p{Number}_-]{1,24}$/u;

const inside = path => { const full = resolve(root, path); return full.startsWith(root + sep) ? full : null; };
const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };
const writeJson = (path, value) => { writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`); renameSync(`${path}.tmp`, path); };
const labelsPath = join(root, 'labels.json');

/** Every prompted recording, from prompted/index.jsonl (later lines for the same file win). */
export function promptedIndex(base = root) {
  const path = join(base, 'prompted', 'index.jsonl');
  if (!existsSync(path)) return [];
  const byFile = new Map();
  for (const line of readFileSync(path, 'utf8').split('\n')) { if (!line.trim()) continue; try { const row = JSON.parse(line); byFile.set(row.file, row); } catch { /* a torn line */ } }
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

async function body(req, max) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('too large'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, readFileSync(join(here, 'index.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/app.mjs') return send(res, 200, readFileSync(join(here, 'app.mjs')), 'text/javascript; charset=utf-8');
    // The same 16 kHz capture as the web teacher, so recordings here match what the teacher hears.
    if (req.method === 'GET' && url.pathname === '/capture-worklet.mjs') return send(res, 200, readFileSync(join(here, '../../web/teacher/capture-worklet.mjs')), 'text/javascript; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/prompts') {
      const speaker = url.searchParams.get('speaker') ?? '', role = url.searchParams.get('role') === 'adult' ? 'adult' : 'child';
      const done = new Set(promptedIndex().filter(row => row.speaker === speaker).map(row => row.prompt));
      return send(res, 200, { root, prompts: promptsFor(role).map(p => ({ ...p, done: done.has(p.id) })) });
    }
    if (req.method === 'POST' && url.pathname === '/api/prompted') {
      const speaker = url.searchParams.get('speaker') ?? '', role = url.searchParams.get('role') === 'adult' ? 'adult' : 'child';
      const prompt = PROMPTS.find(p => p.id === url.searchParams.get('prompt'));
      if (!SPEAKER.test(speaker) || !prompt) return send(res, 400, { error: 'bad speaker or prompt' });
      const pcm = await body(req, MAX_UPLOAD);
      if (pcm.length < 3200 || pcm.length % 2) return send(res, 400, { error: 'too short' });
      const file = join('prompted', speaker, `${prompt.id}.wav`);
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), Buffer.concat([wavHeader(pcm.length), pcm]));
      const row = { file, speaker, role, prompt: prompt.id, kind: prompt.kind, said: prompt.said, keywords: prompt.keywords ?? [],
        seconds: +(pcm.length / 32_000).toFixed(2), recordedAt: new Date().toISOString() };
      appendFileSync(join(root, 'prompted', 'index.jsonl'), `${JSON.stringify(row)}\n`);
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
      const full = inside(url.searchParams.get('file') ?? '');
      if (!full || !full.endsWith('.wav') || !existsSync(full)) return send(res, 404, { error: 'not found' });
      return send(res, 200, readFileSync(full), 'audio/wav');
    }
    send(res, 404, { error: 'not found' });
  } catch (error) { send(res, 400, { error: error.message }); }
});

if (import.meta.url === `file://${process.argv[1]}`) {
  // Only this Mac: the page records voices and serves the family's recordings.
  server.listen(Number(values.port), '127.0.0.1', () => {
    console.log(`小熊老师声音实验室：http://localhost:${values.port}`);
    console.log(`数据目录：${root}`);
  });
}
