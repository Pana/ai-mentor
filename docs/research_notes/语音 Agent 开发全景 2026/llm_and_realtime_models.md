# LLMs and End-to-End Realtime Voice Models for Voice Agents (as of 2026-12-10, mainland China focus)

Method note: 18 search/fetch calls. Primary pages fetched: DeepSeek pricing page, OpenAI API changelog, Alibaba Bailian Qwen-Omni realtime doc, Volcengine 豆包语音 billing overview, Artificial Analysis speech-to-speech leaderboard. Everything else comes from search summaries of news/aggregator sites and is marked as such. Many model names here (GPT-6, Gemini 4 Live, Qwen3.8, DeepSeek V4.1) are after my training cutoff (June 2026). I could not check them against my own knowledge, so I rely on the cited pages.

## (a) End-to-end / speech-to-speech models: global

### Takeaway
OpenAI now has two voice lines: gpt-realtime-2.1 (Jul 2026, speech-to-speech with reasoning) and a newer "GPT-Live" voice-session product (gpt-live-1.1, Nov 19 2026). Google's newest is Gemini 4 Live (reported Dec 2, 2026), and on Artificial Analysis it has the lowest time-to-first-audio among the top-scoring models (0.39 s). Neither can be used in production in mainland China.

### Cited Findings
- OpenAI 2026 realtime timeline: gpt-realtime-1.5 (Feb 23); gpt-realtime-2 "for speech-to-speech agents with configurable reasoning" plus gpt-realtime-translate and gpt-realtime-whisper (May 7); the Realtime API Beta was removed May 12; gpt-realtime-2.1 and gpt-realtime-2.1-mini (Jul 6), with better alphanumeric recognition, silence/noise handling and interruption behavior — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- gpt-live-1 went GA Sep 10, 2026 at $0.05 per voice-session minute (billed per second), with the backend model and tool usage charged separately. Prompt-to-voice custom voices were added Oct 16, outbound SIP Nov 2, and gpt-live-1.1 shipped Nov 19 (better pronunciation, accent consistency and multilingual transcription; standby mode) — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- New STT models: gpt-transcribe and gpt-live-transcribe (Jul 28). whisper-1 and the gpt-4o-*-transcribe models shut down Feb 26, 2027 — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- One secondary source says gpt-realtime-2.1 cut p95 voice latency by at least 25%, through caching — [DataNorth](https://datanorth.ai/news/openai-releases-gpt-realtime-2-1-voice-models)
- OpenAI text frontier for context: GPT-5.5 (Apr 24), GPT-5.6 Sol/Terra/Luna (Jul 9), GPT-6 Astra (Sep 3), GPT-6.2 Astra/Sol (Nov 17, 2026) — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- Google: the Live API capabilities guide reportedly calls Gemini 4 Live the latest native-audio model, and a third-party tracker dates it to Dec 2, 2026. Google Cloud docs still list gemini-3.8-live as the GA recommendation (tracker date Sep 15, 2026). gemini-live-2.5-flash-native-audio retires Dec 13, 2026 — [Google Live API guide](https://ai.google.dev/gemini-api/docs/live-api/capabilities); [Google Cloud Live API overview](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api); [AI/TLDR Gemini 4 Live](https://ai-tldr.dev/models/gemini-4-live/) (summarized via search; sources disagree)
- Artificial Analysis speech-to-speech leaderboard (Big Bench Audio score / time to first audio, ~Nov 2026). Global entries: Gemini 4 Live (High) 98.3% / 0.39 s; Eleven Realtime v1 Max 98.8% / 0.57 s; Phonic 1.1 (High) 99.5% / 0.80 s; Grok Voice 3.0 98.5% / 0.81 s; Gemini 3.8 Live 91.7% / 1.18 s; GPT-Realtime-2 (High) 96.6% / 1.14 s; GPT-Realtime-2.1 High 95.8% / 1.21 s; GPT-Realtime-2.1 Minimal 86.8% / 0.97 s; GPT-Live-1 (Sol, low) 89.0% / 1.24 s; Amazon Nova 2.0 Sonic 88.1% / 1.14 s; Moshi (Kyutai) 4.4%; NVIDIA PersonaPlex 19.1% — [Artificial Analysis S2S](https://artificialanalysis.ai/speech-to-speech)
- Full-duplex research with tool calling is active in late 2026: NVIDIA's open full-duplex S2S model with tool calling (arXiv 2609.21967), a frontend-backend architecture for tool calls in full-duplex models (2609.19334), and "Duopra: full-duplex agency" (2611.25773) — [arXiv 2609.21967](https://arxiv.org/pdf/2609.21967); [arXiv 2609.19334](https://arxiv.org/pdf/2609.19334); [arXiv 2611.25773](https://arxiv.org/pdf/2611.25773)

### Inferences
- The industry pattern is a front-end voice model plus a separately billed backend reasoning model and tools (GPT-Live charges the session and the backend model separately; research papers propose the same split). This is close to the user's cascade-plus-brain design.
- The leaderboard shows "smart" and "fast" still trade off. Reasoning modes add about 0.2–3 s to time to first audio (e.g. Gemini 3.1 Flash Live High 2.99 s vs Minimal 0.96 s).

### Gaps
- I found no Dec 2026 updates for Ultravox, Sesame or Hume EVI (not searched, for lack of budget). Moshi appears only as a 4.4% leaderboard entry.
- I found no official pricing for Gemini 4 Live or gpt-realtime-2.1.

## (b) End-to-end / realtime voice models in China

### Takeaway
Two production-grade families are available domestically. **Alibaba Bailian Qwen-Omni-Realtime** has public API access, documented function calling and MCP, voice cloning and semantic VAD, and is the most developer-ready. **Volcengine 豆包**: the 端到端实时语音大模型 is token-billed and generally available; 实时语音模型3.0 / Seeduplex (Jun 18, 2026), with in-dialogue tool calling, is invite-only beta; SeedRealtime 1.0 audio+video (Nov 19, 2026) is fully open and billed per minute. On Big Bench Audio, the top Chinese realtime models now score in the global top tier (98–99.8%), but their time to first audio (1.1–2.6 s) is slower than the best Western ones.

### Cited Findings
**Alibaba Qwen-Omni realtime (Bailian)**
- The Bailian doc says real-time audio/video dialogue should use **Qwen3.8-Omni-Flash-Realtime** (`qwen3.8-omni-flash-realtime`) first. Qwen3.5-Omni-Plus-Realtime is listed as an older model. Inputs are text, images, streaming audio and video; outputs are text and audio. It supports custom Function Calling, remote MCP tools, web search, `semantic_vad` (filters backchannels and background noise), voice cloning, and WebSocket, WebRTC and AOQ transports. ASR covers 113 languages/dialects and TTS 36. Regions are Beijing and Singapore. Images must be JPG ≤256 KB base64, about 1 fps, and audio must be sent before images. Audio is 16 kHz PCM in and 24 kHz PCM out — [Bailian Qwen-Omni 实时模型](https://help.aliyun.com/zh/model-studio/realtime)
- `qwen3.8-omni-flash-realtime` Beijing price per 1M tokens: input text/image/video 1.5 CNY, input audio 6 CNY, output text 4.5 CNY, output audio 12 CNY, plus a 1M-token free quota for 90 days. The Qwen-Omni-Realtime series does not support `tool_choice` or `parallel_tool_calls`. Tool results are sent back via `conversation.item.create` with type `function_call_output` — [Bailian omni overview](https://help.aliyun.com/zh/model-studio/omni/); [Bailian function calling](https://help.aliyun.com/zh/model-studio/qwen-function-calling) (from search summary)
- The older `qwen3-omni-flash-realtime` does **not** support Function Calling. Its prices were 2.2 CNY text in, 18.9 audio in, 8.3 text out and 75.1 text+audio out per 1M tokens — [qwen3-omni-flash-realtime model page](https://help.aliyun.com/zh/model-studio/qwen3-omni-flash-realtime) (from search summary)
- Artificial Analysis lists Qwen Audio 3.0 Realtime Plus at 99.2% / 1.54 s, Qwen Audio 3.0 Realtime Flash 96.1% / 1.55 s, Qwen3.5 Omni Plus Realtime 98.7% / 2.64 s, Qwen3.5 Omni Flash Realtime 59.0% / 0.79 s, and Qwen3 Omni Realtime 56.8% / 0.88 s — [Artificial Analysis S2S](https://artificialanalysis.ai/speech-to-speech). (The "Qwen Audio 3.0 Realtime" naming does not match the Bailian doc's "Qwen3.8-Omni" naming. It may be a separate line or the international product name; not resolved.)

**Volcengine / ByteDance 豆包**
- 豆包实时语音模型3.0 (Seeduplex) API launched June 18, 2026 as **invite-only beta (邀测)**. It is described as able to listen, speak and act at the same time, with dynamic end-of-turn detection, in-dialogue tool calling, precise instruction following and resistance to interference. Target uses: smart cockpits, AI hardware, call centers. The report gives no latency, pricing or persona details — [北京商报 via 腾讯新闻](https://news.qq.com/rain/a/20260618A0A1YK00)
- Volcengine billing overview: **豆包端到端实时语音大模型** is billed per speech/text token, postpaid only, with 1M free tokens valid six months. **豆包实时音视频通话模型1.0 (Doubao-Seed-Realtime-1.0)** is billed per call minute, prepaid or postpaid, with 60 free minutes valid six months. Voice-clone voice slots are billed per voice and apply to the end-to-end model. The page does not mention Seeduplex/3.0 or function calling — [火山引擎 豆包语音 计费概述](https://docs.volcengine.com/docs/6561/1359369)
- Reported token prices for 豆包实时语音大模型: input text 10 CNY/1M, input audio 80 CNY/1M, output text 80 CNY/1M (output audio not captured) — [火山引擎 模型价格](https://www.volcengine.com/docs/DoubaoVoice/Billinginstructions-21) (from search summary, unverified)
- The SeedRealtime 1.0 API was fully opened Nov 19, 2026. Reported pricing: voice 0.2 CNY/min and video 0.4 CNY/min postpaid; a 100-minute pack costs 19.6 CNY. Camera or screen frames go in at up to 2 fps — [chinaz](https://www.chinaz.com/ainews/32411.shtml); [51allai](https://51allai.com/posts/2026/11/doubao-seedrealtime-api/) (secondary)
- Doubao does not appear on the Artificial Analysis S2S leaderboard — [Artificial Analysis S2S](https://artificialanalysis.ai/speech-to-speech)

**Others**
- StepFun: StepAudio 3 Realtime scores 99.7% Big Bench Audio but has a 8.83 s time to first audio. Step-Audio R1.1 (Realtime) scores 97.6% / 1.53 s, listed at $0.064 in / $1.69 out per hour of audio — [Artificial Analysis S2S](https://artificialanalysis.ai/speech-to-speech). Step-Audio 2 mini (open-sourced 2025-09-01, Apache-2.0) is described as one of the first models with speech-native tool calling, and StepFun claims it beats Qwen-Omni and Kimi-Audio on URO-Bench (vendor claim, dated 2025-09) — [Step-Audio2 GitHub](https://github.com/stepfun-ai/Step-Audio2); [智东西](https://zhidx.com/p/500930.html)
- Ant Group's Ming-3.0-audio-flash tops the leaderboard at 99.8% / 1.12 s — [Artificial Analysis S2S](https://artificialanalysis.ai/speech-to-speech)
- Kimi-Audio: MMAU 69.6 vs Step-Audio 2 mini 73.2. On AISHELL, Kimi-Audio's CER is 0.64 vs 0.78 for Step-Audio 2 mini (2025 data) — [Step-Audio2 GitHub](https://github.com/stepfun-ai/Step-Audio2)
- MiniCPM-o 4.5 ("towards real-time full-duplex omni-modal interaction") and Qwen-Audio-3.1-Realtime (arXiv 2609.25176) appear in 2026 reference lists; I found no scores for either — [arXiv 2609.21967 references](https://arxiv.org/pdf/2609.21967)

### Inferences
- For a voice agent that must drive a whiteboard through tool calls, `qwen3.8-omni-flash-realtime` is the only domestic end-to-end model I could confirm with **public, documented function calling and MCP** and published token prices. Its audio prices (6 CNY in / 12 CNY out per 1M) are much lower than the older qwen3-omni-flash-realtime and the reported 豆包 token prices.
- Seeduplex (豆包 3.0) has tool calling but is invite-only. SeedRealtime 1.0's per-minute price (0.2 CNY/min voice) is easy to budget, but I could not confirm whether it supports tool calling.
- No domestic end-to-end model documents `tool_choice` or forced structured output alongside audio. Qwen explicitly lacks `tool_choice`, so reliable "always emit a whiteboard action" behavior is weaker than in a cascade with a text LLM. A hybrid (end-to-end voice front plus a text-LLM back end for board actions) mirrors the GPT-Live split.
- Leaderboard time to first audio for the leading Chinese models is 1.1–1.6 s, roughly the same as a well-tuned cascade, so switching to end-to-end may not cut latency much for Mandarin.

### Gaps
- No official Seeduplex docs, pricing or function-calling schema; no confirmation of custom persona or system-prompt control on 豆包 end-to-end models.
- No 2026 status for GLM-Realtime / GLM-4-Voice, Baichuan-Omni, iFlytek's end-to-end models, or a new Kimi-Audio (searched; nothing returned).
- No measured Mandarin-specific or child-speech latency/accuracy for any model.
- The Artificial Analysis per-hour price columns look inconsistent (e.g. $0.0331/hr for Qwen Audio 3.0 Plus input), so use them only as a relative signal.

## (c) Text LLMs for the brain in China

### Takeaway
DeepSeek's current line is **deepseek-flash (DeepSeek-V4.1-Flash-1017)** and **deepseek-v4-pro (V4-Pro-0813)**. Both support non-thinking mode, tool calls and JSON output, and use peak/off-peak pricing. Flash is very cheap ($0.15/$0.60 per 1M tokens off-peak) and now has vision. Alibaba's Qwen3.8-Flash (Aug 26, 2026; 0.8/2.7 CNY per 1M) and Doubao-Seed-2.0-lite (0.6/3.6 CNY, with a paid "low latency" tier) are the main domestic competitors. I found no reliable comparison of time to first token between them.

### Cited Findings
- DeepSeek official pricing page: models `deepseek-flash` (DeepSeek-V4.1-Flash-1017) and `deepseek-v4-pro` (DeepSeek-V4-Pro-0813), both with 1M context, non-thinking and thinking modes (**thinking is the default**), JSON output, tool calls, Responses API and Anthropic API compatibility. Flash supports vision; Pro does not. The legacy `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` names now route to V4.1-Flash-1017 — [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)
- DeepSeek prices per 1M tokens (USD), off-peak / peak:
  - Flash: input cache miss $0.15 / $0.30, output $0.60 / $1.20, cache hit $0.003 / $0.006
  - Pro: input cache miss $0.66 / $1.32, output $1.98 / $3.96
  - Peak hours are 01:00–04:00 and 06:00–10:00 UTC on weekdays, i.e. **09:00–12:00 and 14:00–18:00 Beijing time** (my conversion), excluding Chinese holidays.
  - Concurrency limits: Flash 2500, Pro 500.
  - Source: [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)
- DeepSeek also sells TTS at $0.45 per 10K characters ($0.225 limited-time) and STT at $0.116 per audio hour ($0.058 limited-time) — [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)
- DeepSeek V4/V4-Pro launched Apr 24, 2026; peak/off-peak billing started Aug 16, 2026 — [TechTimes](https://www.techtimes.com/articles/324764/20260817/deepseek-v4-api-prices-quadruple-peak-what-developers-pay-starting-now.htm); [Mercatus](https://www.mercatus-ai.com/blog/deepseek-v4-api-pricing) (secondary)
- Qwen3.8-Flash was released and open-sourced Aug 26, 2026. It is multimodal (charts, long video), has a native 1M context, and costs 0.8 CNY in / 2.7 CNY out per 1M on Bailian after a price cut on Aug 27 (launch price 1/3) — [Bailian qwen3.8-flash page](https://help.aliyun.com/zh/model-studio/qwen3-8-flash); [OpenAI Hub news](https://www.openai-hub.net/news/1558/) (from search summary)
- Doubao-Seed-2.0-pro: standard 3.2 CNY in / 16 CNY out per 1M (cache hit 0.64); low-latency tier 9.6 / 48. Doubao-Seed-2.0-lite: standard 0.6 / 3.6; low-latency tier 1.2 / 7.2 — [火山方舟 doubao-seed-2-0-lite](https://ark.volcengine.com/region:cn-beijing/model/detail?name=doubao-seed-2-0-lite); [火山方舟 模型价格](https://www.volcengine.com/docs/82379/1544106) (from search summary; date of the figures unclear)
- Kimi / GLM / MiniMax prices are conflicting and come only from aggregators. Kimi K2 is reported at about $0.57–0.60 in / $2.3–2.5 out; GLM-5 at $0.60 / $1.92 and GLM-5.3 at $1.40 / $4.40 on Z.ai; MiniMax M2 at about $0.30 / $1.20 — [pricepertoken](https://pricepertoken.com/compare/moonshotai-kimi-k2-thinking-vs-z-ai-glm-5); [rival.tips](https://www.rival.tips/compare/kimi-k2/minimax-m2-her); [anotherboilerplate](https://anotherboilerplate.com/tools/llm-pricing/kimi-k2.5/minimax-m2) (low reliability)

### Inferences
- The user's current choice (DeepSeek with thinking disabled) is still sound, and it is now cheaper. Thinking is **on by default** for both current DeepSeek models, so the API call must keep disabling it explicitly. Calls during Beijing school-day afternoons (14:00–18:00) land in peak pricing at 2x, which matters for after-school tutoring traffic.
- deepseek-flash now accepts images, so homework-photo reading might be done with the same vendor. Its quality on children's handwriting is unverified.
- Doubao's paid "low latency" tier (2–3x price) is the only explicit time-to-first-token product I found. Qwen3.8-Flash is the closest like-for-like alternative to deepseek-flash on price.

### Gaps
- I found no independent time-to-first-token measurements for deepseek-flash, Qwen3.8-Flash or Doubao-Seed-2.0 from mainland-China endpoints.
- I could not confirm the latest Kimi (K2.x/K3?), GLM (5.x) or MiniMax (M2.x/M3?) versions or official CNY prices as of Dec 2026.
- I found no "Doubao Seed 2.x flash" model; whether a newer Doubao Seed (2.x) was released after the 2.0 listings is unknown.
- I found no function-calling quality benchmarks (e.g. BFCL / tau-bench) comparing these models in late 2026.

## (d) Vision models usable in China for homework photos

### Takeaway
Two cheap, domestically available multimodal options came up: deepseek-flash (vision supported) and Qwen3.8-Flash (multimodal, 0.8/2.7 CNY per 1M). Qwen-Omni-Realtime also takes camera frames at about 1 fps inside a voice session. I did not research dedicated VL models (Qwen-VL, Doubao Seed vision, GLM-V) for this note.

### Cited Findings
- deepseek-flash has vision support — [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)
- Qwen3.8-Flash is a multimodal model that can analyze charts and long video — [Bailian qwen3.8-flash](https://help.aliyun.com/zh/model-studio/qwen3-8-flash)
- Qwen-Omni-Realtime accepts JPG frames (≤256 KB base64, 480P–1080P, about 1 fps) inside the realtime session — [Bailian Qwen-Omni 实时模型](https://help.aliyun.com/zh/model-studio/realtime)
- SeedRealtime 1.0 accepts camera or screen frames at up to 2 fps — [chinaz](https://www.chinaz.com/ainews/32411.shtml)

### Inferences
- The low frame-size limits on the realtime models (256 KB, 1–2 fps) suit glancing at a page, not reading dense handwriting. A separate full-resolution still-image call to a VL model is likely still needed for homework.

### Gaps
- Not covered: latest Qwen-VL (whether a Qwen3.8-VL exists is unknown; searches returned only Qwen3.8-Flash), Doubao Seed vision variants, GLM-4.xV/5V, and OCR/handwriting benchmarks for children's writing.

## (e) Published voice benchmarks and how Chinese models rank

### Takeaway
The only up-to-date comparison table I found is Artificial Analysis's Big Bench Audio speech-to-speech leaderboard (~Nov 2026). There, Chinese models hold first (Ant Ming-3.0-audio-flash, 99.8%) and second (StepAudio 3 Realtime, 99.7%), and Qwen Audio 3.0 Realtime Plus is fourth (99.2%). They are slower to first audio than Gemini 4 Live or ElevenLabs. I found no current public leaderboard for VoiceBench, Full-Duplex-Bench or URO-Bench.

### Cited Findings
- Top of the Big Bench Audio table: Ming-3.0-audio-flash (Ant) 99.8% / 1.12 s; StepAudio 3 Realtime 99.7% / 8.83 s; Phonic 1.1 99.5% / 0.80 s; Qwen Audio 3.0 Realtime Plus 99.2% / 1.54 s; Eleven Realtime v1 Max 98.8% / 0.57 s; Qwen3.5 Omni Plus Realtime 98.7% / 2.64 s; Gemini 4 Live (High) 98.3% / 0.39 s; Step-Audio R1.1 Realtime 97.6% / 1.53 s. The fastest entry is Raon SpeechChat at 0.04 s, but it scores only 57.5% — [Artificial Analysis S2S](https://artificialanalysis.ai/speech-to-speech)
- VoiceBench was published in TACL 2026 (vol. 14, pp. 378–398). Full-Duplex-Bench has v1.5 and v3. Newer full-duplex benchmarks include DuplexAct-Bench (2609.39446), EchoChain (2604.16456) and Joi-Bench-Task (2611.12118, task coordination in full-duplex voice agents) — [arXiv 2609.21967 refs](https://arxiv.org/pdf/2609.21967); [DuplexAct-Bench](https://arxiv.org/pdf/2609.39446); [Joi-Bench-Task](https://arxiv.org/pdf/2611.12118)
- In 2025, StepFun claimed Step-Audio 2 mini beats Qwen-Omni and Kimi-Audio on URO-Bench and leads open-source end-to-end models on MMAU (73.2) (vendor claim, 2025-09) — [Step-Audio2 GitHub](https://github.com/stepfun-ai/Step-Audio2)

### Inferences
- Big Bench Audio measures spoken reasoning in English. It says little about Mandarin child speech, persona consistency, or tool-call reliability, which are the risks that matter for a grade-2/3 tutor.
- Doubao has no entry on the leaderboard, so it cannot be compared head to head.

### Gaps
- No current VoiceBench, Full-Duplex-Bench or URO-Bench scores for Chinese models (searched; only citing papers came back).
- No Mandarin or child-speech benchmark results for any realtime model.
