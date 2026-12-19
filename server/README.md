# 小熊伴学服务端

包含两部分：

- **一期作业管理 API**（`src/api.mjs`）：保存作业、提交、批改和奖励，家长 iPhone 与孩子 iPad 通过它同步。设计见 [一期技术方案](../docs/tech-plan-phase1.md)。
- **辅导网关**（`src/gateway.mjs`）：下文“辅导网关”各节描述的无状态 `/v1/tutor` 与 `/v1/voice`。

## 作业管理 API

需要 Node.js 22.13 或更新版本（使用内置 `node:sqlite`，启动时可能打印实验特性警告）。数据库和上传的文件保存在 `DATA_DIR`（默认 `server/data/`，已在 `.gitignore` 中），请定期备份。

| 变量 | 含义 |
| --- | --- |
| `PARENT_BOOTSTRAP_TOKEN` | 选填，旧的连接方式：至少 24 字符的随机串，家长手机用它直接连进服务器上最早的家庭。留空时只能用手机号注册登录 |
| `DATA_DIR` | 数据库与文件目录，默认 `./data` |
| `FILE_SWEEP_GRACE_HOURS` | 选填，默认 24（最少 1）：上传后这么久还没有作业、提交或批改用到的文件会被删掉（保存到一半失败留下的图片）。启动 1 分钟后检查一次，之后每 6 小时一次 |
| `MODEL_*` | 与辅导网关共用，用于“AI 整理作业” |

### 家庭、账号与设备

家庭是基本单位：一个家庭可以有多位家长、多个孩子，数据按家庭隔离。

1. 家长注册：`POST /v1/accounts/register {phone, password, name, inviteCode?, deviceId, deviceName}`。手机号是 11 位大陆手机号，密码至少 8 位，`name` 是家人对他的称呼（妈妈、爸爸）。不带邀请码时新建一个家庭；带邀请码时加入发码的家庭。返回这台手机的设备凭证和 `account`。
2. 家长登录：`POST /v1/accounts/login {phone, password, deviceId, deviceName}`，每台手机各有自己的设备凭证。
3. 邀请另一位家长：`POST /v1/family/invites` 返回 8 位数字邀请码，24 小时内有效，只能用一次；对方注册时填上。
4. 孩子：任何一位家长 `PUT /v1/children/:id` 添加；孩子的平板用 6 位配对码连接（`POST /v1/devices/pairing-codes` 生成，10 分钟内有效，只能用一次；`POST /v1/devices/pair {code, deviceId, name}` 换取孩子设备凭证）。
5. 之后所有请求带 `Authorization: Bearer <设备凭证>`。服务端只保存凭证的哈希；家长可以 `DELETE /v1/devices/:id` 撤销设备，任何设备可以 `DELETE /v1/devices/self` 退出登录。
6. 旧的连接方式：`POST /v1/devices/bootstrap {token, deviceId, name}`（`token` 为 `PARENT_BOOTSTRAP_TOKEN`）连进服务器上最早的家庭，第一次调用时创建这个家庭。这样连上的手机可以用 `POST /v1/accounts/bind {phone, password, name}` 给家庭补设账号，之后换手机直接登录。

密码用 scrypt（N=16384）加盐保存。未登录的 bootstrap / pair 每分钟最多 10 次；注册和登录合计整个服务器每分钟最多 30 次；同一手机号 15 分钟内输错 5 次密码后暂停登录，直到最早一次满 15 分钟。每台设备每分钟最多 300 次请求。

### 接口

