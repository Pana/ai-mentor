# 小熊读诗（古诗，网页版）

课本古诗按年级排好，学校的古诗考级按 1–6 级排好，诗库可以按朝代、体裁、选集、题材、诗人查找。每首诗都能请小熊“讲一讲”：诗里的画面、一句一句的意思、难懂的字词、诗人想说什么、写诗的小故事、认识诗人。以后集成到小熊伴学 iPad 端。

## 打开

页面由服务端提供，和作业 API 同一个地址：

```sh
cd server && npm start             # 本机：http://127.0.0.1:8787/poems/
scripts/lan-gateway.sh             # 同一 Wi-Fi 的 iPad：http://<Mac 的 IP>:8787/poems/
```

从服务端地址打开 `/poems/` 时会自动建立浏览器会话，“小熊讲一讲”不需要手动填凭证；跨地址访问时可以打开一次 `#token=<TUTOR_DEVICE_TOKEN>`。浏览和查找不需要凭证。

## 数据

| 部分 | 来源 |
| --- | --- |
| 课本古诗 | `server/src/poems-school.json`：统编版小学语文 1–6 年级的课文古诗、日积月累、古诗词诵读，课本版原文（和《全唐诗》常有不同，比如《静夜思》）。每首 `{grade, term, unit, kind, title, author, dynasty, lines, note}`，按课本顺序排，id 按顺序自动编（`s3a02` = 三年级上册第 2 首），所以**插入新诗会让后面的 id 变**，已经生成的讲解要重新生成 |
| 古诗考级 | `server/src/poems-levels.json`：学校发的古诗考级清单（2026.08 版）1–6 级，每首 `{level, title, author, dynasty, lines, note?}`，按清单顺序排。和课本原文一字不差的直接用课本那一首（id、讲解共用）；课本没有或课本是节选的用自己的 id（`k3a01` = 三级第 1 首自己的诗），原文照清单。页面在“课本古诗”的年级后面多一个“考级” |
| 诗库 | [chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)（MIT）的全唐诗、全宋诗、全宋词，约 33 万首。`node scripts/poems/import.mjs <仓库目录>` 生成 `server/data/poems.db`（约 100 MB），部署时拷到服务器的 `DATA_DIR`。见下面“导入诗库” |
| 讲解 | 课本和考级的诗事先生成好，放在 `server/src/poems-explanations.json`，随代码发布，打开就有（见下面“事先生成”）。诗库里的诗第一次点“讲一讲”时由服务端配置的模型（`POEMS_MODEL_NAME`，默认 `MODEL_NAME`）生成，存在 `littlebear.db` 的 `poem_explanations` 表，以后直接读 |
| 拼音 | 讲解里带着拼音（按课本的读法）。没讲过的诗打开时页面单独请模型只标拼音（`POST /v1/poems/pinyin`，几秒），存在同一张表里。某一行的拼音个数和字数对不上时，那一行不显示拼音 |
| 朗读 | 火山引擎语音合成（和小熊老师同一个账号），题目和每一句各合成一段 mp3，存在 `DATA_DIR/poem-audio/`，同一句只合成一次；边放这一段边取下一段，读到哪句高亮哪句。服务端没配语音合成时用浏览器的 `speechSynthesis` |

### 导入诗库

```sh
git clone --depth 1 https://github.com/chinese-poetry/chinese-poetry ../chinese-poetry
node scripts/poems/import.mjs ../chinese-poetry
```

- 全唐诗和全宋诗是繁体，用 macOS 自带的 ICU 转成简体（`scripts/poems/hant2hans.swift`），所以只能在 Mac 上跑。ICU 按字转换，少数字（“嶽”、年号里的“乾”）在脚本的 `FIXES` 里修正。
- 括号里的校勘注（“一作……”“甲本作……”）和诗后面的出处说明都去掉了。
- 体裁按句子字数粗分：四句叫绝句、八句叫律诗、其他叫古诗（不看平仄）；《唐诗三百首》里标了体裁的用它的。宋词都算“词”，标题就是词牌。
- 名篇排在前面：按收进了几本选集（《唐诗三百首》《宋词三百首》《千家诗》《水墨唐诗》），再加上作者有几首诗进了选集。仓库 `rank/` 里的搜索结果数很乱（《静夜思》排在七千名开外），没用。
- 题材（送别、思乡、边塞……）只有《唐诗三百首》《宋词三百首》里的诗有，来自仓库的标签。

