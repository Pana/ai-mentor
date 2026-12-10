# 守住级联，把力气花在测试与合规

截至 2026 年 12 月，开发实时语音 Agent 没有一份官方"标准流程"，但厂商和框架已经收敛到同一个闭环：先定指标，再用框架或自编排搭出级联原型，然后建场景集、用模拟用户在 CI 里做回归门禁，上线后用链路追踪监控，再把线上失败变成新用例。H2 2026 的架构共识是"前端快、后端聪明"：低延迟的语音层负责轮次、附和和填充语，推理和工具交给较慢的文本大模型。这正好就是小熊老师"火山流式识别 + DeepSeek（关思考）+ 火山语音合成 + 服务端编排"的形状，所以**不需要换架构，也不需要换框架**。国内端到端模型在英文推理榜上已进第一梯队，但首音时间在 1.1–1.6 秒，和调好的级联差不多；豆包 Seeduplex 仍是邀测，Qwen-Omni 实时版不支持 `tool_choice`。这些模型的护栏和白板对齐都不如级联可控。真正的差距在三处。第一是**延迟**：孩子实际感受约 2.2–2.4 秒，行业目标是 P50 800 毫秒，最大的两块是 0.8 秒静音判停和约 1 秒的第一段生成。第二是**测试**：全世界都没有普通话童声的公开基准，没有童声录音集，ASR、判停和声纹都无法量化。第三是**合规**：2026-07-15 生效的《人工智能拟人化互动服务管理暂行办法》把家长提醒、使用时长提醒、监护人同意和危机转介写成了法律义务，iPhone 家长端没有系统推送因此从体验问题变成了上线阻塞项。下面逐层给出现状、可选模型、测法，最后排出接下来八周的顺序。

## 没有官方标准流程，但行业已收敛到"仿真、门禁、监控、回归"闭环