| 方法与路径 | 角色 | 说明 |
| --- | --- | --- |
| `GET /v1/me` | 全部 | 当前设备、家庭、孩子列表、奖励规则、家庭时区的“今天”；家长还会收到 `locks`（各孩子平板的奖励时间锁定状态）和 `account`（这台手机登录的账号，用家长密钥连接的为 `null`） |
| `GET /v1/family/parents` | 家长 | 家庭里的家长：`{parents:[{id, name, phone（中间打码）, self, devices}], unboundDevices}`，`unboundDevices` 是用家长密钥连接、没登录账号的家长手机数 |
| `POST /v1/family/invites` | 家长 | 生成邀请码 `{code, expiresAt}` |
| `DELETE /v1/family/parents/:id` | 家长 | 把另一位家长移出家庭：删除账号并让他的手机退出登录，不能移出自己（400 `cannot_remove_self`）；孩子和作业不受影响 |
| `PUT /v1/account` | 家长 | `{name}` 修改自己的称呼 |
| `POST /v1/account/password` | 家长 | `{oldPassword, newPassword}`；成功后这个账号的其他手机都要重新登录 |
| `PUT /v1/devices/self/lock` | 孩子 | `{enabled, lockedApps, stalled, adminActive}`：安卓平板的锁定心跳。家长看到的 `problem`：`off`（锁定关了）、`paused`（被系统暂停过）、`silent`（超过一天没报告）。只有家长看到的内容变了才写入变化流 |
| `GET /v1/children`、`PUT/DELETE /v1/children/:id` | 读：全部；写：家长 | 孩子档案；删除会一并删除作业、每天坚持、奖励和文件 |
| `POST /v1/homework/parse` | 家长 | `{text, date?}` → `{items:[{subject, content, mode, dueText, dueDate, parentTodo}], message}`，只整理不保存 |
| `POST /v1/homework` | 家长 | `{items:[…]}` 批量新建，按 `id` 幂等 |
| `GET /v1/homework?childId&from&to` | 全部 | 按日期查询（最多 62 天），含每次提交与批改；范围包含今天时先生成今天的每天坚持 |
| `GET/PATCH/DELETE /v1/homework/:id` | 读：全部；写：家长 | 单项作业；删除会删掉相关文件 |
| `GET /v1/routines?childId`、`PUT/DELETE /v1/routines/:id` | 读：全部；写：家长 | 每天坚持，每个孩子启用中的最多 5 项（超出返回 409 `routine_limit`） |
| `PUT /v1/files/:id`、`GET /v1/files/:id` | 全部 | 原始字节上传下载：`image/jpeg` ≤2MB、`image/png` ≤4MB（批注图）、`audio/mp4` ≤10MB、`video/mp4` ≤300MB（录像作业，边收边写盘；下载支持 `Range`）、`application/octet-stream` ≤1MB（批注笔迹） |
| `PUT /v1/files/:id/thumb`、`GET /v1/files/:id/thumb` | 全部 | 作业照片的缩略图（App 生成，长边约 480 像素的 JPEG，≤300KB），列表里先显示它；只能给已上传的照片加，随照片一起删除。没有缩略图（老版本 App 传的照片）时返回 404 `thumb_not_found`，App 改为加载原图 |
| `POST /v1/homework/:id/submissions` | 全部 | `{id, fileIds, submittedAt, durationSeconds?}`：线下作业需要照片，录音作业需要一个音频，录像作业需要一个视频，计时作业需要计满时长 |
| `POST /v1/submissions/:id/review` | 家长 | `{grade: EXCELLENT/GOOD/FAIR/TRY_AGAIN, comment, requireCorrection, annotationFileIds}` |
| `GET/PUT /v1/reward-rules` | 读：全部；写：家长 | 奖励规则，含每天完成时间 `finishTime` |
| `GET /v1/rewards?childId` | 全部 | 余额、今天获得和使用的分钟数、最近 50 条明细 |
| `POST /v1/rewards/adjustments` | 家长 | `{id, childId, minutes, note, countsAsUsed}` 手动加（正数）或扣（负数）奖励时间，`minutes` 在 ±240 之间、不为 0，`note` 最多 50 字孩子能看到；扣时间默认是惩罚（`ADJUST`），不算“今天用了”；`countsAsUsed: true` 记成孩子用掉的时间（`USED`，比如在电视上看了），算进“今天用了”和每日上限，只能用于扣；扣到负数就是欠着，之后攒的先抵扣；同一个 `id` 重试不重复记账 |
| `POST /v1/rewards/sessions` | 全部 | `{id, childId, minutes}` 使用奖励时间；按时段、当天作业是否交完、每日上限、余额检查 |
| `GET /v1/changes?since=<seq>&wait=<秒>` | 全部 | 增量同步：返回需要重新拉取的实体和 `next`。带 `wait`（最多 25）时，若暂无新变化，请求会挂起，直到本家庭有新变化或超时，App 在前台用它代替轮询，另一台设备的改动 1 秒内就能看到 |

作业状态：`NOT_STARTED` → `SUBMITTED` → `REVIEWED` 或 `NEEDS_CORRECTION`（订正后再提交）。计时类作业提交即 `REVIEWED`。

奖励由服务端记账，同一事件只入账一次：按时提交（第一次提交、在 `finishTime` 前，按设备时间判断）、评分（订正后评分提高时补差额）、每天坚持打卡、连续 7 天。

### 数据边界

- 作业文字、照片、录音、批改和奖励记录保存在服务端，用于两台设备同步。
- 只有“AI 整理作业”会把家长粘贴的文字发给模型供应商；孩子提交的内容不发给模型。
- 服务端不记录请求体、凭证或文件内容；错误日志只记录错误类型。

### 反向代理

录像作业的视频最大 300MB，30 分钟的视频约 200MB，在家里网络上要传几分钟。用 Nginx 时在转发 `/v1/` 的 `location` 里加：

