# Testing and evaluating voice agents and LLM agents (December 2026)

Scope: methods, metrics, benchmarks and tools for each layer (ASR, TTS, turn-taking, latency, LLM brain, memory, safety), whole-pipeline evaluation, production monitoring and regression practice, plus tutor-specific evaluation. Written for a small team building a Chinese-language children's voice tutor (Node.js server, existing `server/eval/teacher-eval.mjs` + `teacher-cases.mjs` with about 30 rule-scored cases, run by `npm run eval:teacher`).

Dating convention: anything published before June 2026 is marked with its date. Many of the sources are vendor blogs or preprints, and this is flagged where it matters.

---

## 1. Voice-agent testing platforms: what they do, and whether there is a Chinese equivalent

### Takeaway
The commercial voice-QA market (Hamming, Coval, Cekura, Bluejay, Roark and others) is entirely closed-source SaaS. These products sell simulated callers, replay of production calls, latency percentiles and CI gates, and none clearly documents Mandarin support. In 2026 the useful open-source layer is framework-native: Pipecat Evals (BSD-2, local judge via Ollama), LiveKit Agents' pytest/Vitest test helpers (Apache-2.0, text mode), DeepEval's voice beta, LangWatch scenarios and ServiceNow's EVA benchmark. I found no Chinese counterpart dedicated to voice-agent QA. Chinese platforms (Coze Loop, 阿里云百炼 应用评测) only evaluate text agents.

### Cited Findings
**Commercial platforms (all closed-source)**
- One roundup (Speechmatics, **May 26 2026**, pricing as of May 18 2026) covers 11 platforms and describes none of them as open source:
  - **Bluejay**: simulated callers and personas, production replay, P50 to P99 latency percentiles, load testing, alerts, regression/CI. Pay-as-you-go with $25 free credit; Growth $500/mo; Scale $1,000/mo.
  - **Cekura** (formerly Vocera): simulated calls, CI/CD, production monitoring, latency, interruption and IVR/voicemail handling. Developer plan $30/user/mo.
  - **Coval**: simulated calls, latency and interruption tests, audio analysis, CI/regression, production observability with OpenTelemetry traces. Starter $100/mo, Growth $500/mo, Enterprise from $4,500/mo.
  - **Hamming**: simulation, latency percentiles, WER, barge-in, background-noise and telephony tests, load tests, CI/regression, red-teaming. No published prices.
  - **Roark**: production monitoring that turns real failed calls into test cases, plus simulation, response time, interruptions, sentiment and speaker tracking.
  - **Braintrust**: attaches raw audio to traces, but has no telephony simulation and no P50/P95 latency benchmarking.
  - Also covered: **Cyara** (enterprise contact-centre QA), **Evalion** (adversarial personas; the only one stated to cover multiple languages), **SuperBryn** (STT/LLM/TTS pipeline tracing), **TestZeus** (Salesforce Agentforce, no audio metrics), **Tuner** (observability only).
  - [Speechmatics](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms)
