/**
 * 给词库里的每个词生成音节、例句、例句的中文和（画得出来的词）一个 emoji，写进 server/src/words-examples.json，随代码发布。
 *
 *   node --env-file=server/.env scripts/words/examples.mjs              # 只生成还没有的
 *   node --env-file=server/.env scripts/words/examples.mjs --redo cat,dog  # 重新生成这几个词
 *
 * 模型配置和服务端一样（MODEL_API_URL、MODEL_API_KEY、MODEL_NAME，WORDS_MODEL_NAME 优先）。
 * 例句只许用词库里的词（加上它们的变形）；用了词库外的词会列出来，生成后请人过目，直接改这个文件就行。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { askModel } from '../../server/src/poems.mjs';
import { exampleProblems, loadWords } from '../../server/src/words.mjs';

const out = fileURLToPath(new URL('../../server/src/words-examples.json', import.meta.url));
const redoArg = process.argv.indexOf('--redo');
const redo = new Set(redoArg > 0 ? (process.argv[redoArg + 1] || '').split(',').filter(Boolean) : []);
const model = { apiUrl: process.env.MODEL_API_URL, apiKey: process.env.MODEL_API_KEY,
  model: process.env.WORDS_MODEL_NAME || process.env.MODEL_NAME, jsonMode: process.env.MODEL_JSON_MODE !== 'false',
  thinking: process.env.WORDS_MODEL_THINKING || 'disabled' };
if (!model.apiUrl || !model.apiKey || !model.model) {
  console.error('缺少模型配置：用 node --env-file=server/.env 运行，或设置 MODEL_API_URL、MODEL_API_KEY、MODEL_NAME');
  process.exit(1);
}

const { words } = loadWords();
const done = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {};
const todo = words.filter(w => redo.has(w.word) || !done[w.word]);
console.log(`${words.length} 个词，要生成 ${todo.length} 个`);

const instructions = `你在给中国小学生（二到六年级，刚开始学英语）做英语单词卡。输入是一组单词，每个有中文意思、主题和配图类型。
给每个词写：
- syllables：按音节用“·”分开的写法，如 "ap·ple"、"el·e·phant"；单音节词原样写，如 "cat"；词组音节之间照常用空格，如 "ice cream"。去掉“·”后必须和单词完全一样。
- example：一句很短的英文例句，3到8个词，用上这个词（可以用复数、过去式等变形）。句子要具体、生活化、孩子喜欢，像小学课本里的句子。除了这个词，只用最常见的小学词（I, you, it, is, a, the, my, like, have, can, this, look 这类）。首字母大写，句末有标点。
- exampleZh：例句的中文翻译，不超过20个字。
- emoji：配图类型是 picture 的词，给一个最能表示它的 emoji（一个就好，比如 apple → 🍎）；找不到合适的、或者配图类型不是 picture 的写空字符串。
人名、称呼（Mr、Miss）的例句用常见英文名，如 Mr Green、Miss Li。
只返回一个JSON对象，不含Markdown代码块：{"items":[{"word":"apple","syllables":"ap·ple","example":"I like red apples.","exampleZh":"我喜欢红苹果。","emoji":"🍎"}]}
items 和输入一一对应，顺序相同，word 原样照抄。`;

function body(batch) {
  return { model: model.model, max_tokens: 6000,
    messages: [{ role: 'system', content: instructions },
      { role: 'user', content: JSON.stringify(batch.map(w => ({ word: w.word, zh: w.zh, theme: w.theme, kind: w.kind }))) }],
    ...(model.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...(['disabled', 'enabled'].includes(model.thinking) ? { thinking: { type: model.thinking } } : {}) };
}

/** One item from the model, checked; null when it cannot be used. */
function accept(word, item) {
  if (!item || item.word !== word.word) return null;
  const clean = s => (typeof s === 'string' ? s.trim() : '');
  const syllables = clean(item.syllables), example = clean(item.example), exampleZh = clean(item.exampleZh);
  let emoji = word.kind === 'picture' ? clean(item.emoji) : '';
  if (syllables.replaceAll('·', '') !== word.word || !example || example.length > 60 || !exampleZh || exampleZh.length > 24) return null;
  if (emoji && (emoji.length > 8 || !/\p{Extended_Pictographic}/u.test(emoji))) emoji = '';
  return { syllables, example, exampleZh, emoji };
}

function save() {
  const ordered = Object.fromEntries(words.filter(w => done[w.word]).map(w => [w.word, done[w.word]]));
  writeFileSync(`${out}.tmp`, `{\n${Object.entries(ordered).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);
  renameSync(`${out}.tmp`, out);
}

const batches = [];
for (let i = 0; i < todo.length; i += 25) batches.push(todo.slice(i, i + 25));
let finished = 0;
const failed = [];
async function work(batch) {
  let left = batch;
  for (let attempt = 0; attempt < 3 && left.length; attempt++) {
    try {
      const text = (await askModel(body(left), model)).trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
      const items = JSON.parse(text).items ?? [];
      const byWord = new Map(items.map(item => [item?.word, item]));
      left = left.filter(w => {
        const ok = accept(w, byWord.get(w.word));
        if (ok) done[w.word] = ok;
        return !ok;
      });
      save();
    } catch (error) { if (attempt === 2) console.error(`批次出错：${error.message}`); }
  }
  failed.push(...left.map(w => w.word));
  console.log(`[${++finished}/${batches.length}] ${batch[0].word} … ${batch.at(-1).word}${left.length ? `（${left.length} 个没生成）` : ''}`);
}
const queue = [...batches];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
if (failed.length) console.log(`没生成：${failed.join(', ')}`);
const problems = exampleProblems(loadWords());
if (problems.length) console.log(`例句里有词库外的词（请过目）：\n${problems.map(p => `  ${p.word}：${p.example}  →  ${p.unknown.join(', ')}`).join('\n')}`);