```nginx
client_max_body_size 300m;
proxy_request_buffering off;   # 边收边转给网关，不先存到 Nginx 的临时文件
proxy_read_timeout 1800s;
proxy_send_timeout 1800s;
```

Caddy 默认不限制请求大小，不用改。

如果 Nginx 是按路径分别转发的（`/v1/`、`/teacher/`、`/hanzi/` 等），家长管理网页 `/parent/` 也要转发到网关。

### 家长管理网页

`/parent/` 是家长在浏览器里用的管理页面（`web/parent/`）：手机号登录注册、孩子、家长和邀请码、孩子设备配对码、已连接设备、我的账号，接口和家长 App 相同。页面带严格的 CSP、不能被其他网站嵌入。说明见 [web/parent/README.md](../web/parent/README.md)。

## 汉字笔顺字典（小熊写字）

网页在 `/hanzi/`，源码在 `web/hanzi/`，说明见 [web/hanzi/README.md](../web/hanzi/README.md)。

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /hanzi/` | 无 | 网页 |
| `GET /hanzi/strokes/<汉字>.json` | 无 | 笔顺数据 `{strokes, medians, radStrokes, radical, radicalName, radicalMeaning}`，部首字段和 `radStrokes` 来自本地部首表 `src/hanzi-radicals.json`（`node scripts/hanzi-radicals.mjs` 生成），不用下载数据里的；第一次请求时从 jsDelivr/unpkg 下载 hanzi-writer-data 并存到 `DATA_DIR/hanzi-strokes/`。没有这个字返回 404 `no_stroke_data` |
| `POST /v1/hanzi/asr` | 同源会话或 `TUTOR_DEVICE_TOKEN` | 16 kHz、单声道、16-bit PCM 短句 → `{text}`；配置 `VOLC_ASR_API_KEY` 后调用火山引擎豆包流式语音识别模型 2.0 的一句话模式 |
| `POST /v1/hanzi/lookup` | 同源打开 `/hanzi/` 自动建立会话；跨地址访问可用 `TUTOR_DEVICE_TOKEN` | `{text}`（≤60 字，语音识别出的原话）→ `{word, chars:[{char, pinyin, radical, radicalName, radicalMeaning, structure, meaning, words, tip}], alternatives:[{char, pinyin, hint}], message}`。部首三项来自本地部首表，不来自模型；表里没有的字不带部首。每分钟最多 30 次，相同问题的回答在内存里缓存 |

`HANZI_MODEL_NAME` 可单独指定字典用的模型，默认用 `MODEL_NAME`。`HANZI_MODEL_THINKING` 控制 DeepSeek 的思考模式，默认 `disabled`：2026-11-15 用 60 种刁钻说法实测，关闭思考后判断孩子要写哪个字的准确率不变（235/240 对 236/240），耗时中位从 1.7 秒降到 1.1 秒；设为 `enabled` 打开，设为 `none` 不发这个字段（给不认识它的供应商用）。模型偶尔回空内容或坏掉的 JSON，服务端会自动重试一次。只有孩子说的这句话会发给模型供应商。

汉字语音识别配置：`VOLC_ASR_API_KEY` 使用火山引擎新版控制台 API Key；`VOLC_ASR_RESOURCE_ID` 推荐从 `volc.seedasr.sauc.duration` 开始。网页会把短句录成 PCM 发给服务端，调用流式语音识别模型 2.0 的 `bigmodel_nostream` 一句话模式并等待最终结果；未配置 ASR 或服务端暂不可用时明确提示，不调用浏览器自带的语音识别。

## 古诗（小熊读诗）

网页在 `/poems/`，源码在 `web/poems/`，说明见 [web/poems/README.md](../web/poems/README.md)。课本古诗在 `src/poems-school.json`（随代码发布）；诗库是 `DATA_DIR/poems.db`（或 `POEMS_DB` 指定的路径），由 `node scripts/poems/import.mjs <chinese-poetry 目录>` 在 Mac 上生成后拷过去，没有这个文件时页面只有课本古诗。

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /poems/` | 无 | 网页 |
| `GET /v1/poems/home` | 无 | `{school:[{grade, term, poems:[…]}], levels:[{level, poems:[…]}], library:{poems, dynasties, forms, books, tags} \| null}`；考级清单在 `src/poems-levels.json` |
| `GET /v1/poems/search?q=&dynasty=&form=&book=&tag=&author=&offset=` | 无 | `{school:[…], poems:[…], more}`，每页 30 首，按名气排；只按文字或诗人找时课本古诗排在最前面 |
| `GET /v1/poems/authors?dynasty=&q=&offset=` | 无 | 诗人列表，每页 60 位 |
| `GET /v1/poems/author?name=&dynasty=` | 无 | `{name, dynasty, intro, poems}`，`intro` 是古书里的文言简介 |
| `GET /v1/poems/poem/<id>` | 无 | 一首诗；`s…` 是课本古诗，`k…` 是考级里课本没有的，`p…` 是诗库。讲过的诗带着 `explanation`；诗库里和课本同题同作者的带 `textbookId` |
| `POST /v1/poems/explain` | 同源会话或 `TUTOR_DEVICE_TOKEN` | `{id}` → `{pinyin, scene, lines, words, feeling, story, poet}`。诗文由服务端按 id 查出来再交给模型；最长 24 行、400 字；先用随代码发布的 `src/poems-explanations.json`（课本和考级的诗），没有再查 `littlebear.db` 的 `poem_explanations` 表，再没有才问模型并存下来。每分钟最多 30 次新讲解 |
| `POST /v1/poems/pinyin` | 同源会话或 `TUTOR_DEVICE_TOKEN` | `{id}` → `{pinyin}`，只标拼音（给没讲过的诗）；最长 48 行、800 字；存在同一张表。每分钟最多 60 次新的 |
| `GET /v1/poems/audio?id=&part=` | 同源会话或 `TUTOR_DEVICE_TOKEN` | 读诗的一段 mp3：`part=0` 是“题目，朝代，作者”，`1…` 是各句。用火山语音合成，存在 `DATA_DIR/poem-audio/`，同一句只合成一次；没配语音合成时 503 `tts_not_configured`。每分钟最多 120 段新的 |

