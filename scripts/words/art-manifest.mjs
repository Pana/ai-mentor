#!/usr/bin/env node
// 背单词的配图清单：哪些词有图，每张图的版本号（内容的 sha256 前 8 位，换图后地址跟着变，CDN 和浏览器不会拿旧图）。
// 图本身不进仓库（放 OSS，服务端用 WORDS_ART_BASE 指过去）；这里只写 server/src/words-art.json：{ word: version }。
//
//   node scripts/words/art-manifest.mjs ../ai-mentor-sucai/words-art
//
// 文件名是单词的 slug（artSlug：小写、空格变 -、去掉撇号），比如 o'clock → oclock.webp。两个词同名时（May 五月 / may 可以），
// 图归教学顺序里先出现的那个（May）。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artSlug, loadWords } from '../../server/src/words.mjs';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/words/art-manifest.mjs <folder with <slug>.webp>'); process.exit(1); }
const out = fileURLToPath(new URL('../../server/src/words-art.json', import.meta.url));

const files = new Set(readdirSync(dir).filter(name => name.endsWith('.webp')));
const { words } = loadWords();
const manifest = {};
for (const { word } of words) {
  const name = `${artSlug(word)}.webp`;
  if (!files.delete(name)) continue;
  manifest[word] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex').slice(0, 8);
}
writeFileSync(out, `${JSON.stringify(manifest, null, 1)}\n`);
console.log(`${Object.keys(manifest).length} of ${words.length} words have a picture → ${out}`);
if (files.size) console.warn(`not a curriculum word, left out: ${[...files].join(', ')}`);
