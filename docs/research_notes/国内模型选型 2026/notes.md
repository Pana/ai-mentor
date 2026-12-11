# 国内模型选型 2026：工作笔记

调研日期 2026-12-10，约 45 次搜索和抓取。在 `docs/research_notes/语音 Agent 开发全景 2026/` 的两份笔记基础上补缺口，那里已有的内容这里不重复。标"（二手）"的是新闻或聚合站，标"（搜索摘要）"的是只在搜索结果摘要里看到、没有打开原页的内容。早于 2026-06 的页面标了日期。

## 0. 小熊当前配置（读仓库确认）

- ASR 资源 ID 是 `volc.seedasr.sauc.duration`，也就是**豆包流式语音识别 2.0 小时版**，不是 1.0。见 `server/` 代码。
- TTS 资源 ID 是 `seed-tts-2.0`。
- 视觉：`TEACHER_VISION_MODEL` 在 `.env.example` 里为空，代码在没配时回落到主模型（`deepseek-flash`，支持图片）。见 `server/src/index.mjs` 第 32–34 行。

## 1. 火山引擎（豆包语音）

### 价格页 [docs.volcengine.com/docs/6561/1359370](https://docs.volcengine.com/docs/6561/1359370)（最近更新 2026-11-23）
- 豆包流式语音识别 2.0：按量 **1 元/小时**；预付 30h 28 元，降到 30 万小时 0.8 元/h。并发 100 元/并发/月，**默认 50 并发**。并发版 500 元/并发/月。
- 大模型流式语音识别（1.0，历史）：4.5 元/小时，默认 10 并发。
- **豆包语音合成 3.0（Doubao-Seed-TTS-3.0）：按量 1.5 元/万字符，预付最低 1.32；默认 10 并发；页面写明 3.0 "1 汉字 = 2 字符"。**
- 豆包语音合成 2.0：按量 3 元/万字符，预付最低 2.1；默认 10 并发；2.0 是 1 汉字 = 1 字符。
- 结论：中文文本下 3.0 和 2.0 **按量价格实际相同**（每万汉字都是 3 元），预付最大档反而 2.0 更便宜（3.0 为 1.32×2 = 2.64 元/万汉字，2.0 为 2.1 元/万汉字）。
- 大模型语音合成 1.0：5 元/万字符。
- 声音复刻 2.0：3 元/万字符；音色槽位 138 元/个（批量降到 38）；精品复刻 3 万/8 万元一个音色。
- 豆包实时语音大模型（端到端，token 计费，元/百万 token）：输入文本 10、输入音频 80、缓存输入 5、输出文本 80、**输出音频 300**。
- 豆包实时音视频通话模型 1.0（Seed-Realtime）：语音 **0.2 元/分钟**，视频 0.4 元/分钟；预付 0.196 降到 0.18。默认 5 并发。
- 实时语音、播客、同传等 token 模型：QPM 60、TPM 10 万。
- 页面没有声纹识别、口语评测的价格。

### 流式 ASR 接口 [docs.volcengine.com/docs/6561/1354869](https://docs.volcengine.com/docs/6561/1354869)（最近更新 2026-08-06）
- 端点 `bigmodel` / `bigmodel_async`（优化版）/ `bigmodel_nostream`。
- 2.0 资源 `volc.seedasr.sauc.duration|concurrent`；2.0 可传一张图片（≤500 KB）做上下文。
- 参数：`enable_itn`、`enable_punc`、`enable_ddc`（顺滑）、`show_utterances`、`result_type`、`enable_nonstream`（二遍识别，仅 async）、`enable_emotion_detection`、`enable_gender_detection`、`enable_speaker_info`。
- 判停：`end_window_size` 默认 800 ms，**最小 200 ms**；`force_to_speech_time`。
- 词表：热词 `context` 或 `boosting_table_*`，替换词 `correct_table_*`，`sensitive_words_filter`。
- `enable_accelerate_text` + `accelerate_score`（0–20）：拿首字准确率换速度。
- 延迟：流式输入模式"平均音频时长 5s 时，可以做到 300~400ms 以内返回"；优化版双向流式改善 RTF、首字、尾字。包长建议 100–200 ms，200 ms 最佳。
- 没提儿童。