`POEMS_MODEL_NAME` 可单独指定讲诗用的模型，默认用 `MODEL_NAME`；`POEMS_MODEL_THINKING` 同 `HANZI_MODEL_THINKING`，默认 `disabled`。只读接口每分钟最多 600 次。

## 背单词

网页在 `/words/`，源码在 `web/words/`，说明见 [web/words/README.md](../web/words/README.md)，设计见 [docs/words-plan.md](../docs/words-plan.md)。词库在 `src/words-curriculum.json`（课标二级词汇 505 个 + 数字、月份、星期），例句、音节和 emoji 在 `src/words-examples.json`，都随代码发布。每个孩子的进度存在 `littlebear.db` 的 `word_progress`、`word_settings` 表；每次答题也写进错题本（`practice_records`，skill `words`）。

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /words/` | 无（页面自己用配对码连接成一台设备） | 网页 |
| `GET /v1/words/library` | 无 | `{audio, speech, audioVersion, words:[{word, head?, zh, theme, kind, syllables, example, exampleZh, emoji?, figure?}]}`，带 ETag |
| `GET /v1/words/audio?w=&part=word\|example&v=` | 一期设备凭证 | 单词或例句的 mp3。用火山语音合成，存在 `DATA_DIR/word-audio/`，同一句只合成一次；没配语音合成时 503 `tts_not_configured`（网页改用浏览器自带的朗读）。每分钟最多 120 段新的 |
| `POST /v1/words/speak?w=` | 一期设备凭证 | 孩子说的单词（`application/octet-stream`，16 kHz 16 位单声道 PCM，0.2–10 秒）→ `{heard, correct}`。用火山语音识别按英文识别（`VOLC_ASR_API_KEY`），听到的话里有这个词就算对；不记作答，作答还是网页发 `answers`。没配语音识别时 503 `asr_not_configured`；所有孩子合计每分钟最多 60 次、同时 4 次。录音不保存 |
| `GET /v1/words/today?childId=` | 一期设备凭证 | 今天的计划 `{date, settings, review:[单词], fresh:[单词], backlog, reviewedToday, learnedToday, learning, mastered, killed, total}`。日期按家庭时区 |
| `POST /v1/words/answers` | 一期设备凭证 | `{childId, word, mode: learn\|review\|kill\|unkill, correct, question, given}` → `{word: 这个词的进度, today}`。learn 是新词卡片后的那道题；review 一天只算第一次作答；kill 是“斩”（不再复习，也不占当天的新词数） |
| `GET /v1/children/:id/words` | 一期设备凭证 | `{today, hard: 错得多的词, killed, learned: [{word, box, status, right, wrong, firstSeen}] 学过的所有词（新学的在前）, limits}` |
| `PUT /v1/children/:id/words/settings` | 家长设备 | `{newPerDay: 5–20, reviewCap: 10–50, startLevel: 1–4}` → 新的今天计划 |

`WORDS_ART_BASE` 设单词配图在 OSS 上的目录（https，下面放 `<slug>.webp`，slug 是小写、空格变 `-`、去掉撇号）；没设就显示 emoji。哪些词有图写在 `server/src/words-art.json`，换了图用 `node scripts/words/art-manifest.mjs <图所在的文件夹>` 重新生成（地址里带版本号，CDN 不会给旧图）。`WORDS_TTS_SPEAKER` 设读单词的音色（建议选一个英文音色），没设就用 `VOLC_TTS_SPEAKER`；`WORDS_TTS_SPEECH_RATE` 默认 -10（稍慢）。例句用 `node --env-file=server/.env scripts/words/examples.mjs` 生成（`--redo 词1,词2` 重新生成），生成后人工过目，直接改 JSON。

## 小熊老师（语音老师）

网页在 `/teacher/`，源码在 `web/teacher/`，打开方式和真机检查清单见 [web/teacher/README.md](../web/teacher/README.md)。孩子直接说话（不用按住按钮），小熊边说边在白板上画；小熊说话时孩子开口或点小熊就能打断。协议、白板 DSL 和分期见 [语音老师技术方案](../docs/voice-teacher.md)。

| 路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /teacher/` | 无（页面自己用配对码或家长密钥连接成一台设备） | 网页和它的脚本、样式 |
| `WS /v1/teacher` | 一期设备凭证（家长或孩子设备）：`Authorization` 头，或浏览器用子协议 `littlebear.token.<凭证>` | 协议 `littlebear.teacher.v1`：`session.start {childId, capabilities}` 后，上行 16 kHz PCM 音频帧 + `input.audio.end {turn}`，或 `input.text {text, turn}`，打断用 `response.cancel {response, played}`，拍照后 `input.image {image, turn}`（base64 JPEG）；下行字幕、`segment {speech, board, await, photo?}`、带 4 字节头的 24 kHz PCM 音频帧。每分钟最多 20 轮，10 分钟无活动自动断开 |

