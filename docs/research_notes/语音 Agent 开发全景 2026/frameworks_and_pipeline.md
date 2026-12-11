# Real-time voice agents in December 2026: architectures, frameworks, pipeline practice and development process

Research date: 2026-12-10. Unless marked otherwise, dates are in 2026. Items before June 2026 are tagged **[pre-Jun-2026]**. Many secondary sources (Evalgent, ForaSoft, DataNorth, cdnping, NexBrain and others) gave dates that disagree with each other. Where a primary source exists, these notes use it, and the gaps list what still needs checking.

## 1. Orchestration frameworks and platforms: latest state, license, language, China usability

### Takeaway
The open-source field is still Pipecat (Python, Daily) vs LiveKit Agents (Python + Node) vs TEN (Agora). In H2 2026 all three shipped quickly. Turn-taking moved to audio-native models (Smart Turn v3.x; LiveKit Turn Detector v1/v1.1, both multimodal), and every framework added full-duplex speech-to-speech backends (OpenAI GPT-Live, Doubao Seeduplex, Qwen-Omni realtime) next to the classic cascade. In mainland China, the practical managed options are Volcengine RTC 实时对话式AI, Tencent TRTC AI 实时对话, Alibaba Bailian Qwen-Omni realtime and Agora 声网 Conversational AI Engine. OpenAI's Realtime/GPT-Live is not a mainland option.

### Cited Findings