## 讲解怎么生成

`POST /v1/poems/explain {id}`：服务端按 id 查出诗文，连同标题、作者、朝代交给模型，要求返回固定格式的 JSON（提示词在 `server/src/poems.mjs`）。检查：

- 逐句意思的条数必须和诗的行数一样，不一样就重试一次，再不对就报错；
- 拼音每一行的个数必须和那一行的汉字数一样，不一样那一行就不显示拼音；
- 字词注释只留原文里真有的字词；
- “写诗的小故事”要求只写有可靠记载的，拿不准就留空。模型仍可能讲错，课本古诗的讲解以后要人过目（见 [路线图](../../docs/roadmap.md)）。

改了提示词或输出格式时，把 `EXPLAIN_VERSION` 加一，旧的讲解就不再使用。

### 事先生成

```sh
node --env-file=server/.env scripts/poems/pregenerate.mjs                  # 生成还没有的、诗文改过的、拼音不全的
node --env-file=server/.env scripts/poems/pregenerate.mjs --redo s1a01     # 重新生成这几首（逗号分隔）
```

结果写进 `server/src/poems-explanations.json`（`{id: {key, title, author, explanation}}`），按课本、考级的顺序排。可以直接改这个文件来修正讲解或拼音，改完提交就行；`key` 别动，它和诗文对不上时（诗文改了）这条就不用了，重新跑一次脚本。服务端先用这个文件，没有才查数据库、问模型。

有配图的诗，“一句一句读懂”里每张画放在它画的那一句前面（一行两句两张画时并排），点一下全屏看。

## 配图

张数按诗的意思定（一个独立的画面一张），一句或几句一张。现在 125 首用的都是位图（`.webp`，1200×896，画风二“治愈系手绘水彩动画风”，见 `scripts/poems/art-style/styles.md`）。**配图原图不进 git**，放在和仓库同级的素材目录 `ai-mentor-sucai/poem-art/<id>/`：按分镜编号命名（`1.webp`…，和 `meta.json` 里的分镜一一对应），同一分镜有位图时优先用位图，再发布（见下）。课本里同一首诗出现两次的（如两处《游子吟》），后一首的 `meta.json` 只写 `reusedFrom: "s5a05"`，分镜沿用那一首的，图拷一份过来。

一期的配图是 Claude 照着样张画的古风工笔 SVG（样张《静夜思》《咏鹅》在 `scripts/poems/art-style/`），分镜和 `meta.json` 也是这样来的：

```sh
cd scripts/poems && npm install && cd ../..                            # 第一次：装 Claude 的 SDK
node --env-file=server/.env scripts/poems/illustrate.mjs --dry-run     # 要画哪些、粗估花费，不调用模型
node --env-file=server/.env scripts/poems/illustrate.mjs --only s1a02  # 先画一两首看看
node --env-file=server/.env scripts/poems/illustrate.mjs               # 全部课本古诗；--levels 连考级里补的诗一起
```

- 需要 `ANTHROPIC_API_KEY`（加在 `server/.env` 里），默认用 `claude-opus-5-5`。
- 结果在素材目录 `ai-mentor-sucai/poem-art/`（`--out` 可以换）：每首诗一个目录，`1.svg`… 和 `meta.json`（分镜、用的模型、花了多少 token）；`--png` 另外导出 PNG 预览。打开那里的 `index.html` 就能翻看全部。
- 画过、诗文也没变的诗会跳过，失败的再跑一次会接着画；`--redo id` 重画某一首。
- 每张都检查：只能是 800×600 的纯 SVG，没有脚本、外部链接和图片；装了 `rsvg-convert`（`brew install librsvg`）还会实际渲染一遍。不合格的那张单独重画。
- 画法要调整时改 `art-style/guide.md` 或换样张，再 `--redo` 重画。

看过满意了，发布：

```sh
node scripts/poems/publish-art.mjs
```