链路：火山流式语音识别（`bigmodel_async`，有实时字幕）→ `TEACHER_MODEL_NAME`（默认 `MODEL_NAME`，即 DeepSeek）流式输出“一行一段”的 JSON → 每段送火山语音合成。模型只能放语义化白板元素（竖式、数轴、点子图、线段图、钟面、文字），服务端逐条校验后才下发。

- 发给模型：孩子说的话、最近 8 轮对话、当前白板，以及学情摘要（孩子姓名年级、最近 7 天到明天的作业内容、状态、家长评分和评语）。
- 发给火山：孩子说话的音频（识别）和小熊要说的话（合成）。服务端不保存音频和对话。
- 让小熊看东西：孩子说“帮我拍一下”“你看看这道题”时，模型回一段带 `"photo":true` 的话；客户端（`session.start` 里 `capabilities` 含 `"photo"` 的，目前是 iPad）放完这段就倒数拍照，发回 `input.image`。服务端先让看图模型把照片上的字照抄成文字（`src/look.mjs`），再交给小熊老师接着讲，所以后面几轮也记得照片上有什么。照片发给看图模型，不保存。不支持拍照的客户端，模型会请孩子把题念出来。
- 安全：小熊要说的每段话先过 `src/safety.mjs` 的检查（教绕过家长管控、游戏、色情、危险做法、让孩子保密等），不合格的换成一句“这个咱们不聊啦”并停下。孩子可能有危险（想伤害自己、被打骂、被欺负、陌生人联系、受伤）时，模型设 `alert` 或服务端从孩子原话认出来，就记一条家长提醒（`teacher_alerts`，存孩子那句话），家长端在 `/v1/me` 的 `alerts` 里看到，`POST /v1/teacher-alerts/:id/read` 标为已读。
- 外挂能力和错题本（`src/skills/`）：模型提问时可以带 `ask`（如 `{"skill":"times_table","a":3,"b":7}`），孩子下一句回答由程序核对（不靠模型判断），结果作为“（系统核对…）”跟孩子的话一起交给模型，并记进错题本（`practice_records`：知识点、题目、孩子的答案、对错、时间）。最近三次里有错的知识点算薄弱，写进学情摘要；乘法表上背会的格子点亮、薄弱的标红。家长用 `GET /v1/children/:id/practice` 查看（返回里的 `marks` 是各能力白板上的标记，如乘法表哪格背会、哪格薄弱），iPhone 和 Android 家长端“作业”页的“小熊老师”入口就是读它。第一个能力是乘法口诀。
- 反向代理要转发 WebSocket 升级请求和 `Sec-WebSocket-Protocol` 头（Caddy 默认会）。iPad 上用麦克风需要 HTTPS。
- 小熊老师的对话安静时没有数据往来。Nginx 默认 60 秒没数据就断开 WebSocket，转发 `/v1/teacher` 时把 `proxy_read_timeout`、`proxy_send_timeout` 调大（如 `3600s`）。
- 声纹（只听孩子的声音，家长在 iPhone 上按孩子打开）：需要声纹模型，`scripts/fetch-speaker-model.sh $DATA_DIR/models/speaker-campplus.onnx` 下载（约 28 MB，不在 git 里），`npm install` 装上的可选依赖 `sherpa-onnx-node`（自带 Linux/macOS 的 x64、arm64 二进制），以及加密声纹用的 `VOICEPRINT_KEY`（32 字节十六进制，放在环境变量里、不要放进 DATA_DIR 和它的备份）。缺任何一个都不影响别的功能，家长端会显示“服务器还没有安装声纹模型”。家长接口 `GET/PUT {enabled}/DELETE /v1/children/:id/voiceprint`；细节见 docs/voice-teacher.md。
- 只配置了模型、没配语音时：没有 ASR，孩子端只能打字；没有 TTS，每段字幕停留一段时间后再显示下一段。`VOICE_MOCK=true` 且没有模型时，回复固定的竖式演示，便于在模拟器里调界面。