**Pipecat (Daily; Python)**
- Pipecat v1.0.0 shipped on 14 April 2026 **[pre-Jun-2026]**, and v1.3.0 added a multi-agent framework. This comes from a secondary summary. — [aiwiki/rywalker via search summary](https://aiwiki.ai/wiki/pipecat)
- Recent releases from the GitHub releases page: v1.10.0 (12 Sep), v1.11.0 (18 Sep), v1.12.0 (26 Sep), v1.13.0 (19 Oct), v1.14.0 (24 Oct), v1.15.0 (29 Oct), v1.16.0 (12 Nov), v1.17.0 (22 Nov), v1.18.0 (5 Dec, latest). Roughly one minor release every 1–2 weeks. — [GitHub pipecat-ai/pipecat releases](https://github.com/pipecat-ai/pipecat/releases)
- H2 2026 highlights from those releases:
  - v1.12: Pipecat Classifiers and empty-user-turn recovery (`EmptyUserTurnConfig`).
  - v1.13: file and image input in the LLM context, plus `LLMWithBackend` (alpha).
  - v1.14: `ExternalUserTurnStrategies` for STT services that do their own endpointing.
  - v1.15: "expressive conversation" (alpha), perception signals on transcriptions, and a classifier-based turn stop strategy that combines with the default (Smart Turn) strategies.
  - v1.16: speaker diarization across STT services.
  - v1.17: native `SIPTransport`; Deepgram Flux can hand turn decisions to Pipecat's strategies.
  - v1.18: SIP SRTP, plus a QR code that connects a phone to a local dev bot.
  - Behavior changes: v1.14 changed default models for several services, including DeepSeek. — [GitHub releases](https://github.com/pipecat-ai/pipecat/releases)
- Pipecat Flows (structured, node-based dialogue state machines) is now part of core: "As of pipecat-ai 1.5.0, Pipecat Flows ships inside the core pipecat-ai package under the pipecat.flows namespace." The standalone `pipecat-ai-flows` package is deprecated and frozen. Its last release was 1.4.0 on 5 July 2026. — [pipecat-flows GitHub](https://github.com/pipecat-ai/pipecat-flows); [PyPI pipecat-ai-flows](https://pypi.org/project/pipecat-ai-flows/)
- Pipecat Cloud (Daily's managed hosting) went GA on 8 January 2026 **[pre-Jun-2026]**, after a roughly nine-month beta with more than 1,000 teams. The `pipecatcloud` CLI/SDK is at 1.7.0 (3 Dec 2026). — [daily-co/pipecat-cloud GitHub](https://github.com/daily-co/pipecat-cloud); [PyPI pipecatcloud](https://pypi.org/project/pipecatcloud/)
- Smart Turn (Pipecat's open audio-native turn-end model):
  - v3, 11 September 2025 **[pre-Jun-2026]**: about 8M parameters, 8 MB int8 ONNX, Whisper-Tiny encoder plus a classifier head, takes up to 8 s of audio, meant to run behind Silero VAD. Inference is 12.6 ms on a c7a.2xlarge and 59.8 ms on a c8g.medium. Supports 23 languages, **including Chinese**. Weights, training data and training script are all open. — [Daily blog, Smart Turn v3](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/)
  - v3.2, 7 January 2026 **[pre-Jun-2026]**: short utterances ("yes"/"okay") are misclassified 40% less often, noise robustness is better (café and office noise added to training), and it drops in for v3.1. Comes as 8 MB CPU and 32 MB GPU variants, with datasets on Hugging Face. — [Daily blog, Smart Turn v3.2](https://www.daily.co/blog/smart-turn-v3-2-handling-noisy-environments-and-short-responses/)
  - Pipecat 1.12.0 reportedly ships `smart-turn-v3.2-cpu.onnx` (8.7 MB) and `silero_vad.onnx` inside the wheel, with Smart Turn v3 as the default user-turn stop strategy. One secondary source also says the default VAD `stop_secs` dropped from 0.8 to 0.2 in 0.0.102 (Feb 2026), because Smart Turn now makes the end-of-turn call. — [Evalgent (secondary)](https://www.evalgent.com/blog/pipecat-interruption-strategy-smart-turn)

**LiveKit Agents (Python + Node.js/TS)**
- Python `livekit-agents` releases: 1.8.10 (29 Oct), 1.8.11 (5 Nov), 1.8.12 (13 Nov), 1.8.13 (18 Nov), 1.9.0 (25 Nov), 1.9.1 (2 Dec, latest). Highlights by version:
  - 1.8.11: Responses API through LiveKit Inference with optional WebSocket transport.
  - 1.8.12: delegation recovery for OpenAI GPT-Live; turn detector takes turn length as input.
  - 1.8.13: explicit provider pinning deprecated, to be removed on 1 March 2027.
  - 1.9.0: multi-turn answering-machine detection, decision-model fallback, ElevenLabs Scribe v3 Live with turn prediction.
  - 1.9.1: first-token timeout for LLM fallbacks; Hume DecisionModel for audio-based decisions; turn detection now keeps 0.5 s of pre-speech audio.
  - [GitHub livekit/agents releases](https://github.com/livekit/agents/releases)
- Turn Detector v1 (multimodal: hears audio and combines semantic and acoustic cues) launched in June 2026, with a CPU `v1-mini`. — [LiveKit on X](https://x.com/livekit/status/2067319738926006387); [LiveKit community post](https://community.livekit.io/t/solving-end-of-turn-detection-livekit-turn-detector-v1-0/1453)
- Turn Detector v1.1, published 20 November 2026:
  - Hears the user's audio and also reads the agent's last message as text. Ends turns 15–34% sooner than v1 at the same false-interruption rate. Covers 14 languages.
  - English end-of-turn latency: 810 ms vs 996 ms for v1 at a 5% false-interruption budget, and 414 ms vs 632 ms at 10%. Multilingual mean: 521 ms at 5%, 329 ms at 10%.
  - Free for agents hosted on LiveKit Cloud. Self-hosted agents use it through LiveKit Inference (paid beyond a dev allowance). `v1.1-mini` (audio-only, CPU) ships with open weights under the **LiveKit Model License** (not OSI).
  - Requires Agents ≥1.8.12 (Python) or ≥1.10.0 (Node.js).
  - [LiveKit blog, Turn Detector v1.1](https://livekit.com/blog/turn-detector-v1-1)
- Turn detector docs: **Chinese is supported** by both the multimodal and the text detector. `v1` runs on LiveKit Inference and falls back to local `v1-mini` (`local_fallback=True`); `v1-mini` takes about 310–340 MB RAM per copy. The multimodal detector needs no transcript, so it also works with realtime S2S models. Its endpointing defaults are 0.3 s min and 2.5 s max. The older text-based `MultilingualModel` turn detector is **deprecated and "slated for removal in version 2.0"** of Agents. — [LiveKit docs, turn detector](https://docs.livekit.io/agents/build/turns/turn-detector/)
- PyPI shows `livekit-plugins-turn-detector` 1.8.5 released 6 October 2026. — [PyPI](https://pypi.org/project/livekit-plugins-turn-detector/1.8.5/)

**TEN Framework (Agora; C++ core, extensions in Go/Python/TS/C++)**
- The GitHub org page shows ten-framework 0.11.77 as "Latest" on 24 November 2026. A secondary listing gives 0.11.66 on 26 May 2026, so the dates conflict. `ten-turn-detection` was last updated 4 November 2026. — [GitHub TEN-framework](https://github.com/TEN-framework); [everydev listing](https://www.everydev.ai/tools/ten-framework)
- `ten-vad` PyPI: 1.0.6.10 released 27 November 2026, previous release 9 October 2026. — [PyPI ten-vad](https://pypi.org/project/ten-vad/1.0.6.10/)
- TEN VAD and TEN Turn Detection were open-sourced in mid-2025 **[pre-Jun-2026]**. — [TEN Framework on X](https://x.com/TenFramework/status/1950089635725803560)

**OpenAI (Realtime API / GPT-Live)**
- 7 May 2026 **[pre-Jun-2026]**: GPT-Realtime-2 (speech-to-speech with configurable reasoning), GPT-Realtime-Translate and GPT-Realtime-Whisper. 12 May: Realtime API Beta removed. — [OpenAI API changelog](https://developers.openai.com/api/docs/changelog)
- 6 July: GPT-Realtime-2.1 and 2.1-mini, with better alphanumerics, silence/noise handling and interruption behavior. One report says p95 latency fell at least 25% from improved caching. — [OpenAI changelog](https://developers.openai.com/api/docs/changelog); [pondero.ai (secondary)](https://pondero.ai/news/2026-07-07-openai-realtime-2-1-voice-agents/)
- 28 July: GPT-Transcribe and GPT-Live-Transcribe (streaming). 26 August: whisper-1 and the gpt-4o-*transcribe models shut down on 26 February 2027. — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- **10 September: GPT-Live-1 GA.** This is a new "Live API" model for full-duplex voice that keeps talking while a backend model or agent does reasoning and tools ("delegation" through Responses or your own backend). Priced at $0.05/min plus backend usage.
  - 15 October: native "Decisions" (act while the user is speaking).
  - 16 October: prompt-to-voice custom voices.
  - 2 November: outbound SIP.
  - 19 November: GPT-Live-1.1, plus a WebRTC "standby mode" that pauses inference during silence.
  - [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- One secondary source says gpt-realtime, gpt-realtime-mini and the gpt-4o realtime models shut down on 20 January 2027. Not confirmed on the primary changelog. — [DataNorth (secondary)](https://datanorth.ai/news/openai-releases-gpt-realtime-2-1-voice-models)
- LiveKit (1.8.12, GPT-Live delegation) and Agora (v2.13) already integrate GPT-Live. — [LiveKit releases](https://github.com/livekit/agents/releases); [Agora blog](https://www.agora.io/en/blog/)

**Agora Conversational AI Engine (managed; Agora/声网 has a China entity)**
- 2026 releases:
  - v2.4 (Feb): tool calling through MCP.
  - v2.5 (Mar): presets and Murf TTS.
  - v2.6 (Apr): Deepgram TTS.
  - v2.7 (May): xAI Grok MLLM. **[all pre-Jun-2026]**
  - v2.13 (most recent found): custom tool calling and MCP for MLLMs, OpenAI GPT-Live, Smallest AI, smarter filler words.
  - IFA 2026: voiceprint, voice cloning and MCP for devices.
  - [Agora release notes](https://docs.agora.io/en/conversational-ai/overview/release-notes); [Agora v2.7](https://agoraio.zendesk.com/hc/en-us/articles/49442227923732-Agora-Conversational-AI-Engine-v2-7-Release); [Agora Aug 2026 digest](https://agoraio.zendesk.com/hc/en-us/articles/53216805333268-August-2026-Monthly-Digest-Smarter-Voice-AI-Real-Time-Avatars)

**Volcengine 火山引擎 (mainland China)**
- Volcengine RTC 实时对话式AI is RTC-based. RTC handles capture, processing and transport, and it combines Doubao ASR, LLM and TTS. ASR, LLM and TTS are configured through OpenAPI. The LLM can be a 方舟 model or **your own backend through CustomLLM callback**. Double-talk is handled by combining traditional AEC with deep-learning algorithms. Targets AI assistants, customer service, companions, **AI 口语教学** and hardware. — [Volcengine product page](https://www.volcengine.com/product/veRTC/ConversationalAI); [EMQX doc on Volcengine voice](https://docs.emqx.com/zh/emqx/latest/emqx-ai/rtc-services/volcengine-rtc/overview.html); [Volcengine dev article, Android](https://developer.volcengine.com/articles/7462623704683495478)
- 豆包语音 product timeline (official 产品动态 page):
  - 2026-01: 实时语音模型 2.0.
  - 2026-06: **实时语音模型 3.0 (Seeduplex)**, a native full-duplex end-to-end speech model ("精准遵循、抗干扰、动态判停", tool calls during the conversation).
  - 2026-06: 音频生成模型 1.0.
  - 2026-11: **Doubao-Seed-Realtime 1.0**, a full-duplex audio + video model.
  - 2026-11: **豆包语音合成模型 3.0**, with audio tags for emotion and paralinguistics, 100+ languages, cross-language cloning.
  - The page lists no deprecations and no streaming-ASR or WebSocket-protocol changes in 2026.
  - [Volcengine 产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh)
- News coverage: the Seeduplex API opened on 18 June 2026 as 邀测 (invite-only test). SeedRealtime 1.0 API went live on 19 November 2026 and can "speak up proactively at the right moment". — [腾讯新闻 6/18](https://news.qq.com/rain/a/20260618A09C7H00); [腾讯新闻 11/19](https://news.qq.com/rain/a/20261119A0AL8F00)
- Tesla China's in-car assistant uses the Doubao realtime dialogue model with an end-to-end voice architecture (August 2026). — [中华网](https://m.tech.china.com/article/20260820/202608201945287.html)

**Alibaba Cloud 阿里云百炼 (Model Studio)**
- `qwen3.5-omni-plus-realtime` (snapshot dated 2026-03-15 **[pre-Jun-2026]**): WebSocket access, text/audio/image/video input, function calling and web search, 60+ input languages and 30+ output languages. — [百炼 help: qwen3.5-omni-plus-realtime](https://help.aliyun.com/zh/model-studio/qwen3-5-omni-plus-realtime); [Function Calling notice](https://cn.aliyun.com/product/news/28874?from_alibabacloud=)
- Qwen3.8-Omni-Flash-Realtime listed around 21 September 2026: function calling, remote MCP tools, **WebSocket and WebRTC access**, rate limit 60 RPM / 2M TPM. `qwen-audio-3.1-realtime-plus` (around 20 September) is described as a realtime duplex voice model with voice cloning. Both dates come from third-party sources. — [NexBrain (secondary)](https://www.nexbrain.xyz/news/a/qwen3-8-omni-flash-realtime-bailian.html); [cdnping (secondary)](https://cdnping.org/blog/qwen-bailian-new-models-sep-oct-2026); official index: [百炼 模型上架与更新](https://help.aliyun.com/zh/model-studio/newly-released-models)

**Tencent Cloud TRTC AI 实时对话**
- Built-in Tencent ASR (configured through `STTConfig`) and native realtime TTS, with VAD for segmentation and barge-in. TRTC SDK 13.4 (6–8 July 2026) improved noise suppression on all platforms, and 13.3 improved AIEC (AI echo cancellation). For AI dialogue, Tencent recommends the SPEECH capture mode. — [Tencent Cloud TRTC docs](https://www.tencentcloud.com/document/product/647/60486); [TRTC AI conversation doc](https://www.tencentcloud.com/zh/document/product/1228/74699)

### Inferences
- License and language summary. Smart Turn, the LiveKit model license and OpenAI facts are sourced above. The other licenses are from prior knowledge and were not re-verified this session:
  - Pipecat: BSD-2, Python only. Client SDKs exist for JS, iOS and Android.
  - LiveKit Agents: Apache-2.0, Python and Node.js. LiveKit's turn-detector weights use the more restrictive LiveKit Model License.
  - TEN: Apache-2.0 with extra conditions. TEN VAD has its own license terms.
- **China usability:**
  - OpenAI Realtime/GPT-Live, Pipecat Cloud and LiveKit Cloud/Inference are offshore services. OpenAI does not serve mainland China, and cross-border latency plus compliance (PIPL, minors' data) make offshore clouds a poor fit for a children's product.
  - The open-source frameworks themselves (Pipecat, LiveKit Agents with self-hosted LiveKit server, TEN) can be self-hosted in China and pointed at Volcengine, Alibaba or DeepSeek providers. Pipecat ships a DeepSeek LLM service (it appears in v1.14's default-model changes).
  - LiveKit Turn Detector v1/v1.1 full models need LiveKit Inference (offshore). Only `v1-mini`/`v1.1-mini` run locally.
  - Smart Turn v3.x (Chinese supported, open, about 10 ms on CPU) and TEN VAD/Turn Detection (built by a Chinese-rooted vendor, Chinese-friendly) are the most usable open turn models for a Node.js-plus-Mandarin stack. Smart Turn is Python/ONNX, so a Node server would need onnxruntime-node or a sidecar.
- For this project (self-orchestrated Volcengine ASR + DeepSeek + Volcengine TTS over WebSocket), the closest managed alternative is Volcengine RTC 实时对话式AI with CustomLLM (keeps DeepSeek and the teacher logic on your own server, while RTC handles AEC, noise suppression and barge-in). The end-to-end alternative is 豆包实时语音模型 3.0 (Seeduplex). It gives up control of the "no direct answers" guardrails and the text-level content filtering a children's tutor needs.

### Gaps
- No primary 2026 sources found for **Vapi, Retell, Bland, Ultravox, Daily (beyond Pipecat Cloud)**. Searches returned nothing usable, so treat their H2 2026 state as unknown. The only hit was a secondary per-turn p50 comparison: Retell 1.96 s, Vapi 2.34 s (see section 2).
- **OpenAI Agents SDK voice/Realtime agents:** the OpenAI changelog has no Agents SDK voice entries for May–December 2026. Release notes of the Agents SDK repo itself were not checked.
- LiveKit Node.js Agents release list not fetched (only the "1.10.0 needed for v1.1" requirement is known). Agents 2.0 timing is unknown.
- TEN framework release notes, TEN license text and whether TEN Turn Detection gained new versions in H2 2026: not verified.
- Pipecat 1.0–1.9 release notes (April–September) and Smart Turn releases after v3.2 were not read. The Pipecat release page excerpt did not show its license.
- Volcengine RTC conversational-AI page content did not render. Exact 2026 RTC features (semantic 判停 in ASR, 儿童 voice presets, pricing) are unverified. Seeduplex's 3.0 date conflicts: news says the API opened in June 2026, while an earlier reading of the product page suggested April.
- Tencent: no 2026 "semantic endpointing" announcement found. Volcengine streaming-ASR 语义判停 updates were not found on the 产品动态 page.

## 2. Pipeline best practices: VAD, turn detection, barge-in, AEC, transport, chunking, latency, full-duplex

### Takeaway
The 2026 default stack is a lightweight VAD (Silero/TEN VAD) feeding an audio-native end-of-turn model (Smart Turn v3.x or LiveKit TD v1.x), with the silence timeout cut to about 0.2–0.3 s. Barge-in fires on VAD plus a minimum duration or word count. WebRTC (or a vendor RTC SDK) handles AEC and noise suppression. LLM text streams into TTS sentence by sentence. Credible P50 voice-to-voice targets are about 800 ms (p95 under about 1.4–1.5 s). Good production cascades report about 500–700 ms P50. Full-duplex S2S models (GPT-Live, Seeduplex, Qwen-Omni realtime) went GA in H2 2026 and typically delegate reasoning and tools to a backend LLM.

### Cited Findings
- **Turn detection:**
  - Smart Turn v3 sits behind a VAD such as Silero and looks at up to 8 s of audio. — [Daily Smart Turn v3](https://www.daily.co/blog/announcing-smart-turn-v3-with-cpu-inference-in-just-12ms/)
  - Pipecat's stop-strategy stack, by release: Smart Turn by default; classifier strategy (v1.15); empty-turn recovery (v1.12); external endpointing for STTs such as Deepgram Flux (v1.14/v1.17). — [Pipecat releases](https://github.com/pipecat-ai/pipecat/releases)
  - LiveKit's multimodal detector defaults to 0.3 s min and 2.5 s max endpointing delay. Its text detector has a "dynamic" mode that adapts the delay to the session's pause statistics. When an STT has its own end-of-turn signal (e.g., Deepgram Flux), it is used only when `turn_detection="stt"`. — [LiveKit turn detector docs](https://docs.livekit.io/agents/build/turns/turn-detector/)
  - LiveKit v1.1 conditions on the agent's last message and on turn length, to handle short replies and non-native speakers who pause mid-sentence. — [LiveKit v1.1 blog](https://livekit.com/blog/turn-detector-v1-1)
  - Volcengine's Seeduplex markets "动态判停" (dynamic end-of-turn) inside the full-duplex model itself. — [Volcengine 产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh)
- **Interruption handling:**
  - LiveKit 1.9.0/1.9.1 fixed interruption-duration calculation (trailing silence excluded) and keep 0.5 s of pre-speech audio for turn detection. — [LiveKit releases](https://github.com/livekit/agents/releases)
  - OpenAI's 2.1 models improved "interruption behavior". — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
  - LiveKit's own guide covers configuring interruptions, including minimum interruption duration and false-interruption handling. — [LiveKit blog: turn detection and interruption handling](https://livekit.com/blog/turn-detection-and-interruption-handling)
- **AEC on mobile:**
  - WebRTC clients include AEC, AGC and noise suppression in the media pipeline. With raw WebSockets you must provide them yourself. — [LiveKit: why WebRTC beats WebSockets](https://livekit.com/blog/why-webrtc-beats-websockets-for-voice-ai-agents); [Cekura](https://www.cekura.ai/blogs/webrtc-vs-websocket)
  - Echo cancellation varies by device: iOS Safari is generally good, Android Chrome varies, some budget Android devices have little or no hardware AEC, and double-talk is the hardest case. — [Coval: voice AI echo cancellation](https://www.coval.dev/blog/voice-ai-echo-cancellation)
  - Native setup suggested by one secondary source (unverified): iOS `AVAudioSession` `.playAndRecord` + `.voiceChat` mode (enables the VoiceProcessingIO AEC); Android `MODE_IN_COMMUNICATION`. — [CallSphere (secondary)](https://callsphere.ai/blog/vw1e-webrtc-mobile-ios-android-voice-ai)
  - China RTC vendors: Tencent TRTC recommends the SPEECH capture mode for AI dialogue and shipped AIEC and noise-suppression updates in July 2026 (13.3/13.4). Volcengine RTC combines traditional and deep-learning AEC for double-talk. — [TRTC](https://www.tencentcloud.com/document/product/647/60486); [Volcengine](https://www.volcengine.com/product/veRTC/ConversationalAI)
- **Transport:**
  - WebRTC is the default recommendation for client↔agent audio over networks you don't control. Microsoft Voice Live recommends WebRTC for web and mobile clients. — [Microsoft Learn Voice Live WebRTC](https://learn.microsoft.com/en-za/Azure/ai-services/speech-service/voice-live-webrtc); [bloggeek: WebRTC for Voice AI 2026](https://bloggeek.me/voice-ai/)
  - WebSocket remains common server↔model. Examples: Qwen-Omni realtime offers WebSocket and WebRTC; OpenAI added WebSocket mode for Responses in February 2026 **[pre-Jun-2026]**; LiveKit 1.8.11 added an optional WebSocket transport for the Responses API. — [百炼 qwen3.5-omni](https://help.aliyun.com/zh/model-studio/qwen3-5-omni-plus-realtime); [OpenAI changelog](https://developers.openai.com/api/docs/changelog); [LiveKit releases](https://github.com/livekit/agents/releases)
  - SIP and telephony became first-class in H2 2026: Pipecat `SIPTransport` (v1.17) and OpenAI outbound SIP (2 November). — [Pipecat](https://github.com/pipecat-ai/pipecat/releases); [OpenAI](https://developers.openai.com/api/docs/changelog)
- **Latency budgets:**
  - Common targets are p50 under 800 ms and p95 under 1.4 s for voice-to-voice. ElevenLabs' guidance is reportedly p50 time-to-first-audio under 800 ms and p95 under 1.5 s. — [ForaSoft](https://www.forasoft.com/blog/article/openai-realtime-api-voice-agent-production-guide-2026); [rankgrids "800 ms rule"](https://www.rankgrids.com/guides/tts-latency-budget-voice-agents)
  - Reported production figures, all vendor-sourced:
    - Destilabs median project: 680 ms p50 and 1,180 ms p95. — [Destilabs](https://www.destilabs.com/blog/ai-voice-agent-benchmark-2026)
    - SyncSoft: 480 ms p50 and 940 ms p95. — [SyncSoft](https://www.syncsoft.ai/en/blog/voice-ai-agents-production-stack-2026)
    - Hamming's deployments: 1.5–1.7 s median. — [Hamming](https://hamming.ai/resources/how-to-evaluate-voice-agents-2026)
  - Managed-platform per-turn p50 from one comparison: Telnyx 1.44 s, ElevenLabs 1.73 s, Retell 1.96 s, Vapi 2.34 s. — [eightpine (secondary)](https://eightpine.xyz/blog/voice-ai-agents-2026-latency-cost/)
  - The end-of-turn component alone is a large share of the budget: LiveKit v1.1 waits about 400–800 ms (English) and about 330–520 ms (multilingual mean), depending on the false-interruption budget. — [LiveKit v1.1](https://livekit.com/blog/turn-detector-v1-1)
  - One blog says OpenAI Realtime median turn latency grows from about 800 ms to over 2 s after 20 turns. This is a single source. — [ForaSoft (secondary)](https://www.forasoft.com/blog/article/openai-realtime-api-voice-agent-production-guide-2026)
- **Full-duplex and "think while listening":**
  - GPT-Live-1 (GA 10 September) is full-duplex and delegates reasoning and tools to a backend. GPT-Live "Decisions" (15 October) acts while the user is speaking. — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
  - Volcengine Seeduplex (June) and Seed-Realtime 1.0 (November, audio + video, proactive speech). — [Volcengine](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh)
  - Research on speculative reasoning and tool execution while listening ("Heartbeat Thinking", arXiv 2610.26233). — [arXiv](https://arxiv.org/pdf/2610.26233)
- **Streaming LLM→TTS:** Pipecat v1.14 added `text_transforms` on `LLMTextProcessor` and made `strip_markdown` stop reading link URLs aloud. Text normalization between LLM and TTS is now a framework-level stage. — [Pipecat releases](https://github.com/pipecat-ai/pipecat/releases)

### Inferences
- A sensible 2026 budget for a cascade with mainland providers: about 200–300 ms VAD/silence plus a turn model, about 100–300 ms streaming-ASR finalization, about 300–600 ms LLM time-to-first-token (DeepSeek from a China region), about 150–300 ms TTS first audio, and network/jitter on top. That puts a P50 of about 800 ms–1.2 s within reach, and under about 800 ms requires aggressive tuning: early TTS on the first clause, speculative LLM on a likely end of turn, cached filler phrases. This is a synthesis, not a sourced figure.
- For children, the "short reply" and "long pause mid-sentence" problems that LiveKit v1.1 and Smart Turn v3.2 target are amplified. Kids answer "嗯"/"对" and also pause long while thinking. Expect to tune the end-of-turn threshold per age and per activity: lenient for homework explanations, quick for yes/no.
- Over a raw WebSocket from native iPad/Android, AEC depends entirely on using the OS voice-processing audio paths (iOS VoiceProcessingIO; Android `VOICE_COMMUNICATION` source + `MODE_IN_COMMUNICATION`). WebViews add more variance. This is the strongest argument for moving the client leg to an RTC SDK (Volcengine/TRTC/Agora) or to WebRTC.

### Gaps
- No independent, methodology-transparent 2026 voice-to-voice benchmark found. All latency numbers are vendor- or blog-sourced.
- Mainland-specific latency numbers for Volcengine ASR/TTS and DeepSeek TTFT were not found.
- No primary Apple or Android documentation was fetched for mobile AEC specifics.

## 3. Is there a standard development lifecycle for voice agents?

### Takeaway
No single standard exists, but vendors (Coval, Hamming, LiveKit/Pipecat tooling) converge on the same loop: define success metrics, prototype the happy path on a framework, build a scenario and test set, run simulated-caller evals in CI as a regression gate, launch with tracing and latency metrics, then turn production failures into new regression tests. Model updates are the main source of regressions.

### Cited Findings
- Coval is "simulation-first", with methodology drawn from autonomous-vehicle testing. Its 7-step guide treats simulation, production scoring and human review as one loop: simulated callers run each test case end to end, and the same metrics then score production calls. — [Coval 7-step guide](https://www.coval.ai/blog/voice-ai-agent-evaluation-guide/)
- Hamming's loop: define success, build a test set, run evals, triage failures. It claims a production failure becomes a regression test with one click (vendor claim). — [Hamming evaluation guide](https://hamming.ai/resources/how-to-evaluate-voice-agents)
- Across 2026 guides the common stages are pre-launch simulation, CI regression gates and post-launch monitoring. LLM updates frequently break voice agents that worked. — [Speechmatics: 11 testing platforms](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms); [Maxim](https://www.getmaxim.ai/articles/best-voice-agent-evaluation-tools-in-2026/)
- Frameworks are building the dev loop in:
  - Pipecat: eval-scenario improvements (v1.11), traced realtime-LLM decorator (v1.17), and a QR code to put a local dev bot on a phone (v1.18). — [Pipecat releases](https://github.com/pipecat-ai/pipecat/releases)
  - Pipecat testing guide (frames, VAD, evals) and self-hosting blueprint. — [Evalgent testing guide](https://www.evalgent.com/blog/pipecat-voice-agent-testing-guide); [Evalgent deploy](https://www.evalgent.com/blog/deploy-pipecat-production)
- Academic benchmarks for simulated voice-agent evaluation: VAmoS Bench (arXiv 2607.27453) and EVA-Bench (September 2026, cited by Coval). An independent benchmark (arXiv 2511.04133) ranked Coval lower on human-judgment agreement. — [VAmoS Bench](https://arxiv.org/pdf/2607.27453); [Coval](https://www.coval.ai/blog/voice-ai-agent-evaluation-guide/)

### Inferences
- A practical sequence these sources imply:
  1. Get a text-only agent right (prompt, tools, guardrails).
  2. Add a cascade voice loop on a framework or managed RTC product, with simple VAD.
  3. Instrument per-stage latency (end of turn → ASR final → LLM TTFT → TTS first byte → playout).
  4. Add the turn model and barge-in tuning.
  5. Build a scenario set (for a kids' tutor: short answers, long thinking pauses, background TV/siblings, mispronunciations, off-topic and unsafe requests) and run simulated-caller evals in CI.
  6. Ship with tracing.
  7. Convert incidents into regression cases.
  8. Evaluate S2S/full-duplex models last, as an A/B variant behind the same eval set.
- Mainland China: the evaluation SaaS products (Coval, Hamming, Cekura) are offshore. Uploading children's audio to them raises PIPL and minors'-data concerns, so an in-house replay/simulation harness (TTS-synthesized child utterances fed to the WebSocket endpoint) is the realistic equivalent.

### Gaps
- No formal "lifecycle" document found from OpenAI, Google, LiveKit or Volcengine in this session. Volcengine and Google guides were not reached.
- No Chinese-vendor evaluation or simulation tooling was found.

## 4. What changed between June and December 2026

### Takeaway
H2 2026 brought (a) full-duplex S2S models moving to GA with a backend-delegation pattern (OpenAI GPT-Live; Doubao Seeduplex and Seed-Realtime; Qwen3.8-Omni-Flash-Realtime), (b) audio-native turn detectors becoming the default (LiveKit TD v1 in June, v1.1 on 20 November; text detector deprecated; Smart Turn default in Pipecat), (c) consolidation and telephony (Pipecat Flows merged into core; SIP transports), and (d) deprecations of older OpenAI realtime and transcription models.

### Cited Findings
- June: LiveKit Turn Detector v1 (audio-native). — [LiveKit on X](https://x.com/livekit/status/2067319738926006387)
- June: 豆包实时语音模型 3.0 (Seeduplex), API 邀测 from 18 June. — [Volcengine](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh); [腾讯新闻](https://news.qq.com/rain/a/20260618A09C7H00)
- 5 July: last standalone `pipecat-ai-flows` (1.4.0). Flows moved into `pipecat.flows` in core 1.5.0. — [PyPI](https://pypi.org/project/pipecat-ai-flows/)
- 6 July: GPT-Realtime-2.1 and mini. 28 July: GPT-Transcribe and GPT-Live-Transcribe. — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- July: TRTC SDK 13.4 noise suppression and AIEC improvements. — [TRTC](https://www.tencentcloud.com/document/product/647/60486)
- 26 August: OpenAI deprecation notice. whisper-1 and gpt-4o-*transcribe shut down on 26 February 2027. — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- 10 September: GPT-Live-1 GA. Followed by Decisions (15 October), prompt-to-voice (16 October), outbound SIP (2 November) and GPT-Live-1.1 with standby mode (19 November). — [OpenAI changelog](https://developers.openai.com/api/docs/changelog)
- Around 20–21 September: Qwen3.8-Omni-Flash-Realtime (WebSocket/WebRTC, MCP) and qwen-audio-3.1-realtime-plus on 百炼. Dates are secondary. — [NexBrain](https://www.nexbrain.xyz/news/a/qwen3-8-omni-flash-realtime-bailian.html)
- September–December: Pipecat v1.10 → v1.18 (classifier turn strategy, SIPTransport, diarization, expressive conversation alpha). — [Pipecat releases](https://github.com/pipecat-ai/pipecat/releases)
- October–December: LiveKit Agents 1.8.10 → 1.9.1. Provider pinning deprecated, to be removed on 1 March 2027. The text turn detector is to be removed in Agents 2.0. — [LiveKit releases](https://github.com/livekit/agents/releases); [LiveKit docs](https://docs.livekit.io/agents/build/turns/turn-detector/)
- 20 November: LiveKit Turn Detector v1.1. — [LiveKit blog](https://livekit.com/blog/turn-detector-v1-1)
- November: Doubao-Seed-Realtime 1.0 (audio + video full-duplex; API live 19 November) and 豆包语音合成模型 3.0. — [Volcengine](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh); [腾讯新闻](https://news.qq.com/rain/a/20261119A0AL8F00)
- November: TEN framework 0.11.77 (24 November) and ten-vad 1.0.6.10 (27 November). — [GitHub TEN-framework](https://github.com/TEN-framework); [PyPI ten-vad](https://pypi.org/project/ten-vad/1.0.6.10/)
- Agora Conversational AI Engine reached v2.13 with GPT-Live and MCP for MLLMs (exact date not confirmed). — [Agora blog](https://www.agora.io/en/blog/)

### Inferences
- The industry pattern for H2 2026 is "fast voice front, smart back": a low-latency full-duplex voice model (or cascade) handles turn-taking, backchannels and fillers, and delegates hard reasoning and tools to a slower text LLM or agent (GPT-Live delegation, Agora and LiveKit GPT-Live integrations, Pipecat `LLMWithBackend` alpha). A self-orchestrated Node.js cascade can copy this pattern: a quick acknowledgement or filler from a small model or cached TTS while DeepSeek reasons.
- The deprecation risk in this window sits mainly with OpenAI models and LiveKit's text turn detector. None of these affect a Volcengine + DeepSeek stack directly.

### Gaps
- No H2 2026 information found for Vapi, Retell, Bland, Ultravox or Daily (outside Pipecat).
- No new Google (Gemini Live API) or ElevenLabs Agents releases were researched in this session. LiveKit 1.9.1 mentions Gemini 3.8 TTS, but Gemini Live changes are unknown.
- Exact Agora v2.8–v2.13 dates not confirmed.