- 图拷到 `server/data/poem-art-public/<id>/<n>.<扩展名>`（不进 git；位图一张约 200 KB，全部约 70 MB），配图清单写到 `server/src/poems-art.json`（随代码发布）：每张图对应哪几句（按标点分的句子）、图的摘要和扩展名。只发布诗文没改过的；输出目录每次整个重写。
- 本机：服务端从 `DATA_DIR/poem-art-public/` 提供 `/poems/art/…`；一首诗的图有一张找不到，这首就不显示配图。
- 生产环境：把 `server/data/poem-art-public/` 里的内容**连同每首诗的子目录**（`s1a01/1.webp`…）传到 OSS 的一个目录，比如 `poem-art/`，在服务器的 `.env` 里配 `POEMS_ART_BASE=https://<bucket>.<region>.aliyuncs.com/poem-art`（只认 https），重启。配图网址就都指向 OSS，页面的 CSP 会放行这个域名，本机路由关掉。
- 重画了几张：发布后只把变了的那几张传到 OSS，再提交 `server/src/poems-art.json`（版本号变了，浏览器不会用旧图）。
- 打开课本诗时接口带上 `art`：每张图的网址（带 `?v=摘要`，可以长缓存）、诗句、从第几行的哪里开始。页面把图放在诗的上面（iPad 横屏和电脑上在左边）：
  - 左右滑动，下面的小圆点、电脑上两边的箭头也能翻；第 2 张以后滑到附近才下载。
  - 点一个字翻到画那一句的图；孩子自己翻到哪张，这张画的诗句下面标一道淡线。读诗时读到哪句翻到哪张（一行两句两张图时，按这一行读到一半换）。
  - 点图全屏看：左右滑或方向键翻，下面是这张画的诗句，Esc 或 × 关。
  - “📖 绘本”：全屏，先看封面（没有封面时第一张画上叠题目）并读题目，然后跟着云端朗读一张张换画，画面慢慢推近，字幕跟着声音一个字一个字亮（系统语音时整句一起亮），可以暂停，读完可以再看一遍。系统打开“减少动态效果”时不推近。
- 重画几张后再发布一次，只有那几张和清单里的那几行会变。

## 封面

课本和考级的诗有一张封面（古风工笔，画上写着题目和诗句），列表卡片上用小图，“绘本”开场用大图。**封面图不进 git**：

- 原图放在仓库外和仓库同级的素材目录 `ai-mentor-sucai/` 里 `poem-covers` 开头的文件夹（比如 `poem-covers/`、`poem-covers-2/`；仓库根目录的 `poem-covers/` 也认，已在 `.gitignore` 里），按文件名对应哪首诗，写在 `scripts/poems/covers.json`：`{"s1a01": {"file": "原图文件名", "fix": "封面上的字哪里错了", "note": "不算错的小问题"}}`。
- 生成两种尺寸（需要 ImageMagick，`brew install imagemagick`）：

  ```sh
  node scripts/poems/build-covers.mjs      # 素材目录 → server/data/poem-covers/<id>.webp（1280 宽）和 <id>-sm.webp（480 宽）；别的目录用 --from
  ```

  原图没变的跳过；清单写到 `server/src/poems-covers.json`（随代码发布，只有哪些诗有封面和版本号）。最后列出还标着 `fix` 的和还没有封面的诗。逐首的错处和原图位置整理在 [docs/poems-cover-fixes.md](../../docs/poems-cover-fixes.md)。
- 本机：服务端从 `DATA_DIR/poem-covers/` 提供 `/poems/covers/…`，文件不在的诗不显示封面（列表上是一块写着题目的底色）。
- 生产环境：把 `server/data/poem-covers/` 整个目录（`.versions.json` 不用传）传到 OSS，在服务器的 `.env` 里配 `POEMS_COVER_BASE=https://<bucket>.<region>.aliyuncs.com/poem-covers`（只认 https），重启。封面网址就都指向 OSS，页面的 CSP 会放行这个域名，本机路由关掉。
- 改一张有错的封面：改好的图用同名文件覆盖素材目录里的原图（或者放新文件、改 `covers.json` 里的 `file`），删掉那条的 `fix`，再跑一次脚本，把新生成的两张传到 OSS，提交 `server/src/poems-covers.json`（版本号变了，浏览器不会用旧图）。

## 已知限制

- 诗库的字句来自《全唐诗》，和课本、通行本常有不同；同题同作者的会提示“看课本版”。
- 超过 24 行或 400 字的长诗（如《长恨歌》）暂时不能讲解。
- 读诗的多音字由语音合成自己判断，个别字可能读得和拼音不一样。
- 超过 48 行或 800 字的诗不标拼音、不读。