## 辅导网关

面向单个试用家庭的无状态网关。接收当前任务的文字、可选 JPEG 图片及最近 8 轮对话，转发给配置的兼容 Chat Completions 服务。供应商密钥仅存在于服务端环境变量。

需要 Node.js 22 或更新版本；实时 ASR 使用 `ws` 连接火山引擎。当前测试使用模拟上游，不代表真实模型的质量或供应商兼容性已经验收。

## 配置与启动

```sh
cd server
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# 用编辑器填写 .env，避免把真实密钥写入聊天、脚本、版本库或命令历史。
npm test
npm start
```

| 变量 | 含义 |
| --- | --- |
| `TUTOR_DEVICE_TOKEN` | 随机生成的设备访问凭证，至少 24 字符；填写到 iPad“家长设置 → 辅导服务” |
| `MODEL_API_URL` | 供应商的完整 HTTPS `/chat/completions` 地址，不会自动补路径 |
| `MODEL_API_KEY` | 供应商密钥；不能填写到 App |
| `MODEL_NAME` | 供应商实际可用的模型 ID，用于所有文字请求；如果它也能看图，带图请求同样用它 |
| `VOLC_ASR_API_KEY` | 火山引擎豆包语音 API Key，仅服务端使用 |
| `VOLC_ASR_RESOURCE_ID` | 火山引擎 ASR 资源 ID，默认 `volc.seedasr.sauc.duration` |
| `VOLC_ASR_URL` | 火山引擎 ASR WebSocket 地址，默认 `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream` |
| `VOLC_ASR_STREAM_URL` | 小熊老师用的双向流式识别地址，默认 `wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async` |
| `VOLC_TTS_API_KEY` | 火山语音合成 API Key；不填则沿用 `VOLC_ASR_API_KEY` |
| `VOLC_TTS_SPEAKER` | 语音合成音色 ID（在火山控制台的音色列表里选，必须和资源 ID 的版本匹配）；不填则不合成语音 |
| `VOLC_TTS_RESOURCE_ID` | 语音合成资源 ID，默认 `seed-tts-2.0`（只能用 2.0 音色；1.0 音色填 `seed-tts-1.0`） |
| `VOLC_TTS_URL` | 默认 `https://openspeech.bytedance.com/api/v3/tts/unidirectional`（HTTP Chunked 单向流式） |
| `VOLC_TTS_SPEECH_RATE` | 语速，默认 `0`；范围按火山文档，负数更慢 |
| `TEACHER_MODEL_NAME` | 小熊老师用的模型 ID，默认 `MODEL_NAME` |
| `TEACHER_VISION_MODEL` | 小熊老师看孩子拍的照片用的模型 ID，默认 `MODEL_VISION_NAME`，再默认 `MODEL_NAME`（`MODEL_SUPPORTS_IMAGES=false` 时不看图，小熊会请孩子把题念出来） |
| `TEACHER_VISION_API_URL` / `TEACHER_VISION_API_KEY` | 可选。看图模型在另一家供应商时填它的 chat/completions 地址和密钥（兼容 OpenAI 接口）；不填用 `MODEL_API_URL` / `MODEL_API_KEY` |
| `SPEAKER_MODEL` | 可选。声纹模型文件路径，默认 `$DATA_DIR/models/speaker-campplus.onnx`；文件不存在时声纹功能关闭 |
| `VOICEPRINT_KEY` | 开声纹必填。加密存储声纹的密钥，32 字节（64 位十六进制或 base64），生成：`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`。换了它，所有孩子要重新录声纹 |
| `SPEAKER_THRESHOLD` | 声纹相似度阈值 0–1，默认 `0.5`；调低放进来的更多。`TEACHER_LOG=1` 时日志打出每句的分数 |
| `POEMS_MODEL_NAME` | 讲古诗用的模型 ID，默认 `MODEL_NAME` |
| `POEMS_DB` | 诗库文件，默认 `DATA_DIR/poems.db` |
| `POEMS_TTS_SPEAKER` | 读古诗用的音色，默认 `VOLC_TTS_SPEAKER` |
| `POEMS_TTS_SPEECH_RATE` | 读古诗的语速，默认 `-15`（比小熊老师慢一点） |
| `POEMS_COVER_BASE` | 古诗封面的 OSS 地址（https，比如 `https://<bucket>.<region>.aliyuncs.com/poem-covers`）；不填则用 `DATA_DIR/poem-covers/` 里的（`scripts/poems/build-covers.mjs` 生成） |
| `POEMS_ART_BASE` | 古诗配图的 OSS 地址（https，下面是 `<诗id>/<n>.webp`）；不填则用 `DATA_DIR/poem-art-public/` 里的（`scripts/poems/publish-art.mjs` 发布） |
| `MODEL_VISION_NAME` | 可选。同一供应商下支持图片输入的模型 ID，只用于带照片的请求（拍照识题、带图求助/检查） |
| `MODEL_SUPPORTS_IMAGES` | 默认 `true`。`MODEL_NAME` 不能看图且未配置 `MODEL_VISION_NAME` 时设为 `false`：带图请求直接返回 422 `images_not_supported`，App 提示改用文字，不再请求上游 |
| `MODEL_JSON_MODE` | 默认为 `true`，发送 `response_format: {type: "json_object"}`；供应商不支持时设 `false`，仍严格校验返回 JSON |
| `HOST` / `PORT` | 默认 `127.0.0.1:8787`，不自动暴露公网 |