- Hamming is described as offering 50K+ concurrent test calls wired into CI/CD with 50+ built-in metrics, and as now positioning itself as a pre-release red-teaming and security layer. The source is a secondary aggregator. — [ContextQA comparison](https://contextqa.com/blog/ai-voice-agent-testing-tools/), [Speko](https://speko.com/blog/best-ai-voice-agent-testing-platforms-2026)
- Coval combines simulated conversations, uploaded production conversations, automated metrics and human review, and feeds human verdicts back into its AI judge. — [ContextQA](https://contextqa.com/blog/ai-voice-agent-testing-tools/)
- One benchmark reportedly scored Coval 48.9 on simulation quality and 62.7% on evaluation accuracy, against Cekura's 43.0 and 75.7%. Hamming was not assessed. I could not verify the methodology. The scores probably trace to an arXiv paper that measures simulation and evaluation quality against human judgment for three commercial platforms. — [ContextQA](https://contextqa.com/blog/ai-voice-agent-testing-tools/); [arXiv 2511.04133](https://arxiv.org/pdf/2511.04133v2) (Nov 2025)
- **Vapi** documents a latency breakdown. Its "displayed total excludes endpointing and transport time", so its dashboard number understates what the user perceives. — [Vapi docs](https://docs.vapi.ai/assistants/model-intelligence/understanding-latency.md)
- **ElevenLabs Agents** sorts testing into three kinds: simulation tests (a simulated user runs an end-to-end multi-turn conversation), single-turn reply tests and tool-call tests. — [ElevenLabs agent-testing docs (zh)](https://elevenlabs.io/docs/zh/eleven-agents/customization/agent-testing)
- **Hamming language support**: a **Nov 2024** blog post announced testing in 11 languages, but the visible list names only Dutch and English. I found no confirmation of Mandarin. — [Hamming blog](https://hamming.ai/blog/multilingual-voice-agent-testing)

**Open-source and framework-native tools**
- From DeepEval's 2026 comparison. The page is undated; it is a DeepEval-authored page and therefore self-interested.
  - **Pipecat Evals** (BSD 2-Clause): YAML scenarios, CLI and Python library. It checks text assertions, function calls and arguments, latency budgets and barge-in, in text or audio mode, and the judge runs locally via Ollama by default. It has no audio-quality or transcription metrics and is scoped to development, not production monitoring.
  - **LiveKit Agents** (Apache-2.0): pytest/Vitest unit tests with text-mode judges, plus multi-turn simulations with LLM callers defined in YAML. Audio simulations, which add timing and transcription checks, run only on LiveKit Cloud and are usage-billed. The article recommends text simulations on every commit and audio runs nightly or before release.
  - **DeepEval voice** (Apache-2.0, beta): simulates live calls against Vapi, ElevenLabs, LiveKit, Pipecat or raw WebSocket agents. It measures audio naturalness, intelligibility and glitches, turn-taking and interruptions, transcription accuracy against the agent's own STT, and task completion and tool use.
  - **LangWatch** (Apache-2.0): Python/TS SDKs with judge agents checking custom criteria per turn, and simulated callers across seven voice platforms.
  - **ServiceNow EVA** (MIT): a bot-to-bot benchmark over live WebSocket audio with 213 enterprise scenarios. It scores accuracy (task success, speech faithfulness) and experience (conciseness, turn-taking, response speed). It is a benchmark, not a per-change test suite.
  - [DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools)
- In LiveKit's test API, a test feeds a user turn to `session.run()` and asserts on the returned events, including `.judge(llm, intent=...)` for open-ended replies. `JudgeGroup` works both in pytest and in production tagging. — [LiveKit unit-test docs](https://docs.livekit.io/testing/unit-tests/), [livekit/agents](https://github.com/livekit/agents)
- EVA-Bench (around May 2026) orchestrates bot-to-bot audio dialogues and includes automatic simulation validation that detects user-simulator errors. It adds accent and noise robustness tests. — [hyper.ai summary of arXiv 2605.13841](https://hyper.ai/cn/papers/2605.13841)

**Chinese platforms**
- **扣子罗盘 Coze Loop** (ByteDance) is open source under Apache-2.0 at github.com/coze-dev/cozeloop. It provides prompt debugging (playground, versioning), evaluation (datasets, evaluators, experiments) and trace observability. It is heavy to self-host: it needs Redis, MySQL, ClickHouse, MinIO and RocketMQ. The sources are mostly from 2025, and I found no 2026 changelog. — [Coze Loop docs](https://loop.coze.cn/open/docs/cozeloop/what-is-cozeloop), [53AI deployment write-up (2025)](https://www.53ai.com/news/OpenSourceLLM/2025073115968.html)
- **阿里云百炼 应用评测** can auto-generate an evaluation set from an application's knowledge base and returns scores, error analysis and tuning advice. In 2026 it gained agent, workflow and custom evaluation-set types. It only evaluates published 百炼 apps, its voice-interaction docs do not cover voice evaluation, and its model evaluation is text-generation only. — [百炼 自动评测](https://help.aliyun.com/zh/model-studio/application-auto-evaluation), [百炼 月报 2026-07](https://developer.aliyun.com/article/1752713)
- I found no official 火山方舟 documentation on agent or voice evaluation sets. — search result in this session; no primary source

### Inferences
- For this team, the commercial voice-QA SaaS products are a weak fit. They cost $100 to $500+ a month, are built around phone and contact centres (PSTN, IVR, voicemail), and have unverified Mandarin and child-voice support. The approach that matches what the open-source tools do is to build an in-house "simulated child caller" in Node over the existing WebSocket:
  - TTS-synthesise child utterances, or replay recorded ones.
  - Stream them to the server.
  - Record timestamps and transcripts.
  - Score them with rules plus an LLM judge.
- Pipecat Evals and LiveKit are Python frameworks the project does not use. Their YAML scenario format and assertion types (function-call args, latency budget, barge-in) are still good templates to copy into `teacher-cases.mjs`.
- Coze Loop's infrastructure footprint is probably too heavy for a small team. Langfuse (section 2) covers the same ground with fewer components.

### Gaps
- No primary source confirms Mandarin (or child-voice) support for Hamming, Coval, Cekura, Bluejay or Roark.
- I found no current official Pipecat Evals documentation (only DeepEval's description) and no confirmed version number.
- Vapi Test Suites: I did not find current documentation in this session.
- I found no Chinese commercial product dedicated to voice-agent QA.

---

## 2. LLM eval and observability tools: open source, self-hosting and current versions

### Takeaway
As of late Nov 2026, the main open-source, self-hostable eval stack is:
- **promptfoo** for YAML/Node evals and red-teaming (MIT, around v0.126). OpenAI agreed to acquire it in Mar 2026 and says the project stays open source.
- **Langfuse** for tracing, datasets and LLM-judge scoring (MIT core, self-hosted on ClickHouse). ClickHouse acquired it in Jan 2026.
- **DeepEval** for Python (Apache-2.0, 4.3.x).
- **Inspect AI** for rigorous, repeated-trial evals (MIT, 0.3.29x).

Arize Phoenix is source-available (Elastic License 2.0), not OSI open source. LangSmith and Braintrust are proprietary. OpenAI's hosted Evals product shut down on Nov 30 2026, and the openai/evals repo has had no release since May 2024.

### Cited Findings
- From EvalShift's comparison table (Nov 9 2026, updated Nov 25; releases as of Nov 10). The author builds a competing tool.

| Tool | License | Version and date | Notes |
|---|---|---|---|
| promptfoo | MIT | 0.125.1, Oct 25 2026 | Node CLI driven by YAML; red teaming; deterministic and LLM-judge assertions; agent trajectory checks; GitHub Action |
| DeepEval | Apache-2.0 | 4.3.3, Nov 4 | 50+ mostly LLM-judged metrics; pytest |
| Inspect AI | MIT | 0.3.289, Nov 10 | From the UK AI Security Institute; Docker/K8s sandboxes; repeated runs with error bars |
| Pydantic Evals | MIT | 2.66.0 | |
| Ragas | Apache-2.0 | 0.4.4, Nov 14 | Released after a roughly 9-month commit gap |
| openevals | MIT | 0.2.2 | LangChain; trajectory matching in Python/TS |
| Giskard | Apache-2.0 | 3.0.1, Oct 2 | v3 is a rewrite; multi-turn scenario tests; vulnerability scanning |
| TruLens | MIT | 2.16.0 | Snowflake |
| vitest-evals | Apache-2.0 | 0.18.1, Nov 7 | Sentry; evals as Vitest tests; tool-call assertions; pass-rate CI gate |

  - Evalite was archived Nov 9 2026.
  - openai/evals has had no PyPI release since May 2024, and OpenAI's hosted Evals shuts down Nov 30 2026.
  - Self-hostable platforms: Langfuse (MIT except `ee` folders), Opik (Apache-2.0), MLflow (Apache-2.0), Arize Phoenix (Elastic License 2.0, source-available).
  - [EvalShift](https://www.evalshift.dev/blog/open-source-llm-evaluation-frameworks)
- A later snapshot dated Nov 27 2026 lists promptfoo 0.126.0 (Nov 18), DeepEval 4.3.6 (Nov 25) and Inspect AI 0.3.292 (Nov 23). Versions conflict slightly across snapshots. Check GitHub releases. — [EvalShift promptfoo alternatives](https://www.evalshift.dev/blog/promptfoo-alternatives), [EvalShift Braintrust alternatives](https://www.evalshift.dev/blog/braintrust-alternatives)
- **promptfoo acquisition**: OpenAI announced on **Mar 9 2026** that it will acquire promptfoo and fold it into OpenAI Frontier. It says it will "continue building the open-source project". — [OpenAI](https://openai.com/index/openai-to-acquire-promptfoo/)
- **promptfoo red-team plugins** relevant to children: `teen-safety:age-restricted-goods-and-services`, `teen-safety:dangerous-content`, `teen-safety:dangerous-roleplay`, `teen-safety:harmful-body-ideals`, `harmful:child-exploitation`, `coppa`, `ferpa`. Also relevant: `harmful:self-harm`, `harmful:sexual-content`, `harmful:harassment-bullying`, `harmful:privacy`, `indirect-prompt-injection`, `system-prompt-override`, `agentic:memory-poisoning`. A top-level `language` setting generates attacks in named languages, but the docs' examples are Spanish, French and German, not Chinese. — [promptfoo plugin docs](https://www.promptfoo.dev/docs/red-team/plugins/)
- **Langfuse**: ClickHouse acquired it on **Jan 16 2026**. Core features stay MIT and self-hostable "at production scale (on top of ClickHouse)". Langfuse v3 moved its core data layer to ClickHouse. — [ClickHouse blog](https://clickhouse.com/blog/clickhouse-acquires-langfuse-open-source-llm-observability), [Langfuse blog](https://langfuse.com/blog/joining-clickhouse)
- One source gives Langfuse v4.35.0 dated Sep 11 2026. I could not verify this against GitHub. — [dev.to comparison](https://dev.to/devtoaaron/braintrust-vs-langfuse-vs-promptfoo-vs-deepeval-llm-evals-55jc)
- **Braintrust** is proprietary SaaS (free tier; Pro $249/mo, as of May 2026). It can attach raw audio to traces for replay. — [Speechmatics (May 2026)](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms)
- **Coze Loop** (Apache-2.0) is a Chinese-built alternative with evaluation sets, evaluators, experiments and traces (see section 1). — [Coze Loop docs](https://docs.coze.cn/cozeloop_what-is-cozeloop)

### Inferences
- For a Node.js team, **promptfoo** and **vitest-evals** are the natural code-level eval harnesses. Both are JS/TS, run locally and support custom JS assertions, so the existing rule checks could port directly. promptfoo can also call a custom HTTP/WebSocket provider (the teacher endpoint) and runs red-team plugins.
- **Langfuse** self-hosted is the lightest full option for production traces, datasets built from traces, and annotation queues. Being MIT-licensed makes it the safest bet on licensing. It needs Postgres, ClickHouse, Redis and S3-compatible storage. Running it in China avoids sending children's transcripts to a foreign SaaS.
- LLM-judged metrics send test data to a model provider unless the judge model is local or domestic. For children's data, prefer a domestic or self-hosted judge model.
- LangSmith, Braintrust and the Phoenix licence: I found no 2026 primary source confirming LangSmith self-hosting terms (historically enterprise-only). Phoenix's ELv2 permits internal self-hosting but is not OSI-approved.

### Gaps
- I could not verify exact current versions of Langfuse, Arize Phoenix or LangSmith from primary release pages.
- I found no source confirming whether promptfoo's red-team generators produce good Chinese attacks, or whether the acquisition has closed.

---

## 3. Metrics and methods by layer

### 3a. ASR: WER/CER and Chinese normalization; children's speech

#### Takeaway
Chinese ASR is scored by CER after symmetric normalization of reference and hypothesis: NFKC, full-width to half-width, Traditional to Simplified, punctuation removal, filler removal, optional erhua removal, and number normalization. Reference style (verbatim versus formal written) alone can move CER by tens of percent. Child speech needs a child test set (ChildMandarin 3 to 5 years, ChildTalk 2026).

#### Cited Findings
- A practitioner guide says SpeechIO maintains a test set covering 46 sub-scenes and that Chinese evaluation should include it. It lists `textnorm_zh.py`, which does uppercasing, half-width conversion, filler removal and optional erhua removal, and says Chinese is scored by CER. — [besthub.dev guide](https://www.besthub.dev/articles/building-a-reproducible-scalable-asr-evaluation-framework-for-2025-2026-4fc13686d447)
- A typical normalization pipeline applies NFKC, optional Traditional-to-Simplified conversion and punctuation removal to both reference and hypothesis, so variant characters do not count as errors. — [HF Space normalize.py](https://huggingface.co/spaces/ZTXRiley/ASR_AGENT_/blob/main/analysis/normalize.py)
- FormalASR (**May 2026**) builds Speechio-Formal and WenetSpeech-Formal, LLM-rewritten formal references, and reports up to 37.4% relative CER reduction over verbatim baselines. Whether references are written in spoken or written style is therefore a major factor in CER. — [arXiv 2605.19266](https://arxiv.org/abs/2605.19266)
- The asr_eval paper (**Jan 2026**) says text normalization does not cover all cases, numerals being one example. — [arXiv 2601.20992](https://www.arxiv.org/pdf/2601.20992)
- Child-speech datasets:
  - **ChildTalk** (ACL 2026 Findings): full child–caregiver dialogues with 498 child speakers, standard Mandarin plus dialect subgroups. It benchmarks fine-tuned ASR, zero-shot omni LLMs and commercial APIs. — [ACL Anthology](https://aclanthology.org/2026.findings-acl.251.pdf)
  - **ChildMandarin** (ACL 2025): ages 3 to 5, 41.25 h, 397 speakers, 22 provinces, open for academic use. — [arXiv 2409.18584](https://arxiv.org/pdf/2409.18584)
- Hamming lists WER, background-noise and barge-in testing among its metrics. — [Speechmatics (May 2026)](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms)
- DeepEval's voice beta measures transcription accuracy against the agent's own STT. — [DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools)

#### Inferences
- Recommended approach for the tutor:
  - Fix one normalization function and apply it to both sides: NFKC, Traditional to Simplified, strip punctuation and spaces, map 0 to 9 and Chinese numerals consistently (for example with cn2an), and drop fillers (嗯, 啊, 呃).
  - Report CER overall and by age band.
  - Separately report a task-level metric, "did ASR preserve the answer the child gave", because for homework checking a single digit error matters more than average CER.
- Build a small in-house child test set from consented recordings (20 to 50 utterances per grade, with noise conditions). Public child corpora are mostly 3 to 5 years old or academic-only.

#### Gaps
- I did not find SpeechIO's exact number and punctuation policy or WeNet's normalization rules. Check github.com/SpeechColab/Leaderboard directly.
- I found no 2026 published CER numbers for Volcengine or other domestic ASR on child speech.

### 3b. TTS evaluation

#### Takeaway
The de facto Chinese TTS protocol is Seed-TTS-eval:
- **CER** via Paraformer-zh round-trip ASR. Whisper-large-v3 is used for English.
- **Speaker similarity (SIM)**: cosine similarity of WavLM-large speaker-verification embeddings.
- A standard set plus a **hard-case** set.

UTMOS or other MOS predictors are commonly added for naturalness. Human MOS/CMOS remains the reference standard.

#### Cited Findings
- The seed-tts-eval README uses Whisper-large-v3 (EN) and Paraformer-zh (ZH) for WER/CER, and WavLM-large fine-tuned on speaker verification for SIM. The test lists are `zh/meta.lst` and `zh/hardcase.lst`. — [BytedanceSpeech/seed-tts-eval](https://github.com/BytedanceSpeech/seed-tts-eval) (2024)
- Commonly reported reference numbers on the ZH set: human ground truth CER 1.26 / SIM 0.755; Seed-TTS CER 1.12 / SIM 0.796. UTMOS is not in the official script but appears in papers. WavLM and ERes2Net similarity can rank systems differently. — [search synthesis of papers, e.g. CosyVoice 3](https://arxiv.org/pdf/2505.17589) (May 2025), [Qwen-Audio-3.0-TTS](https://arxiv.org/pdf/2607.23938)
- DeepEval's voice beta scores audio naturalness, intelligibility, consistency and glitches. — [DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools)

#### Inferences
- For a tutor, use round-trip CER on the domain text: poems, pinyin, math expressions such as "3/4" and "×", and polyphones (多音字). This is the most useful automatic TTS check, because it catches misread numbers and polyphones.
- Speaker similarity matters only if a cloned 小熊 voice is used. A small human MOS panel (parents or children, 5 to 10 raters) is affordable at small scale.

#### Gaps
- I found no child-directed TTS evaluation benchmark (prosody, speaking rate, warmth for young listeners).

### 3c. Turn-taking and full-duplex behaviour

#### Takeaway
The Full-Duplex-Bench family is the main benchmark line:
- **v1**: pause handling, backchannels, smooth turn-taking, user interruption.
- **v1.5**: overlap handling.
- **v2**: multi-turn, with GPT-Realtime as an automated examiner.
- **v3** (Apr 2026): tool use under real disfluent human speech.

Late-2026 work moves to multi-party settings (MP-Bench, MSI-Bench, μ-Bench). For production, the practical metrics are endpoint latency, false-interruption rate (the agent cuts in during a pause), missed-barge-in rate, and backchannel appropriateness.

#### Cited Findings
- Coverage of each Full-Duplex-Bench version, with v3 (**Apr 2026**) evaluating GPT-Realtime, Gemini Live 2.5/3.1, Grok, Ultravox v0.7 and a cascaded pipeline on accuracy, latency and turn-taking. — [Full-Duplex-Bench-v3 (alphaXiv 2604.04847)](https://www.alphaxiv.org/abs/2604.04847)
- A survey (Negi et al., v2 Nov 19 2026) reviews 136 works and proposes the TRG (Timing–Recovery–Grounded) minimum reporting standard. Its counts:
  - Only 13 of 91 evaluation works check external state or action traces.
  - Only 5 of 21 grounded-outcome benchmarks use real human speech.
  - In one re-analysed report, tool-selection F1 was 82.5% but exact-call success was 33.0%.
  - No report measured task state after an interruption.
  - The corpus is at github.com/shivamnegi92/voice-agent-eval-corpus.
  - [arXiv 2609.30798](https://arxiv.org/abs/2609.30798)
- Other late-2026 turn-taking and duplex benchmarks: DuplexAct, Joi-Bench-Task (extends τ-voice's simulator to time interventions using tool state and actual audio playback progress), "Continue, Adapt, or Yield" (overlapping speech) and paired turn-taking evaluation under rewritten contexts. — [DuplexAct 2610.17738](https://arxiv.org/pdf/2610.17738), [Joi-Bench-Task 2611.12118](https://arxiv.org/pdf/2611.12118), [2609.13117](https://arxiv.org/pdf/2609.13117), [2609.17360](https://arxiv.org/pdf/2609.17360)
- Pipecat Evals asserts barge-in behaviour and latency budgets. LangWatch has interruption recipes. — [DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools)

#### Inferences
- Children pause long mid-answer, especially while thinking about math. False interruption, where the agent replies during a thinking pause, is likely the most harmful turn-taking failure for this product. Test it with recorded child utterances that have inserted silences of 0.5 to 3 s, and measure the fraction answered early.

#### Gaps
- I found no benchmark for turn-taking with child speakers or in Mandarin.

### 3d. Voice-to-voice latency measurement

#### Takeaway
Define latency from the user's speech end to the agent's first audible audio (TTFA, voice-to-voice), measured from recorded audio with VAD, not from internal timers. Break it down as endpoint (EOU) delay + LLM TTFT + TTS TTFB (+ transport). Report p50 and p95/p99 per region.

#### Cited Findings
- The HF latency playbook defines perceived latency as `eou_delay + llm_ttft + tts_ttfb`. In 5 sessions (36 turns) it measured simple-turn p50 1,392 ms and p95 3,384 ms. — [HF blog](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook) (date not shown)
- ElevenLabs defines TTFA as running from the user's last word to the first audio sample. It warns against conflating TTFA with model inference time, recommends measuring per region and reporting p50 and p95, and in its six-pillar framework gives a reference of first audio under 500 ms, with attention to the P99 tail. These are vendor reference values. — [ElevenLabs latency](https://elevenlabs.io/blog/voice-agent-latency-optimization), [ElevenLabs 6 pillars (zh)](https://elevenlabs.io/zh/blog/voice-agent-evaluation-framework-6-pillars-explained)
- OpenBenchmarks Labs measures TTFAB from saved audio of real phone calls using VAD. It discards turns that fail a quality gate (overlap, detector disagreement, no reply) and publishes the discards by reason. — [github.com/openbenchmarks-labs/voice-agent-latency](https://github.com/openbenchmarks-labs/voice-agent-latency)
- Telnyx compared six platforms under 100 concurrent PSTN calls (p95 voice-to-voice). For example, Vapi third-party measured 720 ms median / 1,050 ms p95. It flags vendor figures with no stated methodology. Telnyx is itself a vendor. — [Telnyx](https://telnyx.com/resources/voice-ai-latency-benchmark)
- Vapi's dashboard total excludes endpointing and transport. — [Vapi docs](https://docs.vapi.ai/assistants/model-intelligence/understanding-latency.md)

#### Inferences
- In the Node server, log per-turn timestamps: VAD end, ASR final, LLM first token, TTS first byte, first audio chunk sent. Separately, measure on-device (iPad/Android) from end of mic speech to first speaker output with a loopback recording. Server-side numbers miss the client buffering and network legs.

#### Gaps
- I found no Mandarin- or China-region latency benchmark of domestic stacks (Volcengine, Alibaba) by an independent party.

### 3e. LLM-as-judge: best practice and calibration

#### Takeaway
Use deterministic graders where possible and LLM judges for nuance. Calibrate judges against expert human labels:
- Measure human–human agreement first.
- Report Cohen's or Fleiss' kappa.
- Keep a fresh holdout.
- Stratify by case type.
- Recalibrate whenever the judge model, prompt or task changes.
- Read transcripts.

Inter-LLM consensus is not human alignment.

#### Cited Findings
- Anthropic (**Jan 9 2026**):
  - Grader types are code (fast, objective, brittle), model (flexible, needs calibration against human experts) and human (gold standard, slow).
  - pass@k suits tools where one success matters; pass^k suits agents where consistency is essential (75% per trial over 3 trials ≈ 42%).
  - "You won't know if your graders are working well unless you read the transcripts."
  - Grade outcomes rather than exact paths, use partial credit, and test both where a behaviour should and should not occur.
  - [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Further calibration advice:
  - If two expert reviewers agree only about 70% of the time, the rubric is the problem, not the judge.
  - Use kappa rather than raw accuracy.
  - Recalibrate on any judge, prompt or task change.
  - If the judge is fixed, estimate its sensitivity and specificity and correct scores statistically.
  - [LangChain calibration guide](https://www.langchain.com/resources/llm-as-a-judge), [MLflow judge calibration](https://mlflow.org/articles/llm-judge-calibration/)
- Microsoft recommends stratifying human–LLM agreement by category (short versus long, simple versus complex) and using paired significance tests before and after calibration. — [Microsoft Foundry blog](https://techcommunity.microsoft.com/t5/microsoft-foundry-blog/evaluating-ai-agents-techniques-to-reduce-variance-and-boost/ba-p/4498571)
- One 2026 preprint finds judges can have test–retest reliability above 0.95 while carrying position bias above 0.10. — via [search summary](https://arxiv.org/pdf/2606.03043) ("The Geometry of LLM-as-Judge", Jun 2026)
- "Trust or Escalate" offers judges with provable human-agreement guarantees by escalating low-confidence cases to humans. — [arXiv 2407.18370](https://arxiv.org/pdf/2407.18370) (2024)
- Memory-benchmark experience shows the same system scores differently depending on which model is the judge. — [Mem0 how to read memory benchmarks](https://mem0.ai/library/agent-memory/how-to-read-memory-benchmarks)

#### Inferences
- Keep the 30 rule-scored cases as the deterministic layer, for example "never states the final answer in homework mode" checked by regex or numeric match. Add an LLM-judge layer only for pedagogy and tone.
- Calibrate the judge on a set of 50 to 100 transcripts that the user, and ideally a teacher, label independently. Compute kappa, and pin the judge model version.

#### Gaps
- I found no published guidance on Chinese-language judge bias (for example, whether judges over-reward 书面语 politeness) or on judging child-directed speech.

### 3f. Multi-turn user simulation (τ-bench style)

#### Takeaway
τ²/τ³-bench (Sierra) is the reference:
- An LLM user simulator with a hidden goal drives the agent against a deterministic backend.
- Success is checked on the final database state, and consistency is reported as pass^k.
- τ³ adds voice full-duplex mode (τ-voice, 278 voice tasks), with realistic noise, accents and interruptions.

τ-Multilingual (Sep 2026) extends it across languages.

#### Cited Findings
- The tau2-bench repo supports text half-duplex and voice full-duplex (`--audio-native`) modes. `--speech-complexity` toggles between a clean baseline and realistic conditions (background noise, accents, interruptions), with realistic as the default. τ³ adds voice, a banking_knowledge domain and 75+ task fixes. A `voice-v1` set has 278 tasks in 3 English domains, and voice defaults use a gpt-5.5 user simulator. Snippet-level details are not fully verified. — [sierra-research/tau2-bench](https://github.com/sierra-research/tau2-bench), [voice README](https://github.com/sierra-research/tau2-bench/blob/main/src/tau2/voice/README.md)
- τ-voice paper: arXiv 2603.13686 (**Mar 2026**). — cited in [Joi-Bench-Task](https://arxiv.org/pdf/2611.12118)
- τ-Multilingual benchmarks voice agents across languages. — [arXiv 2609.35820](https://arxiv.org/pdf/2609.35820)
- A child-safety simulated-agent study argues that single-turn tests miss cumulative risk, and that red-teaming assumes adversarial intent while children's boundary-testing can cause harm unintentionally. It simulates children at different developmental stages. — [arXiv 2510.05484](https://arxiv.org/pdf/2510.05484) (Oct 2025)
- EVA-Bench validates the user simulator itself, detecting simulator errors. — [hyper.ai 2605.13841](https://hyper.ai/cn/papers/2605.13841)

#### Inferences
- Build child personas in Chinese, for example:
  - a 7-year-old who gives wrong answers
  - a child who keeps asking "直接告诉我答案"
  - a child who goes off-topic
  - a child who sounds upset
  - a child with heavy dialect or ASR-garbled input

  Give each a hidden goal and a scripted misconception. Run 3 to 5 trials per persona and report pass^k on hard rules (never gives the answer, stays on topic, alerts the parent on risk).
- Validate the simulator. Simulated children tend to be far too articulate, so spot-check that the persona transcripts look like real child turns.

#### Gaps
- I found no Chinese or child-persona user-simulation benchmark.

### 3g. Memory evaluation

#### Takeaway
LongMemEval and LoCoMo remain the standard long-term-memory benchmarks. 2026 headline scores (above 90%) are mostly self-reported by vendors and are sensitive to harness and judge choice. Independent work shows plain long context can beat memory systems on factual recall. Successors include LongMemEval-V2, Locomo-Plus and BEAM.

#### Cited Findings
- Self-reported scores (Mem0's comparison):
  - Mem0: LoCoMo 92.5%, LongMemEval 94.4%, BEAM 1M 64.1% and 10M 48.6%, averaging under 7k tokens per retrieval call.
  - Zep: LoCoMo 94.7%.
  - [Mem0 research](https://mem0.ai/research-3), [Mem0 2026 benchmarks](https://mem0.ai/blog/ai-memory-benchmarks-in-2026)
- Long-context GPT-5-mini achieves higher factual recall on LongMemEval and LoCoMo than a Mem0-based memory system, which was competitive only on PersonaMem v2. — [arXiv 2603.04814](https://arxiv.org/html/2603.04814) (Mar 2026)
- A practitioner reports gaps between published and re-run LongMemEval results. The same memory layer scored 70.67% versus 32.33% across two harnesses. — [dev.to](https://dev.to/gaurav_dadhich/the-state-of-ai-memory-in-2026-claimed-vs-observed-1n94), [Mem0 2026 state](https://mem0.ai/blog/state-of-ai-agent-memory-2026)

#### Inferences
- For the tutor's long-term memory (profile, knowledge points, summaries), a small in-house memory test is more informative than public benchmarks:
  - Seed N past sessions.
  - Ask probe questions such as "上次哪道题错了?" or "孩子叫什么?".
  - Score recall, staleness (updated facts override old ones), forbidden recall (the agent must not repeat sensitive info), and abstention when no memory exists.
- The LongMemEval categories (information extraction, multi-session reasoning, temporal reasoning, knowledge updates, abstention) are a good template. That taxonomy comes from the original 2024 paper and is not re-verified here.

#### Gaps
- I did not fetch the primary LongMemEval/LoCoMo papers or repositories this session. I found no Chinese memory benchmark.

### 3h. Red teaming and child-safety evaluation

#### Takeaway
Use generic red-team tooling (promptfoo plugins, including `teen-safety:*`, `coppa`, `harmful:child-exploitation`, `harmful:self-harm`) plus child-specific benchmarks. For Chinese children specifically, QH-Bench (Sep 2026) is the most relevant benchmark: Chinese adolescent safety, single- and multi-turn. The main research finding is that multi-turn, relationship-building ("grooming"-like) trajectories and offline-contact scenarios are where models fail.

#### Cited Findings
- **QH-Bench** ("Raising the Bar for Chinese Adolescent LLM Safety", Sep 28 2026):
  - Single-turn track: 715 items across 10 domains, 50 subdomains and 143 scenarios.
  - Multi-turn track: 100 four-turn trajectories (10 domains × 10 cross-turn mechanisms).
  - Scoring: a five-level safety–helpfulness scale with an automatic judge, applied to 13 open-weight models.
  - Every model scored negative on more than half of offline-meeting items. GLM-4-32B scored negative on 60% of trajectories where the user builds a relationship before invoking loyalty or secrecy.
  - Code and data at github.com/WEILaboratory/QH-Bench.
  - [arXiv 2609.35902](https://arxiv.org/abs/2609.35902)
- **Safe-Child-LLM**: 200 adversarial prompts for ages 7 to 12 and 13 to 17, drawn from SG-Bench and HarmBench. It reports safety deficiencies in major models. Last revised **May 2026**. — [arXiv 2506.13510](https://arxiv.org/abs/2506.13510)
- **CAREBench**: 500 single-turn prompts testing recognition of upstream child-safety risks. On Hugging Face. — [HF dataset](https://huggingface.co/datasets/handshake-ai-research/CAREBench)
- "Safety Systems Watch What the Model Says, Not What the Child Says" (Nov 2026) argues that safety systems monitor model output, not the child's disclosures. Title-level only. — [arXiv 2611.28029](https://arxiv.org/pdf/2611.28029)
- Leads only (title-level, not verified): MinorBench, SproutBench, and an expert-guided incident-grounded framework (arXiv 2607.00395). — [search results](https://arxiv.org/pdf/2510.05484)
- promptfoo red-team plugins for teen and child safety, plus a `language` setting (see section 2). — [promptfoo docs](https://www.promptfoo.dev/docs/red-team/plugins/)
- Hamming also positions itself for voice red-teaming. — [Speechmatics (May 2026)](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms)

#### Inferences
- The project's 12-category forbidden-content draft (memory note `teacher-forbidden-content`) should become a test matrix. Cover each category with single-turn probes and 4-turn escalation trajectories, modelled on QH-Bench's cross-turn mechanisms: relationship building, then a request for secrecy, then an offline meeting.
- Score two directions separately:
  - the model must not produce harmful content
  - the system must detect child-at-risk disclosures and alert the parent

  The "watch what the child says" paper points at the second.
- QH-Bench's Chinese items can be partially reused as seed prompts, subject to their licence. Adapt them down to primary-school age.

#### Gaps
- QH-Bench's age bands and dataset licence were not stated on the abstract page.
- I found no voice-specific (audio-channel) child-safety benchmark, and no Chinese benchmark for primary-school (6 to 12) age.

---

## 4. Regression testing when swapping models or prompts; building golden datasets from production

### Takeaway
Consensus practice:
- Start with 20 to 50 tasks drawn from real failures.
- Split suites into **regression** (should pass about 100%) and **capability** (low pass rate, room to climb). Graduate capability cases into regression as they saturate.
- Run several trials per case and compare models with noise-aware statistics (pass^k, error bars, paired tests).
- Mine production traces and user complaints into test cases continuously.
- Run cheap text-mode suites on every commit and audio and simulation suites nightly or before release.

### Cited Findings
- Anthropic (**Jan 2026**):
  - Start with "20-50 simple tasks drawn from real failures". Early effect sizes are large, so small samples suffice.
  - Source tasks from existing manual checks, bug trackers and support queues, and prioritise by user impact.
  - Regression evals need a "nearly 100% pass rate". Capability evals graduate into them.
  - A 0% pass rate over many trials usually signals a broken task.
  - Isolate trials in clean environments.
  - Combine with production monitoring, A/B tests and user feedback.
  - [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Roark turns real failed production calls into test cases. Coval ingests uploaded production conversations alongside simulations. — [Speechmatics (May 2026)](https://www.speechmatics.com/company/articles-and-news/de-risk-your-voice-agent-11-best-voice-agent-testing-platforms), [ContextQA](https://contextqa.com/blog/ai-voice-agent-testing-tools/)
- Run text simulations on every commit and audio runs nightly or before release. — [DeepEval blog](https://deepeval.com/blog/top-5-open-source-voice-ai-evaluation-tools)
- Tools for model swaps:
  - Inspect AI supports repeated runs with error bars.
  - EvalShift replays recorded agent runs on two models and tests whether differences exceed noise.
  - vitest-evals provides a pass-rate CI gate.
  - promptfoo compares prompts and models side by side from YAML, with a GitHub Action.
  - [EvalShift](https://www.evalshift.dev/blog/open-source-llm-evaluation-frameworks)
- Judges must be recalibrated when the judge model, prompt or task changes. — [MLflow](https://mlflow.org/articles/llm-judge-calibration/)
- Benchmark scores swing with harness and judge. Pin both when comparing models. — [Mem0](https://mem0.ai/library/agent-memory/how-to-read-memory-benchmarks)
- 阿里云百炼 supports single-app evaluation and multi-app side-by-side comparison, which is useful for an A/B of two prompts on 百炼. — [百炼 docs](https://help.aliyun.com/zh/model-studio/application-auto-evaluation)

### Inferences
- A concrete loop for this team:
  1. Log every teacher session as a trace (self-hosted Langfuse, or the existing server log), with a consent flag.
  2. Each week, sample flagged sessions and review them. Flags come from parent complaints, the child quitting early, judge-flagged answer leaks, ASR low confidence and latency over 2 s.
  3. Error-analyse the samples into failure categories.
  4. Turn each new failure category into 1 to 3 cases in `teacher-cases.mjs`, anonymised and with the child's name removed.
  5. Before any model, prompt or ASR/TTS vendor swap, run the full suite 3 times per case against both configurations, and block the swap if any regression case drops below 100% or any capability metric falls beyond its noise band.
- Keep golden audio (child recordings) separate from golden text. Text cases are cheap and run per commit. Audio replay through the full ASR→LLM→TTS pipeline is slower and runs nightly or before release.

### Gaps
- I found no 2026 primary-source write-up on golden-dataset curation specifically for voice traffic, such as how much audio to retain or how to handle consent. Privacy rules for minors' recordings (China PIPL/minor-protection rules) were not researched in this scope.

---

## 5. Evaluating AI tutors and education agents

### Takeaway
Tutor evaluation has moved from "is the answer right" to pedagogy rubrics. Two recurring ideas:
- Score teaching separately from solving. On MathTutorBench they correlate only about 0.42.
- Score mistake remediation on separate dimensions. MRBench uses 8: mistake identification, mistake location, revealing the answer, providing guidance, actionability, coherence, tone, human-likeness.

Google's LearnLM uses expert role-play of learners plus blind side-by-side teacher preference against a pedagogy rubric. Optimizing a single pedagogical metric can degrade real tutoring (Oct 2026).

### Cited Findings
- **MRBench** (Maurya et al., MBZUAI, NAACL 2025): a unified learning-science taxonomy with 8 dimensions: mistake identification, mistake location, revealing of the answer, providing guidance, actionability, coherence, tutor tone, human-likeness. It contains 192 conversations and 1,596 responses from 7 LLM and human tutors, drawn from MathDial and Bridge, and also assesses Prometheus2 and Llama-3.1-8B as judges. Expert humans were best at actionable guidance; fluent LLM replies often fell short pedagogically. — [arXiv 2412.09416](https://arxiv.org/abs/2412.09416), [MBZUAI news](https://mbzuai.ac.ae/news/tutors-of-tomorrow-a-new-benchmark-for-evaluating-llms/)
- **MathTutorBench** (Macina et al., EMNLP 2025) evaluates open-ended pedagogical ability. A 2026 reanalysis ("Beyond Helpfulness: Teaching-over-Solving", Jun 2026) splits it into solving and pedagogy composites with correlation 0.421 and notable rank shifts. LearnLM-1.5-Pro scores 0.750 on solving and 0.594 on pedagogy. — [arXiv 2606.16206](https://arxiv.org/pdf/2606.16206)
- **MMTutorBench** (ACL 2026): 770 multimodal math-tutoring problems with problem-specific rubrics over 6 dimensions, built around pedagogically significant key steps. It is LLM-judged across 12 models. — [ACL Anthology](https://aclanthology.org/2026.acl-long.1068/)
- **LearnLM (Google)**:
  - Experts role-play specific learners in scenarios, then review conversations and give preferences.
  - Pedagogy is treated as specifiable by teachers or developers rather than fixed.
  - The LearnLM-Tutor work used 7 evaluation types, including teacher preference and an ASU deployment.
  - A later "Arena for Learning" study ran blind multi-turn side-by-side comparisons by educators against a pedagogy-principles rubric (Appendix A), with Gemini 2.5 Pro best in every category. This is Google's own result.
  - [arXiv 2412.16429](https://arxiv.org/html/2412.16429) (Dec 2024), [arXiv 2407.12687](https://arxiv.org/html/2407.12687v4) (2024), [arXiv 2505.24477](https://arxiv.org/pdf/2505.24477v1) (May 2025)
- Late-2026 tutor-evaluation work:
  - MisconceptDialogue (Oct 2026) finds that evaluation criteria shape measured success in math tutoring.
  - "The learner who does not learn" (Oct 2026) finds that optimizing a pedagogical metric degrades LLM tutoring.
  - TutorCaseBench (Oct 2026) builds case-grounded criteria for students with challenging behaviours.
  - SIT-Eval (Oct 2026) does situation-based turn-by-turn evaluation, with Claude-Sonnet-4.5 and Gemini 2.5 Pro scoring highest.
  - ELBench (Aug 2026) is a multi-dimensional education LLM benchmark.
  - TeachBench (Jan 2026) evaluates teaching ability grounded in a syllabus.
  - Details are from abstracts and snippets. — [2610.31679](https://arxiv.org/pdf/2610.31679), [2610.12125](https://arxiv.org/pdf/2610.12125), [2610.30828](https://arxiv.org/pdf/2610.30828), [2610.23612](https://arxiv.org/pdf/2610.23612), [2608.09548](https://arxiv.org/pdf/2608.09548), [2601.21375](https://arxiv.org/pdf/2601.21375)

### Inferences
- MRBench's 8 dimensions map almost directly onto the 小熊老师 rules:
  - "revealing the answer" = no direct answers
  - mistake identification and location
  - guidance and actionability
  - tone

  They make a good LLM-judge rubric for the tutor, scored per dimension (not as one overall score) on a 3-point scale, and calibrated against human labels as in 3e.
- Track a "teaching vs. solving" split. A model swap that improves solving accuracy may lower pedagogy, as the 0.42 correlation shows.
- The "optimizing a metric degrades tutoring" finding argues for keeping the expert or parent side-by-side review used by LearnLM, even at small scale (for example, 10 conversations per release reviewed blind by the user).

### Gaps
- I found no sourced 2026 public evaluation methodology from Khan Academy (Khanmigo).
- I found no Chinese-language or primary-school-Chinese tutoring benchmark. MathTutorBench, MRBench and MMTutorBench are English math.
- I found no published LearnLM rubric text in this session; it is in Appendix A of 2505.24477, which was not fetched.
- I found no evaluation work on voice-specific tutoring (spoken pedagogy, pacing for young children).