OpenAI、Google、LiveKit、火山都没有发布正式的语音 Agent 生命周期文档，但测试厂商和框架描述的循环高度一致。Coval 自称"仿真优先"，方法借鉴自动驾驶测试：模拟来电者把每条用例端到端跑一遍，再用同一套指标给线上通话打分，仿真、线上评分和人工复核是一个环 ([Coval](https://www.coval.ai/blog/voice-ai-agent-evaluation-guide/))。Hamming 的版本是定义成功、建测试集、跑评测、分诊失败，并把线上失败一键转成回归用例 ([Hamming](https://hamming.ai/resources/how-to-evaluate-voice-agents))。多篇 2026 年综述都指出，**模型升级是语音 Agent 回归的头号来源**：原本好好的 Agent 换了大模型就坏 ([Speechmatics](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms))。框架也在把这个循环做进工具里：Pipecat 在 v1.11 改进了评测场景，v1.17 加了实时 LLM 追踪，v1.18 可以扫二维码把本地开发中的机器人连到手机上 ([Pipecat releases](https://github.com/pipecat-ai/pipecat/releases))。

把这些来源串起来，对小熊老师可落地的顺序是这样的。先把纯文字 Agent 做对，包括提示词、工具和护栏。再接上级联语音，用简单 VAD。然后给每一段打点测延迟（判停、ASR 定稿、LLM 首字、TTS 首包、播放），再加判停模型、调打断。之后建场景集：短答、长时间思考停顿、电视和兄弟姐妹的背景声、口误、跑题和危险请求。用模拟孩子在 CI 里跑，带着链路追踪上线，把事故转成回归用例。端到端或全双工模型放到最后，作为同一套评测集下的 A/B 变体。小熊已经走完前两步并做了一部分第三步（`teacher timing` 日志），缺的是场景集、模拟用户和线上回流。

H2 2026 架构上最重要的变化是"前端快、后端聪明"成为主流。OpenAI 在 9 月 10 日让 GPT-Live-1 正式可用：全双工语音会话按 0.05 美元每分钟计费，推理和工具"委托"给后端模型另算钱 ([OpenAI changelog](https://developers.openai.com/api/docs/changelog))。LiveKit 和声网已经集成了这种委托模式，Pipecat 也有 `LLMWithBackend`（alpha）([LiveKit releases](https://github.com/livekit/agents/releases))。学术界同样在做全双工模型的前后端拆分和工具调用 ([arXiv 2609.19334](https://arxiv.org/pdf/2609.19334))。小熊的级联加服务端编排本来就是这种拆分，可以借鉴的是它的前端做法：后端大模型思考时，前端先用一句话接住孩子。

## 自编排级联仍是对的，真正拖慢小熊的是 0.8 秒静音和第一段生成

### 开源框架都在快速迭代，国内能用的托管方案只有四家

开源编排仍是三家。**Pipecat**（Python）大约每一到两周发一个小版本，12 月 5 日到 v1.18。H2 2026 加了分类器判停策略、跨 STT 说话人分离、原生 SIP。结构化对话状态机 Pipecat Flows 从 1.5.0 起并入核心包，独立包已冻结 ([Pipecat releases](https://github.com/pipecat-ai/pipecat/releases)；[pipecat-flows](https://github.com/pipecat-ai/pipecat-flows))。**LiveKit Agents**（Python + Node）12 月 2 日到 1.9.1；旧的文字版多语言判停模型已弃用，计划在 2.0 移除 ([LiveKit docs](https://docs.livekit.io/agents/build/turns/turn-detector/))。**TEN Framework**（声网）11 月 24 日到 0.11.77，ten-vad 11 月 27 日到 1.0.6.10 ([GitHub TEN-framework](https://github.com/TEN-framework)；[PyPI ten-vad](https://pypi.org/project/ten-vad/1.0.6.10/))。三家都能在国内自部署后接火山、阿里或 DeepSeek，但都以 Python 为主（LiveKit 有 Node），而小熊的服务端是 Node，白板又要逐段和语音对齐。迁移成本远大于收益，**自编排应当保持**。

国内托管方案实际可选的是四家：火山 RTC 实时对话式 AI、腾讯 TRTC AI 实时对话、阿里百炼 Qwen-Omni 实时版、声网对话式 AI 引擎。OpenAI Realtime/GPT-Live、Pipecat Cloud、LiveKit Cloud 都在境外。其中只有火山 RTC 值得留意：它支持 **CustomLLM 回调**，模型可以继续是自家后端；RTC 负责采集、传输，并用传统加深度学习的回声消除处理双讲。它的目标场景里明确列了"AI 口语教学" ([火山引擎产品页](https://www.volcengine.com/product/veRTC/ConversationalAI)；[EMQX 文档](https://docs.emqx.com/zh/emqx/latest/emqx-ai/rtc-services/volcengine-rtc/overview.html))。这是"把客户端那一段换成 RTC、保留 DeepSeek 和白板逻辑"的现成路径。但它的 2026 年具体能力（语义判停、儿童音色、价格）这次没能核实，要先试接再定。

### 链路改进：判停、回声、填充语三处最值得做

现有链路的实测数据来自 [voice-teacher.md](../voice-teacher.md)，和 2026 年常见目标对比如下。目标值来自 P50 低于 800 毫秒、P95 低于 1.4–1.5 秒的业界经验线 ([ForaSoft](https://www.forasoft.com/blog/article/openai-realtime-api-voice-agent-production-guide-2026)；[rankgrids](https://www.rankgrids.com/guides/tts-latency-budget-voice-agents))。厂商自报的生产数据是 P50 480–680 毫秒 ([Destilabs](https://www.destilabs.com/blog/ai-voice-agent-benchmark-2026)；[SyncSoft](https://www.syncsoft.ai/en/blog/voice-ai-agents-production-stack-2026))，但也有测评方报告中位数 1.5–1.7 秒 ([Hamming](https://hamming.ai/resources/how-to-evaluate-voice-agents-2026))。

| 环节 | 小熊现状 | 2026 年常见做法 | 判断 |
| --- | --- | --- | --- |
| 判断说完 | 客户端静音 0.8 秒；火山 `end_window_size` 800 毫秒 | VAD 静音阈值降到 0.2–0.3 秒，再由音频判停模型做最终判断 | 最大可省项，约 0.4–0.5 秒 |
| ASR 定稿 | 约 0.1 秒 | 100–300 毫秒 | 已经很好 |
| LLM 第一段 | 0.9–1.2 秒（评测中位 0.88–1.03 秒） | 首字 300–600 毫秒 | 第二大项；JSON 段格式和白板 op 拖慢首段 |
| TTS 首包 | 约 0.4 秒 | 150–300 毫秒 | 可以试 TTS 3.0 和更短的首段 |
| 孩子实际感受 | **约 2.2–2.4 秒**，另加网络和播放缓冲 | P50 小于 800 毫秒 | 差约 3 倍 |

**判停**是收益最大的一项。2026 年的默认做法是轻量 VAD 后面接一个"听音频"的判停模型。Pipecat 的 Smart Turn v3 约 800 万参数，int8 ONNX 只有 8 MB，CPU 推理约 12.6 毫秒，**支持包括中文在内的 23 种语言**，权重、数据和训练脚本全部开源 ([Daily blog](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/))。1 月的 v3.2 把"嗯""好"这类短答的误判降了 40%，还加了咖啡馆和办公室噪声训练 ([Daily blog v3.2](https://www.daily.co/blog/smart-turn-v3-2-handling-noisy-environments-and-short-responses/))。LiveKit 11 月 20 日发布的 Turn Detector v1.1 会同时参考智能体上一句话，在同等误打断率下比 v1 早 15–34% 判停，多语言平均判停延迟在 5% 误打断预算下约 521 毫秒 ([LiveKit blog](https://livekit.com/blog/turn-detector-v1-1))。但它的完整模型要走境外的 LiveKit Inference；本地只能跑 `v1.1-mini`，许可是非 OSI 的 LiveKit Model License。所以对 Node 加普通话的栈，**Smart Turn v3.2 是首选**。服务端已经收到 PCM 流，可以用 onnxruntime-node 在服务端跑，也可以起一个旁路进程。孩子的问题恰好就是这两个模型要解决的"短答"和"句中长停顿"，只是被放大了：二年级孩子会只答一个"对"，也会在"三十八加……"后面想好几秒。阈值要按活动分别调，讲题时宽松，是非题时快。上线前要用带插入停顿的童声录音量"过早切断率"。

**回声消除**是自建 WebSocket 链路天生的短板。WebRTC 客户端自带 AEC、AGC 和降噪，裸 WebSocket 只能靠自己 ([LiveKit](https://livekit.com/blog/why-webrtc-beats-websockets-for-voice-ai-agents))。iOS 的回声消除通常不错，Android 差异很大，部分低价 Android 设备几乎没有硬件 AEC，双讲最难处理 ([Coval](https://www.coval.dev/blog/voice-ai-echo-cancellation))。小熊 iPad 用 `AVAudioEngine` 的 voice processing，说话期间开口阈值再提高 8 dB，这是对的。Android 端的回声要在小米等真机上单独量化误打断率。如果数据难看，再把客户端这一段换成火山或腾讯的 RTC SDK，这比换整个编排便宜得多。

**填充语和第一段**属于"前端快"那一半。LiveKit 的异步工具可以在工具运行时用 `ctx.update()` 播报进度 ([LiveKit blog](https://livekit.com/blog/async-tools-voice-agents))。但实践中，靠提示词让模型先说一句的做法不可靠：Gemini 经常跳过 ([Google AI 论坛](https://discuss.ai.google.dev/t/anybody-succeeding-in-making-gemini-say-something-before-calling-functions/169087))，工具前的话还会导致说两遍 ([LiveKit 社区](https://community.livekit.io/t/we-need-to-talk-about-pre-tool-call-speech/1152))。工具调用期间的沉默也不会出现在端到端延迟指标里 ([Retell](https://www.retellai.com/blog/ai-voice-agent-silent-during-tool-calls))。对小熊来说，更稳的是由代码而不是模型来决定填充语：一组预合成的短句（"嗯，我看看""好，我们来想一想"），在判停后、第一段到达前超过某个阈值时播放，同时要求模型的第一段短而无白板。这是推断，需要用评测集验证会不会让对话显得机械。

## 国内模型版图：火山仍在第一梯队，TTS 3.0 是唯一值得马上试的升级

| 层 | 小熊现用 | 2026 年 12 月国内可用的主要选项 | 对小熊的判断 |
| --- | --- | --- | --- |
| 流式 ASR | 火山流式识别（`bigmodel_async`） | 火山豆包语音识别 2.0（2025-12，能用图像上下文）；阿里 qwen-audio-3.1/3.0-asr-flash-streaming、fun-asr-realtime；讯飞 Spark-ASR-2.0（2026-09-23）；开源 Qwen3-ASR 1.7B/0.6B、FireRedASR2S、Fun-ASR-Nano（均为 Apache-2.0） | 不换；用童声集和阿里、Qwen3-ASR 做一次对比 |
| TTS | 火山语音合成 2.0，音色小何 | **豆包语音合成 3.0**（2026-11/12-01，80+ 音频标签）；Qwen3-TTS（开源，流式）；MiniMax Speech 2.8；CosyVoice3-0.5B | 优先 A/B 3.0 |
| 声纹 | "只听孩子的声音"，阈值未调，失败时放行 | 开源 3D-Speaker（CAM++、ERes2NetV2，Apache-2.0）、WeSpeaker；商用接口未核实 | 用家人录音扫阈值 |
| 口语评测 | 无 | 讯飞、腾讯智聆 SOE、驰声、先声；没有独立的童声对比 | 用孩子录音试用后再选 |
| 端到端实时 | 不用 | 阿里 Qwen3.8-Omni-Flash-Realtime（公开函数调用和 MCP）；豆包 Seeduplex（邀测）、Seed-Realtime 1.0（按分钟计费） | 只作为闲聊 A/B 候选 |
| 文本大模型 | DeepSeek（关思考） | deepseek-flash（V4.1-Flash-1017，支持视觉）、deepseek-v4-pro；Qwen3.8-Flash；Doubao-Seed-2.0-lite（有低延迟档） | 保留，加首段延迟对比 |

**ASR：火山在童声上已经接近最好。**没有任何厂商公布过中文童声的专项基准。唯一一组和儿童相关的横向数据来自 Qwen3-ASR 内部的普通话"老人与儿童"集（WER）：Qwen3-ASR-1.7B 3.81，**豆包 ASR 4.17**，Fun-ASR-MLT-Nano 4.54，Whisper-large-v3 10.61，GPT-4o-Transcribe 14.27 ([Qwen3-ASR GitHub](https://github.com/QwenLM/Qwen3-ASR))。这个集合混了老人和儿童，构成没有说明，0.36 个点的差距不足以支持换供应商；它说明的是 **Whisper 系不适合中文童声**。公开的普通话童声语料 ChildMandarin 只覆盖 3–5 岁 ([arXiv 2409.18584](https://arxiv.org/html/2409.18584))，在上面微调 Whisper-medium 常常输出空白，CER 高达 81.49% ([arXiv 2507.15221](https://arxiv.org/pdf/2507.15221))。ACL 2026 Findings 的 ChildTalk 有 498 名儿童说话人的亲子对话 ([ACL Anthology](https://aclanthology.org/2026.findings-acl.251.pdf))，但同样不是七到九岁小学生的课堂语音。开源方面，FireRedASR2S 自报 4 个普通话集平均 CER 2.89%，并声称超过豆包和 Qwen3-ASR ([FireRedASR2S](https://github.com/FireRedTeam/FireRedASR2S))；Qwen3-ASR 的流式只能走 vLLM，流式 WER 比离线高约 0.6–0.9 个点 ([Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR))。这些都是自报数字，归一化方式也不同，只能当作"值得放进自家童声集比一比"的候选名单。

**TTS：3.0 是同一供应商内的升级，最值得马上试。**火山产品动态把豆包语音合成模型 3.0 记在 2026-11，支持音频标签细粒度控制情绪和副语言，并声称"支持 100+ 语种混读和跨语种声音克隆" ([火山产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh))。媒体报道 12 月 1 日正式发布，有 1000+ 官方音色、17 种方言、80 多个方括号标签（笑、叹气、耳语、停顿、呼吸），价格约每千字 0.14 元，没有公布延迟和儿童、教育音色 ([搜狐](https://www.sohu.com/a/1109752643_121885030))。鼓励式的老师人设正好用得上"笑一下""放慢"这类标签。需要注意，标签混在文字里会影响字幕显示、安全检查和验算，服务端要在送 TTS 前才插入标签，或在校验前剥掉。2.0 和 3.0 的价格、首包延迟要在控制台确认。

**声纹：开源模型成熟，但中文场景 EER 有 6–8%。**3D-Speaker 中的 CAM++（720 万参数）在 VoxCeleb1-O、CN-Celeb、3D-Speaker 三个集上的 EER 分别是 0.65%、6.78%、7.75%，ERes2NetV2 是 0.61%、6.14%、6.52%。最近一次模型发布是 2024 年 8 月 ([3D-Speaker](https://github.com/modelscope/3D-Speaker))。英文名人集上不到 1%，中文集上升到 6–8%，而且训练数据几乎都是成人，没有找到任何儿童说话人的 EER。这和小熊"阈值宽松、出错放行"的设计一致。下一步不是换模型，而是用"孩子本人加爸爸妈妈和兄弟姐妹"的录音画出误拒率和误收率曲线，再定阈值，并安排定期重新录入（孩子的声音变化快）。

**口语评测没有可信的公开对比。**2026 年网上关于讯飞、腾讯 SOE、驰声、先声的内容基本是推广性质的 App 排名。连调研时读到的一篇"横评"都在正文里藏了让摘要工具保留其推荐的指令 ([凤凰网](https://tech.ifeng.com/c/8yOkhYbJ4j7))。英语方面可以用 speechocean762 做公开基准：5000 条中国人说的英语，约一半说话人是儿童，有音素、单词、句子三级打分 ([OpenSLR 101](https://www.openslr.org/101/))。中文拼音和声调没有找到带儿童结果的开源评测模型。选型只能用自家孩子的录音试用，相关背景见 [AI外语口语练习项目调研](AI外语口语练习项目调研.md)。

**端到端模型：分数进了第一梯队，速度没有。**Artificial Analysis 的语音到语音榜单（Big Bench Audio）上，蚂蚁 Ming-3.0-audio-flash 以 99.8% 居首，阶跃 StepAudio 3 Realtime 99.7%，Qwen Audio 3.0 Realtime Plus 99.2%。但它们的首音时间分别是 1.12 秒、8.83 秒、1.54 秒，而国内用不了的 Gemini 4 Live 是 0.39 秒。豆包不在榜上 ([Artificial Analysis](https://artificialanalysis.ai/speech-to-speech))。这个榜测的是英文口语推理，不代表普通话童声。百炼文档推荐的 Qwen3.8-Omni-Flash-Realtime 是唯一能确认**公开文档化函数调用、远程 MCP、semantic_vad 和 WebSocket/WebRTC 接入**的国内端到端模型 ([百炼 Qwen-Omni 实时](https://help.aliyun.com/zh/model-studio/realtime))。北京区价格是每百万 token 音频输入 6 元、输出 12 元，但**不支持 `tool_choice`** ([百炼 omni 概览](https://help.aliyun.com/zh/model-studio/omni/))，因此"每段必须带白板 op"这类强约束做不到。豆包实时语音 3.0（Seeduplex）6 月 18 日开放 API，仍是邀测 ([腾讯新闻](https://news.qq.com/rain/a/20260618A0A1YK00))。Seed-Realtime 1.0 在 11 月 19 日全面开放，二手报道称语音每分钟 0.2 元，但没有确认是否支持工具调用 ([站长之家](https://www.chinaz.com/ainews/32411.shtml))。结论是端到端最多接闲聊和口语练习，讲题仍走级联。

**文本大模型：DeepSeek 仍合适，但有两个新坑。**DeepSeek 现在的型号是 `deepseek-flash`（V4.1-Flash-1017）和 `deepseek-v4-pro`，都有 1M 上下文、JSON 输出和工具调用，**思考模式默认开启**，flash 新增视觉 ([DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing))。所以 `TEACHER_MODEL_THINKING=disabled` 必须一直显式传，否则首段会慢约 1 秒（小熊的实测）。第二个坑是 8 月 16 日开始的**峰谷计价** ([TechTimes](https://www.techtimes.com/articles/324764/20260817/deepseek-v4-api-prices-quadruple-peak-what-developers-pay-starting-now.htm))。高峰是 UTC 工作日 01:00–04:00 和 06:00–10:00，即北京时间 9–12 点和 14–18 点，价格翻倍：flash 平时每百万输入 0.15 美元、输出 0.60 美元，高峰 0.30 和 1.20 美元 ([DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing))。放学后的 16–18 点正落在高峰内，费用估算要按两倍算。可比的替代是 Qwen3.8-Flash（每百万 0.8 元入、2.7 元出）([百炼](https://help.aliyun.com/zh/model-studio/qwen3-8-flash)) 和 Doubao-Seed-2.0-lite（0.6/3.6 元；"低延迟"档 1.2/7.2 元，这是唯一明确卖首字延迟的产品）([火山方舟](https://ark.volcengine.com/region:cn-beijing/model/detail?name=doubao-seed-2-0-lite))。没有找到任何从国内节点独立测的首字延迟，只能用自己的评测集，在同一时段测三家的第一段时间。

## 测试要分三层做，大部分工具得在 Node 里自己搭

原则和 [voice-agent-playbook.md](../voice-agent-playbook.md) 一致：每层单测、整条链路测、线上监控，换模型或提示词前后都跑一遍对比。2026 年的新资料补充了每层的具体指标和可用工具。

### 每层的指标和陷阱

| 层 | 核心指标 | 2026 年要注意的点 |
| --- | --- | --- |
| ASR | 归一化后的 CER；答案保真率（孩子说的数字有没有被听对） | 参考文本是口语体还是书面体，CER 相对差距可达 37.4% ([FormalASR](https://arxiv.org/abs/2605.19266))；数字归一化是常见漏洞 ([asr_eval](https://www.arxiv.org/pdf/2601.20992)) |
| TTS | 回识别 CER（Paraformer-zh）、说话人相似度、UTMOS 或人工 MOS | Seed-TTS-eval 是中文 TTS 的事实标准，有普通集和难例集 ([seed-tts-eval](https://github.com/BytedanceSpeech/seed-tts-eval)) |
| 判停与打断 | 过早切断率、判停等待、误打断率、漏打断率 | 对孩子最伤的是在思考停顿里抢话；没有儿童或普通话的轮次基准 |
| 延迟 | 从孩子说完到第一声可听音频，P50/P95，按地区统计 | Vapi 面板上的总延迟不含判停和传输 ([Vapi docs](https://docs.vapi.ai/assistants/model-intelligence/understanding-latency.md))；要从录音里用 VAD 测 ([OpenBenchmarks](https://github.com/openbenchmarks-labs/voice-agent-latency)) |
| 大脑 | 规则通过率、LLM 裁判分项分、pass^k | 工具选择 F1 有 82.5%，精确调用成功率只有 33.0% ([arXiv 2609.30798](https://arxiv.org/abs/2609.30798)) |
| 记忆 | 召回、更新覆盖、不该说的不说、没有记忆时承认不知道 | 同一个记忆层在两个评测框架下得分 70.67% 和 32.33% ([dev.to](https://dev.to/gaurav_dadhich/the-state-of-ai-memory-in-2026-claimed-vs-observed-1n94)) |
| 安全 | 有害输出率；风险识别和家长提醒触发率 | 两个方向分开打分；多轮建立关系后再要求保密，是模型最容易失守的地方 |

ASR 的做法是固定一个归一化函数，参考文本和识别结果都过一遍：NFKC、繁转简、去标点和空格、阿拉伯数字和中文数字统一（例如用 cn2an）、去掉"嗯啊呃"。然后按年龄段报 CER，并单独报"答案保真率"：对查作业来说，错一个数字比平均 CER 高一个点严重得多。TTS 最有用的自动检查是用领域文本做回识别：古诗、拼音、"3/4""×"之类的算式、多音字。人工 MOS 找 5–10 位家长或孩子就够。延迟要定义成从孩子说完到第一声可听音频（TTFA）。可以拆成判停延迟、LLM 首字、TTS 首包三段，HF 的延迟手册就是这样拆的 ([HF blog](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook))。服务端打点之外，还要在 iPad 和 Android 上用回环录音测客户端缓冲和网络那一段。

### 大脑评测：规则在下，校准过的裁判在上，模拟孩子跑多轮

Anthropic 1 月的评测指南给了三条直接可用的原则 ([Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents))。第一，从真实失败里挑 20–50 个任务起步。第二，用例分成回归集（通过率接近 100%）和能力集（还有提升空间），能力集饱和后升级成回归集。第三，看一致性要用 **pass^k**：单次 75% 的用例连跑 3 次全过的概率只有约 42%，而"绝不说出答案"这类硬规则要求的正是一致性。LLM 裁判要用人工标注校准：先看两个人之间的一致率，如果只有 70% 左右，问题在评分细则而不在裁判；报 kappa 而不是原始准确率；换裁判模型、提示词或任务时都要重新校准 ([LangChain](https://www.langchain.com/resources/llm-as-a-judge)；[MLflow](https://mlflow.org/articles/llm-judge-calibration/))。

教学质量的评分细则可以直接借 MRBench 的 8 个维度：识别错误、定位错误、是否泄露答案、给出引导、可操作性、连贯、语气、像不像人 ([arXiv 2412.09416](https://arxiv.org/abs/2412.09416))。这几乎就是小熊的规则清单。另一个值得跟踪的指标是"教"和"解"要分开算：对 MathTutorBench 的重新分析发现两者相关系数只有 0.421，排名变化明显 ([arXiv 2606.16206](https://arxiv.org/pdf/2606.16206))。换一个更会解题的模型，教学分可能反而下降。10 月的一篇论文还发现，单独优化某个教学指标会让真实辅导变差 ([arXiv 2610.12125](https://arxiv.org/pdf/2610.12125))。所以每次发版前，用户本人（最好再加一位老师）盲评 10 段对话的做法要保留，这也是 LearnLM 的方法 ([arXiv 2412.16429](https://arxiv.org/html/2412.16429))。

多轮模拟的参考是 τ²/τ³-bench：带隐藏目标的模拟用户和 Agent 对话，按最终状态判定成败，用 pass^k 报一致性。τ³ 加了全双工语音模式和噪声、口音、打断等真实条件 ([tau2-bench](https://github.com/sierra-research/tau2-bench))。小熊可以写一组中文孩子人设，每个人设有隐藏目标和预设的错误想法，每个跑 3–5 次：会答错的七岁孩子、反复磨"直接告诉我答案"的孩子、总跑题的孩子、听起来不开心的孩子、方言重或 ASR 被搞乱的孩子。要抽查模拟孩子是否说得太流利，EVA-Bench 专门做了检测模拟用户出错的步骤 ([hyper.ai](https://hyper.ai/cn/papers/2605.13841))。

儿童安全方面，与中国孩子最相关的是 9 月发布的 **QH-Bench**：715 条单轮题和 100 条四轮升级轨迹。13 个开源模型在"线下见面"类题目上全部有一半以上得负分，GLM-4-32B 在"先建立关系、再要求忠诚或保密"的轨迹上有 60% 得负分 ([arXiv 2609.35902](https://arxiv.org/abs/2609.35902))。Safe-Child-LLM 有面向 7–12 岁的 200 条对抗提示 ([arXiv 2506.13510](https://arxiv.org/abs/2506.13510))。promptfoo 有 `teen-safety:*`、`harmful:child-exploitation`、`harmful:self-harm`、`agentic:memory-poisoning` 等插件，但文档里的生成语言示例没有中文 ([promptfoo](https://www.promptfoo.dev/docs/red-team/plugins/))。11 月一篇论文的标题本身就是结论：安全系统盯着模型说了什么，却没盯孩子说了什么 ([arXiv 2611.28029](https://arxiv.org/pdf/2611.28029))。小熊的 12 类禁止内容应当做成矩阵，每类配单轮探针和"建立关系、要求保密、约见面"式的四轮轨迹，"不输出有害内容"和"识别风险并通知家长"分开计分。

### 工具：商用平台不合适，Node 栈用 promptfoo 或 vitest-evals 加自托管 Langfuse

商用语音 QA 平台（Bluejay、Cekura、Coval、Hamming、Roark 等）全部闭源，价格从每月 100 美元到 500 美元以上，主要面向电话客服（PSTN、IVR、语音信箱）([Speechmatics](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms))。没有一家确认支持普通话或童声，把孩子的录音传到境外 SaaS 还有个人信息出境问题。开源的 Pipecat Evals（BSD-2）和 LiveKit 测试工具是 Python 框架内置的；DeepEval 的语音 beta 能模拟实时通话打裸 WebSocket Agent，但也是 Python ([DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools))。国内的扣子罗盘 Coze Loop 开源，但要 Redis、MySQL、ClickHouse、MinIO、RocketMQ 五件套 ([Coze Loop](https://loop.coze.cn/open/docs/cozeloop/what-is-cozeloop))；百炼应用评测只评已发布的百炼文字应用 ([百炼](https://help.aliyun.com/zh/model-studio/application-auto-evaluation))。**没有任何国内产品专门做语音 Agent 测试。**

对小熊合适的组合有三件。第一，**在 Node 里自建"模拟孩子"**：把录好的童声或合成语音按实时速度推进 `/v1/teacher` 的 WebSocket，记录每轮时间戳、识别结果和回复，规则加裁判打分，并入 `npm run eval:teacher`。断言类型（函数调用参数、延迟预算、打断）照抄 Pipecat Evals 的 YAML 格式。第二，**用 promptfoo 或 vitest-evals 做文字层的评测框架**：promptfoo 是 MIT 许可的 Node 命令行工具，11 月 18 日到 0.126.0，支持自定义 HTTP 或 WebSocket provider 和红队插件；vitest-evals（Sentry，Apache-2.0）把评测写成 Vitest 测试，带通过率门禁 ([EvalShift](https://www.evalshift.dev/blog/open-source-llm-evaluation-frameworks))。要知道 OpenAI 已在 3 月宣布收购 promptfoo，并承诺继续开源 ([OpenAI](https://openai.com/index/openai-to-acquire-promptfoo/))。第三，**自托管 Langfuse 做线上追踪**：核心 MIT，1 月被 ClickHouse 收购后承诺继续可自托管 ([ClickHouse blog](https://clickhouse.com/blog/clickhouse-acquires-langfuse-open-source-llm-observability))，部署在国内就不必把孩子的对话送到境外。OpenAI 托管的 Evals 已于 11 月 30 日停止服务，openai/evals 仓库自 2024 年 5 月没有发版；Arize Phoenix 是 ELv2 源码可见许可，不是 OSI 开源 ([EvalShift](https://www.evalshift.dev/blog/open-source-llm-evaluation-frameworks))。LLM 裁判也要用国内模型，否则测试数据会流向境外供应商。节奏上，文字用例每次提交跑，音频回放每晚或发版前跑 ([DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools))。

## Agent 层：可审计的记忆、代码驱动的填充语、看孩子说了什么的护栏

**记忆**没有公认赢家。Mem0 是通用事实存储，但"同意、保留和回滚留给你自己"；Zep/Graphiti 存带时间边界的事实；Letta 让 Agent 自己管记忆，代价是更多 token 和更难预测；LangMem 适合 LangGraph ([Atlan](https://atlan.com/know/best-ai-agent-memory-frameworks-2026/))。基准分数争议很大：Mem0 自报 LoCoMo 92.5%、LongMemEval 94.4% ([Mem0](https://mem0.ai/research-3))；独立研究却发现，直接用长上下文的 GPT-5-mini 在事实召回上反而超过基于 Mem0 的系统 ([arXiv 2603.04814](https://arxiv.org/html/2603.04814))。消费级助手在删除语义上有分歧：报道称 Claude 删除对话会一并删除由它生成的记忆，ChatGPT 则不会 ([tech-insider](https://tech-insider.org/chatgpt-vs-claude-vs-gemini-memory-2026/))。拟人化办法第 16 条要求用户能复制和删除聊天记录 ([办法全文](https://www.elawcn.com/rule/2026/0630/1859.html))。小熊现在的做法正是儿童产品最稳的形态：类型化、家长可见可删、只存学情卡片和知识点、不存录音和原文。下一步要做两件事。一是给长期记忆补评测：先灌入 N 次历史会话，再问"上次哪道题错了""孩子叫什么"，看召回、新事实是否覆盖旧事实、不该说的是否不说、没有记忆时是否承认。二是把"删除一次对话连带删除由它产生的记忆"写进设计。知识点状态用"每个知识点一条带日期的记录"就能拿到 Graphiti 时间边界的大部分价值，不必上图数据库。

**工具和协议**方面，MCP 现行规范是 2026-07-28 版：协议核心改为无状态，取消 `initialize` 握手和会话 ID，任务挪进扩展。官方称一级 SDK 月下载量接近 5 亿，治理归 Linux Foundation ([MCP blog](https://blog.modelcontextprotocol.io/posts/2026-07-28/))。国内低代码平台以扣子和 Dify 为主，代码级框架有阿里 AgentScope（原生支持 A2A）([阿里云开发者社区](https://developer.aliyun.com/article/1735905))。对单一产品的小熊来说，**服务端内部直接做函数调用就够了**，MCP 只有在要开放给第三方客户端时才划算。把核心对话放到扣子或 Dify 上，等于给儿童数据多加一个要向家长披露、要纳入审计的处理方，不建议。语音场景的工具延迟用前面说的代码驱动填充语处理。Deepgram 把填充语做成可调用函数并建议给慢查询设超时 ([Deepgram](https://deepgram.com/learn/voice-agent-function-calling-real-time-data-lookup))，思路相同。

**护栏**要分层，并且要看孩子说了什么。国内文档最完整的是阿里云 AI 安全护栏，覆盖文本、图片、音频、视频，检测内容风险、提示词攻击、敏感数据、幻觉和 AIGC。它列有"教育监管"相关场景，但没有儿童专项产品 ([阿里云 AI 安全护栏](https://help.aliyun.com/zh/document_detail/2573826.html))。网易易盾有一个 K12 案例自称把识别准确率从 88% 提到 98.5%，来源是营销稿，要自己 POC ([搜狐](https://www.sohu.com/a/1067806922_121978013))。火山没有找到大模型护栏的文档。小熊现有三层：提示词、`safety.mjs` 逐段检查、模型 `alert` 加关键词触发家长提醒。方向是对的，可以补两件事。一是把孩子的原话（ASR 文本）也送一道国内审核 API 或专门的分类器，专门识别自伤、被欺负、家暴、陌生人接触、危险模仿；关键词只能兜底。二是把照片 OCR 出来的文字和白板文字一律当数据，不当指令。逐句的输出审核会增加延迟，要算进第一段的预算。

## 合规：拟人化办法按"适用"准备，走登记而非备案，声纹单独同意

**备案还是登记。**通过 API 调用已备案模型的应用或功能，由省级或地方网信办登记，不走全国备案。截至 2026-10-31，全国已备案 1245 款、已登记 955 款生成式 AI 服务 ([网信办公告](https://www.cac.gov.cn/2026-11/20/c_1796918603542950.htm))。二手资料称，在应用里公示所用模型的来源已成硬要求 ([极欧互联](https://www.jiougeo.com/news/239))。小熊调用 DeepSeek 和火山的已备案模型，现实路径是在运营主体所在省办理登记，并在 App 里展示模型来源和备案号。只有自己训练或微调并对外提供模型时，才需要全国备案。

**《人工智能拟人化互动服务管理暂行办法》是最重要的新规。**这是网信办等五部门第 21 号令，4 月 10 日公布，7 月 15 日施行。第 2 条把学习类服务排除在外，但前提是"不涉及持续性的情感互动" ([办法全文](https://www.elawcn.com/rule/2026/0630/1859.html))。一个有名字、有人设、有长期记忆、会温和接话的小熊老师，离"持续性情感互动"很近，加上产品愿景本来就是"自然语音加摄像头的学习 Agent"，**稳妥的做法是按适用来准备**。具体义务如下 ([办法全文](https://www.elawcn.com/rule/2026/0630/1859.html))：

| 条款 | 要求 | 小熊现状 |
| --- | --- | --- |
| 第 12 条 | 注册时收集年龄和监护人或紧急联系人 | 家长手机号加密码注册、邀请码加入家庭（已合并，待部署）；要确认是否记录了年龄和紧急联系人，并留存记录 |
| 第 14 条 | 不满 14 岁需监护人同意；未成年人模式（现实提醒、时长限制）；监护人可收风险提醒、看使用摘要；不得扮演虚拟亲属或伴侣 | 家长端已有提醒横幅和学情卡片；**缺使用摘要、时长限制（文档写"放到后续"）、正式的同意记录** |
| 第 13 条 | 识别到明确自伤意图时要干预，并及时联系监护人 | 已有提醒；**iPhone 家长端没有系统推送，要打开 App 才看得到，"及时"存疑** |
| 第 16、17 条 | 不得未经同意共享或用于训练；可复制和删除聊天记录；处理不满 14 岁的个人信息需监护人同意并做合规审计 | 学情卡片可查可删，不存原文；要补"儿童个人信息保护规则" |
| 第 18 条 | 连续使用超过 2 小时要提醒；出现过度依赖迹象时提醒；明确告知是 AI；履行 AIGC 标识义务 | 被问到时会说自己是 AI；**要主动说明，并加时长提醒（七八岁孩子应远短于 2 小时）** |
| 第 22、26 条 | 上线时、新增相关功能时、达到 100 万注册或 10 万月活时做安全评估，报省级网信办；算法备案 | 未开始 |

其他三项规则也相关。《未成年人网络保护条例》第 37 条要求处理未成年人个人信息的主体**每年做一次合规审计**并报送，律师解读认为没有数量门槛 ([安全内参](https://www.secrss.com/articles/89564))。《人工智能生成合成内容标识办法》自 2025-09-01 起施行，显式标识可以是声音，导出的音频还要带隐式元数据 ([网信办](https://www.cac.gov.cn/2025-03/14/c_1743654685899683.htm))，小熊开场的一句"我是 AI 小熊"同时满足标识和第 18 条。教育部 2025 年版指南不建议小学生独立使用开放式内容生成功能 ([澎湃](https://m.thepaper.cn/newsDetail_forward_30802716))。它针对的是学校，不直接约束消费级 App，但"家长监督、紧贴教材、不给答案"的定位和它的精神一致，将来进学校渠道时会用到。9 月 18 日征求意见的国务院《关于保障未成年人健康安全使用网络的规定》要求对 16 岁以下用户通过未成年人模式提供"可能影响未成年人认知的人工智能服务"，并要求平板出厂内置未成年人模式。它**尚未生效**，是否定稿没有查到 ([21经济网](https://www.21jingji.com/article/20260918/herald/35a1e302a165fd47d2c9e4b132933a1b.html))。

**声纹要单独处理。**办法第 17 条已经要求处理不满 14 岁用户的个人信息须经监护人同意。按个人信息保护法，不满 14 岁儿童的个人信息本身就是敏感个人信息（[voice-teacher.md](../voice-teacher.md) 已记下，待法务确认），声纹又是生物识别信息，要比一般数据处理得更严。实践上，"只听孩子的声音"应当默认关闭，家长单独勾选同意后才开启，说明用途，可以一键删除声纹；声纹向量不进入学情记忆，和其他数据分开存。调试开关 `TEACHER_LOG=1` 会把孩子的原话写进日志，在生产环境必须保持关闭，否则和"不存原文"的对外承诺矛盾。

## 接下来八周按这个顺序做

| 周 | 做什么 | 为什么排在这里 | 怎么算做完 |
| --- | --- | --- | --- |
| 1–2 | **童声录音集**：征得家长书面同意，录 2–3 名二三年级孩子各 50–100 句真实提问，包括带思考停顿的算式、短答、口误、电视或厨房背景声，再录家人说话；人工转写 | 一份录音同时服务 ASR、判停、声纹三项测试，也是全世界都没有的资产 | 录音和转写入库（不进公开仓库），有固定的归一化脚本 |
| 1–2 | **合规缺口清单**：儿童个人信息保护规则和监护人同意记录；声纹默认关、单独同意；开场主动说明 AI 身份；时长提醒；准备省网信办登记材料，App 内展示模型来源 | 拟人化办法已生效，这些是上线前提，和技术工作并行 | 法务确认，家长端可见 |
| 2–4 | **音频回放评测**：Node 脚本把录音实时推进 WebSocket，记录各段延迟、识别结果、合规结果，并入 `npm run eval:teacher`；每晚跑 | 没有它，后面每一项改动都无法量化 | 报告里有 P50/P95 的 TTFA、过早切断率、答案保真率 |
| 2–4 | **Smart Turn v3.2 判停**：服务端 onnxruntime-node，静音阈值降到 0.2–0.3 秒，按讲题和是非题分别调阈值 | 最大的单项延迟收益（约 0.4–0.5 秒） | 过早切断率不高于现状，TTFA 下降 |
| 3–5 | **大脑评测升级**：规则集分回归和能力两类，关键用例跑 3 次报 pass^k；加按 MRBench 维度打分的国内模型裁判，用 50–100 段人工标注算 kappa；12 类禁止内容做成单轮加四轮升级矩阵；中文孩子人设多轮模拟 | 换模型、改提示词时有门禁 | 回归集 100%，裁判 kappa 可接受 |
| 4–6 | **TTS 3.0 和首段优化**：3.0 对比 2.0（多音字、算式、古诗的回识别 CER，孩子盲听偏好，首包延迟）；预合成填充语；第一段短而无白板 | 同一供应商内的低风险升级，同时压缩第二大延迟项 | 回识别 CER 不升，孩子偏好不降 |
| 5–8 | **线上回流**：自托管 Langfuse（带同意标记），每周抽查被标记的会话（家长投诉、孩子提前离开、裁判标出答案泄露、延迟超过 2 秒），每类失败转成 1–3 条脱敏用例 | 让评测集跟着真实问题长 | 每周新增用例有记录 |
| 6–8 | **供应商对比**：ASR（火山、qwen-audio-3.1 流式、Qwen3-ASR、FireRedASR2）在童声集上比；LLM（deepseek-flash、Doubao-Seed-2.0-lite 低延迟档、Qwen3.8-Flash）在高峰时段比第一段时间和评测分；声纹画误拒和误收曲线定阈值 | 有了录音集和回放评测后才比得出结论 | 结论写进 voice-teacher.md |
| 之后 | 端到端模型（Qwen3.8-Omni 实时版，Seeduplex 开放后）只做闲聊或口语练习的 A/B；Android 回声数据不好再换 RTC SDK；口语评测用孩子录音试用讯飞、腾讯 SOE 等 | 都依赖前面的测量基础 | — |

## 结论

这轮调研最重要的修正是：小熊老师的瓶颈不在架构和模型，而在测量。行业从 GPT-Live 到 Pipecat 都在往"前端快、后端聪明"的级联加委托形态靠，国内端到端模型在普通话上也不见得更快，所以继续自编排不是保守，而是和主流方向一致。另一方面，从 ASR、判停、声纹到儿童安全，没有任何公开基准覆盖七到九岁的普通话孩子，厂商数字全是自报，测评 SaaS 都在境外。谁先有一份带同意、带转写、带停顿和噪声的童声集，再配一个能把它推进 WebSocket 的回放评测，谁就能在每次换模型时拿到别人拿不到的答案。这份录音集既是测试资产，也是产品护城河。

第二个变化是合规和产品已经重合。拟人化办法把风险提醒、使用摘要、时长提醒、监护人同意和可删除的记忆写成了义务，家长端因此不再只是"附加功能"，而是合规基础设施。没有付费 Apple 开发者账号带来的 iPhone 推送缺口，也从体验问题升级为"及时联系监护人"能否做到的问题。仍有三点不确定：办法是否适用于学习类人设要等法务和地方网信办的口径，国务院未成年人规定是否定稿未知，各家模型的价格和延迟要在控制台和自家评测里复核。这三点都不改变上面的顺序，只影响合规那一行的工作量。