供应商还需支持 `messages`、`max_tokens`、文本内容块与 `image_url` 内容块。模型可能对参数、图片或结构化输出有不同限制，接入时按下面的清单逐项验证。

## 需要几种模型

一个兼容 OpenAI 接口、支持图片输入的模型即可覆盖全部功能。只有纯文本模型时，文字求助、帮我检查（不带图）和生成练习可用，拍照识题与带图请求不可用（按上表设置 `MODEL_SUPPORTS_IMAGES=false`）。语音输入和朗读使用设备系统能力，不经过网关。

## 真实服务商检查

填好 `server/.env` 后在仓库根目录运行 `node scripts/provider-check.mjs`。脚本在本机临时启动网关，发送求助、两次检查（对/错各一）、拍照识题（`scripts/fixtures/homework.jpg`）和生成练习，输出每项耗时与结果；格式失败、判题错误或提示里直接给出答案都会标出。不会打印供应商密钥。

DeepSeek 示例配置（模型 ID 以控制台当前名称为准）：

```sh
MODEL_API_URL=https://api.deepseek.com/chat/completions
MODEL_NAME=deepseek-flash
MODEL_JSON_MODE=true
```

## iPad 联调

- **模拟器**：Debug 版允许 `http://127.0.0.1:8787`。`scripts/ipad-e2e.sh` 会启动网关和模拟模型（`scripts/mock-model.mjs`），在模拟器里跑一遍求助、检查和生成练习。
- **真机测试（同一 Wi-Fi）**：运行 `scripts/lan-gateway.sh`。脚本读取 `server/.env`（设备凭证为空时自动生成），让网关监听 Mac 的 Wi-Fi 地址，打印服务地址并把设备凭证复制到剪贴板。在 Debug 版 App 的家长设置里填写 `http://<Mac 的 Wi-Fi 地址>:8787` 和凭证即可。只有 Debug 版允许局域网 http，Release 版不包含该例外。
- **正式使用**：App 只接受 HTTPS。需要把网关放在 HTTPS 后面，例如云服务器 + 反向代理（Caddy/Nginx 自动证书），或用隧道服务为本机网关提供 HTTPS 地址。家长设置里填写该 HTTPS 根地址和设备凭证。

## 小米平板本机联调（Android，保留）

开发机器连接平板并开启 USB 调试，先确认 `adb devices` 能列出并授权设备：

```sh
adb reverse tcp:8787 tcp:8787
adb install -r ../app/build/outputs/apk/debug/app-debug.apk
```

在实际家庭的家长空间配置 `http://127.0.0.1:8787` 和设备访问凭证，确认云端处理说明后开启。仅 Debug APK 允许本机地址的 HTTP；正式版本必须通过 HTTPS。

