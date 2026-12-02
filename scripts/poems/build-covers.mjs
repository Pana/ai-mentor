/**
 * 古诗封面：原图不进 git，放在仓库外的素材目录（默认找和仓库同级的 ai-mentor-sucai/ 里 poem-covers 开头的文件夹，比如 poem-covers/、
 * poem-covers-2/，包括它们的子目录；仓库根目录下有 poem-covers/ 时也找），按 scripts/poems/covers.json 里的文件名对应到诗，压成两种尺寸：
 *   - <out>/<诗id>.webp      大图（1280 宽），“听诗看画”开场用
 *   - <out>/<诗id>-sm.webp   小图（480 宽），列表卡片用
 * <out> 默认是 server/data/poem-covers/（也不进 git）：本机服务端直接从这里提供，生产环境把这个目录整个传到 OSS，
 * 再配 POEMS_COVER_BASE。清单写到 server/src/poems-covers.json（随代码发布）：哪些诗有封面，以及每张的版本号（原图摘要，
 * 加在网址后面，换了图浏览器就不用旧缓存）。
 *
 *   node scripts/poems/build-covers.mjs                       # 从素材目录生成到 server/data/poem-covers/
 *   node scripts/poems/build-covers.mjs --from 目录 --from 目录 --out 目录
 *
 * 需要 ImageMagick（brew install imagemagick）。原图没变的跳过；covers.json 里标了 fix 的（封面上的字有错）照常生成，
 * 最后列出来提醒还要改。<out> 里不在清单上的旧图会删掉。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLevelPoems, loadSchoolPoems } from '../../server/src/poems.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(name); return at >= 0 && args[at + 1] ? args[at + 1] : fallback; };
const froms = args.flatMap((a, i) => a === '--from' && args[i + 1] ? [args[i + 1]] : []);
// 默认只找素材目录里 poem-covers 开头的文件夹（同一个素材目录里还有插画 poem-art/ 和 oss上传/，那里有很多同名的 1.webp）。
const sucai = join(repo, '../ai-mentor-sucai');
const defaults = [join(repo, 'poem-covers'),
  ...(existsSync(sucai) ? readdirSync(sucai).filter(name => /^poem-covers/.test(name)).map(name => join(sucai, name)) : [])];
const sources = (froms.length ? froms : defaults).filter(dir => existsSync(dir));
const out = option('--out', join(repo, 'server/data/poem-covers'));
const mapPath = join(repo, 'scripts/poems/covers.json');
const manifestPath = join(repo, 'server/src/poems-covers.json');
// 尺寸或压缩参数改了就改这个，所有图都会重新生成、换版本号。
const SIZES = { lg: { width: 1280, quality: 80 }, sm: { width: 480, quality: 72 } };

if (!sources.length) { console.error('找不到封面原图目录（ai-mentor-sucai/ 或 poem-covers/），用 --from 指定'); process.exit(1); }
// 原图按文件名找：素材目录和它的子目录里所有图片。同名的两张会冲突，直接报出来。
const images = new Map();
const scan = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) scan(path);
    else if (/\.(jpe?g|png|webp)$/i.test(name)) {
      if (images.has(name) && images.get(name) !== path) { console.error(`同名的原图有两张：\n  ${images.get(name)}\n  ${path}`); process.exit(1); }
      images.set(name, path);
    }
  }
};
sources.forEach(scan);
try { execFileSync('magick', ['-version'], { stdio: 'ignore' }); } catch { console.error('需要 ImageMagick：brew install imagemagick'); process.exit(1); }

const school = loadSchoolPoems();
const poems = [...school, ...loadLevelPoems(undefined, school).own];
const known = new Set(poems.map(p => p.id));
const map = JSON.parse(readFileSync(mapPath, 'utf8'));
mkdirSync(out, { recursive: true });
const versionsPath = join(out, '.versions.json');
const built = existsSync(versionsPath) ? JSON.parse(readFileSync(versionsPath, 'utf8')) : {};

const manifest = {};
const missing = [], broken = [], fixes = [];
let made = 0, kept = 0;
for (const poem of poems) {
  const entry = map[poem.id];
  if (!entry?.file) { missing.push(`${poem.id} ${poem.title}`); continue; }
  const source = images.get(entry.file);
  if (!source) { broken.push(`${poem.id} ${poem.title}：找不到 ${entry.file}`); continue; }
  const v = createHash('sha256').update(readFileSync(source)).update(JSON.stringify(SIZES)).digest('hex').slice(0, 8);
  const files = { lg: join(out, `${poem.id}.webp`), sm: join(out, `${poem.id}-sm.webp`) };
  if (built[poem.id] === v && existsSync(files.lg) && existsSync(files.sm)) kept++;
  else {
    for (const [size, { width, quality }] of Object.entries(SIZES)) {
      execFileSync('magick', [source, '-resize', `${width}x>`, '-strip', '-quality', String(quality), files[size]]);
    }
    made++;
  }
  manifest[poem.id] = v;
  if (entry.fix) fixes.push(`${poem.id} ${poem.title}：${entry.fix}`);
}
for (const id of Object.keys(map)) if (!known.has(id)) broken.push(`${id}：课本和考级里没有这个 id`);

// 不在清单上的旧图删掉，免得传到 OSS 上的目录越积越多。
for (const name of readdirSync(out)) {
  const match = /^(.+?)(-sm)?\.webp$/.exec(name);
  if (match && !manifest[match[1]]) rmSync(join(out, name));
}
writeFileSync(versionsPath, JSON.stringify(manifest));
// 一首一行，换一张图 diff 只动那一行。
writeFileSync(manifestPath, `{\n${Object.entries(manifest).map(([id, v]) => `${JSON.stringify(id)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);

console.log(`封面 ${Object.keys(manifest).length} 首（新生成 ${made}，没变 ${kept}）→ ${out}，清单 → server/src/poems-covers.json`);
if (broken.length) console.log(`\n有问题 ${broken.length} 条：\n  ${broken.join('\n  ')}`);
if (fixes.length) console.log(`\n封面上的字还要改 ${fixes.length} 首（改好后替换原图，删掉 covers.json 里的 fix）：\n  ${fixes.join('\n  ')}`);
if (missing.length) console.log(`\n还没有封面 ${missing.length} 首：\n  ${missing.join('\n  ')}`);