### TTS 双向流式接口 [docs.volcengine.com/docs/6561/1329505](https://docs.volcengine.com/docs/6561/1329505)（最近更新 2026-05-25，早于 6 月）
- 资源 ID 只列了 `seed-tts-1.0/2.0`、`seed-icl-1.0/2.0`，**没列 3.0**。
- "双向流式不支持 ssml"。
- `speech_rate`、`loudness_rate` 取值 [-50, 100]；`emotion` + `emotion_scale` 1–5（部分音色）；`additions.context_texts` 语音指令，仅 TTS 2.0。
- **`enable_latex_tn` + `latex_parser: "v2"`（需 `disable_markdown_filter: true`）**：公式按 LaTeX 规整朗读。
- `explicit_language`、`silence_duration`（句尾静音 0–30000 ms）、`cache_config`（同文本缓存 1 小时），`use_segment_cache` 首包更低。
- 没有拼音标注、多音字、自定义发音词典。没有延迟数字。

### 其他
- 音色列表页 [6561/1257544](https://docs.volcengine.com/docs/6561/1257544)（2026-11-06 更新）：导航里有"音色列表-TTS3.0""SSML标记语言""音频情感标签（Inline Tag）最佳实践"三个页面，抓取时表格没加载出来，童声音色和 xiaohe 是否有 3.0 版没能确认。
- Seed TTS 3.0：品玩（二手，2026-12-02）称 1000+ 音色、100+ 语言、17 种方言、80 余个方括号标签，每百万字符 20 美元，一分钟中文配音约 0.35 元；没提延迟、儿童、多音字 — [品玩](https://www.pingwest.com/w/320114)。OpenRouter（聚合站）同价，支持 `speed` 和 [excited]、[softly] 这类标签 — [OpenRouter](https://openrouter.ai/zh-CN/bytedance-seed/seed-tts-3-0)。
- 豆包产品页 [volcengine.com/product/doubao](https://www.volcengine.com/product/doubao)：列出 Doubao-Seed-2.1-pro/turbo/lite、Seed-Evolving、Seed-Character（角色扮演）、Seed-TTS-2.0、Seed-RealtimeVoice；客户墙上有"豆包爱学"；没有 K12 专用模型 API。
- Seed 2.1 价格：pro 6/30 元（缓存 1.2），turbo 3/15（搜索摘要，datalearner 等二手，2026-06-23 发布）— [datalearner](https://www.datalearner.com/ai-models/pretrained-models/seed-2-1-pro)。2.1-lite：聚合站约 $0.11/$0.39 每百万 — [cloudprice](https://cloudprice.net/models/bytedance-doubao-seed-2-1-lite)（二手，人民币官方价未找到）。
- 方舟模型价格页 [82379/1544106](https://docs.volcengine.com/docs/82379/1544106)（2026-12-10 更新）抓不到表格；导航出现 DeepSeek-V4.1-Flash（方舟也托管 deepseek flash）。
- 方舟"低延迟"档：没找到 TPOT/首 token 的数字承诺。
- 数据：国际版 BytePlus ModelArk 文档说为内容安全会保存触发过滤的输入输出 180 天（马来西亚）— [BytePlus](https://docs.byteplus.com/ja/docs/ModelArk/BytePlus_ModelArk_Data_Processing)。国内站没找到明确"推理数据不训练、不留存"的公开条款。

## 2. 阿里云百炼

- 模型价格页 [help.aliyun.com/zh/model-studio/model-pricing](https://help.aliyun.com/zh/model-studio/model-pricing)（北京，元/百万 token）：
  - qwen3.8-flash 0.8 / 2.7（思考与非思考同价，1M 以内单档）
  - qwen-flash 0.15 / 1.5（0–128K 档）
  - qwen3-vl-plus 1 / 10（0–32K），1.5 / 15，3 / 30
  - qwen-vl-ocr（=2025-11-20 版）0.3 / 0.5；qwen3.5-ocr 0.5 / 2
  - qwen3.8-omni-flash 0.8 / 2.7（缓存 0.1）
  - qwen3.8-omni-flash-realtime：输入文本/图/视频 1.5、输入音频 6、输出文本 4.5、输出音频 12
  - 页面截断，没有语音模型价格。
- qwen-audio-3.1-asr-flash-streaming [英文页](https://www.alibabacloud.com/help/en/model-studio/qwen-audio-3-1-asr-flash-streaming)（2026-12-07 更新）：按 token 计费，北京 输入 $0.848 / 输出 $0.636 每百万 token；预编译热词和即时热词、上下文增强；中英切换、方言；标点、文本规整；不支持说话人分离；1200 RPM；无延迟数字。
- qwen3-asr-flash-realtime [页面](https://help.aliyun.com/zh/model-studio/qwen3-asr-flash-realtime)：**0.00033 元/秒（≈1.19 元/小时）**，1200 RPM；页面不写热词/ITN/延迟。
- 非流式 Qwen-Audio-3.1-ASR-Flash 0.8/2.7 元每百万 token（二手，36Kr，搜索摘要）。
- fun-asr-realtime 价格没找到。
- TTS 总览 [text-to-speech](https://help.aliyun.com/zh/model-studio/user-guide/text-to-speech)：
  - Qwen-Audio-TTS：qwen-audio-3.1-tts-plus/flash、3.0-tts-plus/flash；流式文本进、流式音频出；系统/复刻/设计音色都能用指令控制；3.x 支持行内情绪和副语言标签；**`hot_fix` 给指定词标注拼音**，也可以合成前替换词；3.1-flash 有 `language_hints`。
  - CosyVoice v3.5-plus/flash（仅北京，没有系统音色，必须先复刻或设计）；v3-plus/flash；v2。
  - qwen3-tts-flash-realtime。
  - SSML 必须一次提交完整文本，不能分段流式。
- SSML 与 LaTeX [指南](https://help.aliyun.com/zh/model-studio/ssml-latex-user-guide)：
  - SSML 支持：qwen-audio-3.1/3.0-tts-plus/flash、cosyvoice-v3.5/v3/v2。只对复刻音色和标了支持 SSML 的系统音色有效。
  - `<phoneme alphabet="py" ph="dang4 diao4">`，一字一拼音，声调 1–5；`<say-as>`（cardinal、digits、date、time、currency、measure 等）；`<break>`；`<sub alias>`；`<speak rate="0.5–2">`。
  - LaTeX 只在 cosyvoice-v3.5/v3/v2，仅中文；`$\frac{1}{2}$` 读"二分之一"。
- cosyvoice-v3.5-flash 0.8 元/万字符，v3.5-plus 1.5 元/万字符（搜索摘要，官方页）— [v3.5-flash](https://help.aliyun.com/zh/model-studio/cosyvoice-v3-5-flash)。汉字是否按 2 字符计没核实。
- 多模态音色列表里有儿童陪伴音色"龙火火"（6–10 岁）、"龙汪汪"（3–12 岁陪伴）（搜索摘要）— [multimodal-timbre-list](https://help.aliyun.com/zh/model-studio/multimodal-timbre-list)。
- AI 安全护栏 [概述](https://help.aliyun.com/document_detail/2573826.html)：输入输出防护，内容合规、敏感数据、提示词攻击、恶意 URL、幻觉等；按量计费；页面没有未成年人专项标签，没写流式检测和延迟。百炼集成的文本合规审核高级版 0.003 元/千 token（搜索摘要）— [百炼用户护栏](https://help.aliyun.com/zh/document_detail/2923687.html)。
- 数据：百炼称除非客户明确同意，不用客户业务数据开发或改进模型 — [训练数据披露](https://www.alibabacloud.com/help/zh/model-studio/qwen-and-wan-training-data-disclosure)；隐私页称"never use your data for model training"，但会依法存储调用数据 — [privacy notice](https://help.aliyun.com/en/model-studio/privacy-notice)。V2EX 用户转述 Coding Plan 条款例外（未核实，与本产品无关）。

## 3. 腾讯云

- TTS 计费 [1073/34112](https://cloud.tencent.com/document/product/1073/34112)（2026-10-26 更新），后付费元/万字符：超自然大模型 2.0 音色 2.5（单档）；超自然 1.0 6.5→4.9；大模型音色 1.2→0.55；精品 0.3。默认并发：超自然 10，大模型/精品 20。免费额度：超自然 2 万字符、大模型 10 万字符。没提童声。
- ASR 计费 [1093/35686](https://cloud.tencent.com/document/product/1093/35686)（2026-11-19 更新）：实时识别 大模型 2.0 **1.0 元/小时**（预付低到 0.85）；大模型 1.0 4.8 元/h 起；基础 3.2 元/h 起。并发扩容 2.0 200 元/并发/月（最多 50）。基础版每月 5 小时免费。
- 实时 ASR 接口 [1093/48982](https://cloud.tencent.com/document/product/1093/48982)（2026-11-27 更新）：引擎 `Hy-ASR-3.0-preview`（大模型 2.0，中英 + 20 方言）；`16k_zh_en`（中英混 + 31 方言）；**`16k_zh_edu`、`16k_en_edu`（教育）**；`hotword_list` 临时热词 128 个；**`convert_num_mode` 0 中文数字 / 1 智能转阿拉伯 / 3 数学转换**；`vad_silence_time` 500–2000 ms；情绪识别付费。必须 1:1 实时发包。没有儿童引擎，没有延迟数字。
- 智聆口语评测 SOE：购买指南 [884/19329](https://cloud.tencent.com/document/product/884/19329)（2026-07-08 更新）后付费 0.005 元/次（5 元/千次），预付 3–4 元/千次；按 20 个英文词或 20 个汉字为一次计；中英文分开计费；默认 20 并发，50 以内免费。计费 FAQ [884/32593](https://cloud.tencent.com/document/product/884/32593)（2026-01-16，早于 6 月）。页面没提少儿模式。

## 4. 讯飞

- 语音评测流式 API [IseAPI](https://www.xfyun.cn/doc/Ise/IseAPI.html)（无更新日期）：`ent` cn_vip/en_vip；中文题型 read_syllable/word/sentence/chapter；英文还有 topic、retell、picture_talk 等；**`group` = adult/youth/pupil（小学），只对中文词、句、篇**；**`grade` = junior（1–2 年级）/ middle（3–4）/ senior（5–6），只对中文句、篇**；中文输出 phone_score、tone_score、fluency、integrity；新建应用约每天 500 次免费；没写价格。
- Spark-ASR-2.0（2026-09-23）：中英混、202 种方言自动识别；"语音听写大模型（中英）V2.0"单次 ≤60 秒；应用级/会话级热词与上下文；自动标点、规整数字单位和公式、过滤语气词；官方白皮书方言 CER 8.05%（业界 SOTA 26.62%）等 — [人人都是产品经理](https://www.woshipm.com/ai/6500477.html)（二手，2026-11-26）；[同花顺](https://news.10jqka.com.cn/20260923/c680212266.shtml)（二手）。单价、首字延迟、并发都没找到。
- 超拟人合成价格、首包、并发：没找到。
- 有限时折扣（七折、新客六折到 2026-12-31），不能当常规价。

## 5. MiniMax

- 官方价格 [platform.minimax.cn](https://platform.minimax.cn/docs/guides/pricing-paygo)：speech-2.8-turbo 2 元/万字符，speech-2.8-hd 3.5 元/万字符；**汉字按 2 字符计**。文本模型：**MiniMax-M4 5/20 元，MiniMax-M3.1-Flash 1/4 元**（每百万 token，缓存 0.3/0.1）；M3 历史价 2.1/8.4。priority 档 1.5 倍价。语音资源包 RPM 60/200/500。没有延迟数字。

## 6. 其他文本大模型

- DeepSeek（沿用 2026-12-10 抓取）：`deepseek-flash` = V4.1-Flash-1017，非峰 $0.15/$0.60，峰 $0.30/$1.20，缓存 $0.003/$0.006；峰时北京 9–12、14–18 点工作日；Flash 并发 2500；思考默认开；支持视觉、JSON、工具调用 — [DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing)。
- DeepSeek 开放平台条款（2026-04-22 发布，04-29 生效，早于 6 月）：没写 API 输入输出是否用于训练，指向隐私政策 5.5；开发者是个人信息处理者（控制者）；未成年人只在开头提了一句 — [条款](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)。个人博客分析认为条款对 API 训练用途"既不确认也不否认"（二手）— [cncsmonster](https://cncsmonster.github.io/posts/deepseek-api-data-training-policy/)。
- Kimi：K2.6 官方资源页（2026-08）输入 $0.95 / 缓存 $0.16 / 输出 $4.00 — [kimi.com](https://www.kimi.com/zh-cn/resources/kimi-k2-6-pricing)；K3 / K3.1 Pro 出现在二手文章，价格互相矛盾 — [tech-insider](https://tech-insider.org/kimi-ai-pricing-k3-1-pro-api-top-up-vs-membership-plans-2026/)。
- 智谱：GLM-5.1 于 2026-04-08 发布，同时第三次提价 — [Bloomberg](https://www.bloomberg.com/news/articles/2026-04-08/zhipu-hikes-prices-again-as-china-ai-monetization-wave-quickens)（早于 6 月）；GLM-5 国内 4/18 元（二手，称 2026-11-18 核对）— [devtk](https://devtk.ai/zh/models/glm-5/)；OpenRouter 上最新 GLM-5.4 $1.40/$4.40（二手）— [mecanik](https://mecanik.dev/zh-cn/tools/ai-pricing/glm-api/)；GLM-4.7-Flash 免费（二手）。
- 文心 ERNIE：没查。
- 教育专用：豆包爱学 2026-01 进豆包 App 主入口、9 月上线"同步课"（二手，2026-02 报道及后续）— [新浪](https://finance.sina.com.cn/roll/2026-02-10/doc-inhmhvwq1480722.shtml)。没找到任何厂商对外开放的"K12 教育大模型 API"及价格。

## 7. 视觉 / 作业照片

- ExamOCRBench（澳鹏，2026-10-28，二手报道）：2464 页中国小学真实试卷，语数英，22636 小题；整页全对才算对。PageScore：GPT-6 Astra 58.18%，GPT-5.6 Sol 53.41%，**Qwen3.8-Max 42.32%**，Claude Opus 5 36.75%，**Doubao-Seed-2.1-Pro 33.22%**；**Qwen 手写精确匹配率最高**；所有模型在证据不足时仍硬判，比例 58.96%–91.94%；拒判召回最高 41.04% — [凤凰网](https://tech.ifeng.com/c/8xax8Wfsbur)。没测 DeepSeek、GLM。
- 2025-10 arXiv 2510.05538 评测多模态模型批改手写作业（只见到标题）。

## 8. 声纹

- 商用声纹 API（讯飞、腾讯、阿里、火山）价格：没找到。火山价格页没有声纹。
- ChildAugment（2024）：成人训练的嵌入提取器用在儿童语音上，EER 相对上升 40–45% — [arXiv 2402.15214](https://arxiv.org/pdf/2402.15214)。
- 2025-02 论文讨论儿童声音随年龄变化，给了纵向儿童测试集 — [arXiv 2502.10511](https://arxiv.org/html/2502.10511v1)。
- 没找到 CAM++ 在儿童上的 EER。

## 9. 内容安全

- 阿里 AI 安全护栏见第 2 节。
- 易盾 2026 年在 AI 内容风控市场份额约 43.7%，服务 100+ AIGC 客户（艾瑞报告，36Kr 转载，二手，2026-06-17）— [36Kr](https://www.36kr.com/p/3856511775462657)。
- 没找到易盾、数美、火山的"未成年人专项"检测标签的官方说明。

## 10. 粗算（每孩子·分钟）

假设见报告第 10 节。
- 现用：ASR 2.0 0.0167 + DeepSeek flash 峰时 0.0225 + TTS 2.0 0.045 = 约 0.084 元。
- TTS 3.0 替换 2.0：成本不变（0.045）。
- Qwen3.8-Flash 替换 DeepSeek（不算缓存）：0.0144，比 DeepSeek 峰时便宜，比非峰（0.0113）贵。
- Seed-Realtime 1.0：0.2 元/分钟。
- qwen3.8-omni-flash-realtime：按每秒 25 个音频 token 假设约 0.03 元/分钟（假设未核实）。