如果采用远程服务，在 HTTPS 反向代理后运行网关，将 App 服务地址设为公开 HTTPS 根地址或配置的前缀。代理需要把 `/v1/tutor` 转发给网关、限制请求体到约 3MB、超时至少 65 秒。只记录必要的状态码，不记录请求体、授权头或模型回复。本轮没有部署公网服务，也没有创建真实服务凭证。

## 接口

`GET /health` 返回 `{ "ok": true }`，仅表示进程存活，不说明供应商可用。

`POST /v1/tutor` 使用 `Authorization: Bearer <设备凭证>` 和 `Content-Type: application/json`。

## 实时语音会话

客户端还可以连接 `wss://<网关地址>/v1/voice`（调试版局域网地址可使用 `ws://`），通过同一个设备凭证建立实时会话。协议使用 WebSocket：

```json
{"type":"session.start","wake_word":"小熊","context":{"grade":2,"subject":"MATH","title":"加法练习"}}
{"type":"input.text","text":"小熊，个位应该怎么算？"}
```

网关返回 `session.ready`、`input.transcript.final`、`assistant.text.delta`、`assistant.text.done` 和 `assistant.response.done` 等事件；`response.cancel` 可打断当前回答。配置好现有 `MODEL_API_*` 后，文字语音回合会复用辅导模型；`VOICE_MOCK=true` 可用于客户端协议和界面联调，返回“我听到了：……”；它不是模型服务。二进制帧和真正的实时 ASR/TTS 供应商适配层已预留在 `server/src/voice.mjs`，供应商密钥仍只放在服务端。

没有 Mac/Xcode 时，可以先用 Node 22 验证网关会话：

```sh
VOICE_MOCK=true TUTOR_DEVICE_TOKEN="一串至少24字符的测试凭证" npm start
node scripts/voice-demo.mjs http://127.0.0.1:8787 "一串至少24字符的测试凭证" "小熊，24加18怎么算？"
```

```json
{
  "mode": "help",
  "grade": 2,
  "subject": "MATH",
  "textbook": "教材版本待确认",
  "title": "加法练习",
  "instructions": "24 + 18 = ?",
  "answer": "32",
  "message": "我不知道哪里错了",
  "history": []
}
```

- `help`：分级提示，`assessment` 固定为 `UNKNOWN`。
- `check`：检查建议，`assessment` 为 `CORRECT`、`INCORRECT` 或 `UNKNOWN`。App 不据此自动完成作业或更新掌握状态。
- `recognize`：必须提供 `image`（最多 2MB JPEG 的 Base64，不带 data URL 前缀），返回待确认的 `title`、`instructions` 和 `subject`；App 要求核对后才能保存。
- `practice`：返回一道整数或单词答案的短题、3 级提示和讲解；由网关分配题目 ID，学科取自请求，App 把结果标为待核验。

响应统一含 `message` 和 `assessment`。带图请求在仅文本配置下返回 422 `images_not_supported`。网关拒绝未知学科、年级、模式、超长字段及格式错误，不返回供应商错误原文。

## 数据与边界

- 不写入学习数据、图片、会话或请求日志；只在处理期间保留内存中的请求与响应。
- 模型供应商可能保留输入输出；上线前需核实供应商政策与账号配置。
- 每个网关实例使用一个家庭设备凭证，限制每分钟 20 次、最多 2 个并发；这是单家庭试用配置，不是多租户生产鉴权系统。
- 请求最大约 3MB，上游回复最大 64KiB，模型调用超时 55 秒；客户端断开会取消上游请求。
- 设备凭证与模型密钥可以分别轮换。模型密钥不会由 API 返回，也不会嵌入 APK。
- 未配置真实模型时返回 503，不以示例答案代替 AI 回复。
- 系统语音输入由平板的识别服务处理，网关只接收用户确认发送的文字；不接收原始录音。

## 供应商接入验收

1. 用没有个人信息的测试题验证文字请求与多轮上下文。
2. 用公开或自制的清晰题图验证 JPEG 图片能力，以及模糊图片的 `UNKNOWN` 反馈。
3. 验证已知正确、错误和材料不足三类检查，不将材料不足当错误。
4. 验证识题内容能在 App 修改并确认保存。
5. 人工核对三科生成题的题意、答案与讲解；当前只支持短答案，不能把它当完整教材题库。
6. 验证凭证错误、超时、断网、取消和供应商限流，App 的本地作业保持不变。
7. 在小米平板记录端到端延迟、语音服务可用性与单次成本，再决定是否进入真实试用。

接口参考：[Chat Completions](https://platform.openai.com/docs/api-reference/chat/create)。本轮通过 OpenAI Docs 技能尝试读取官方页面，但访问返回 403；实现按兼容接口约定和自动化模拟测试验证，仍需针对实际供应商联调。
