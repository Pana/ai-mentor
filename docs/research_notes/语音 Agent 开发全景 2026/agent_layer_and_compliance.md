# Agent layer of personal AI assistants and mainland China compliance for a children's AI voice tutor (as of 2026-12-10)

Scope: (a) memory, tools/protocols and guardrails for personal agents; (b) Chinese rules for an AI voice tutor/companion for children aged 7–9 (grade 2–3), with parent and child apps, long-term learning memory and voiceprint. Items dated before June 2026 are marked with their date. Research budget was limited (about 18 searches/fetches), so many claims rest on secondary sources; this is flagged where it matters.

## 1. Memory for personal agents: approaches, tools, what to store, privacy

### Takeaway
No memory framework clearly wins: Mem0 is the usual general-purpose fact store, Zep/Graphiti handle facts that change over time, Letta lets the agent manage its own memory, and LangMem fits LangGraph stacks. The big consumer assistants (ChatGPT, Claude) have moved to background-curated memory that users can inspect and delete. Benchmark numbers are disputed and mostly come from vendors.

### Cited Findings
- Comparison sites agree on a rough division of labor. Mem0 is a scoped memory API for adding personalization to an existing app, and it "leaves consent, retention, and rollback to you". Zep/Graphiti store entities and edges with explicit time bounds, so an agent can reconstruct what was true at a past point. Letta (formerly MemGPT) makes the agent manage its own memory, at the cost of more tokens and less predictable behavior. LangMem is the default for LangGraph/LangChain teams, and its distinctive feature is procedural memory, where the agent revises its own prompt. — [Atlan 2026](https://atlan.com/know/best-ai-agent-memory-frameworks-2026/); [ML Digest](https://ml-digest.com/which-agent-memory-system-should-you-choose-mem0-langmem-zep-letta-graphiti-supermemory-qdrant/); [AgentMarketCap, 2026-04-10](https://agentmarketcap.ai/blog/2026/04/10/agent-memory-vendor-landscape-2026-letta-zep-mem0-langmem)
- Benchmarks are contested. One individual's single-conversation LoCoMo test (419 turns, Sept 2026) scored Letta 52.2%, Mem0 50.0%, LangMem 45.7% and Zep 37.0%. Zep's headline LongMemEval-style score was reportedly revised from 65.99% to 58.44% in a dispute with Mem0 over which categories to exclude. — [Agent Memory in 2026 (individual blog)](https://maidul-haque.vercel.app/blog/agent-memory-architectures-2026/); [niteagent comparison](https://niteagent.com/blog/ai-agent-memory-comparison-2026/) (both low-authority; treat as indicative only)
- Claude: memory reached free users around 2026-03-02 (dated before June 2026). Reports say Claude synthesizes conversations about every 24 h. After an August 2026 update, remembered items appear as individual entries under Settings > Memory. Deleting a conversation also removes memory derived from it, and Incognito chats are excluded. — [Bloomberg, 2026-03-03](https://www.bloomberg.com/news/articles/2026-03-03/anthropic-tries-to-win-users-from-chatgpt-with-memory-feature); [tech-insider comparison](https://tech-insider.org/chatgpt-vs-claude-vs-gemini-memory-2026/) (secondary; details conflict across sources)
- ChatGPT: a background memory-curation feature ("Dreaming") was reported on 2026-06-04. Users can inspect and delete saved items, but deleting a chat does not delete facts remembered from it. — [tech-insider comparison](https://tech-insider.org/chatgpt-vs-claude-vs-gemini-memory-2026/); [Notebookcheck](https://www.notebookcheck.net/AI-that-remembers-ChatGPT-Gemini-and-Claude-compared.1336513.0.html) (not verified against OpenAI docs)
- Doubao: the only verified item is that Doubao Work added one-click import of "working memory", skills, connectors, projects and chat history from ChatGPT and Claude Code (announced 2026-10-14). This shows memory treated as portable user data, but says nothing about how Doubao's consumer memory works inside. — [Pandaily](https://pandaily.com/doubao-work-data-import-sync-chatgpt-claude-code-trae-work-skills-memory-history)
- Privacy angle in Chinese regulation: the anthropomorphic-interaction rules (effective 2026-07-15) bar sharing user interaction data with third parties without consent or legal basis. They also bar using sensitive personal information in interaction data for training without separate consent, and require users to be able to copy or delete their chat history (Art. 16). — [办法全文 via 中国互联网法务网](https://www.elawcn.com/rule/2026/0630/1859.html)

### Inferences
- For a children's tutor, the safest pattern is a typed, curated store that parents can see: a learning profile, knowledge-point mastery and session summaries. That is closer to Mem0 or a custom table than to free-form agent-written memory like Letta's, because (i) parents need to see and delete it (in line with Art. 16 copy/delete and PIPL guardian rights), (ii) every write is auditable for the yearly minors' PI audit (section 4), and (iii) it avoids the "deleted chat but memory remains" problem reported for ChatGPT. Claude's design, where deleting a conversation also deletes the memory derived from it, is the better model to copy.
- Graphiti-style time-bounded facts suit learning state ("could not carry in addition on 2026-11-02, mastered by 2026-11-20"), but a simple dated record per knowledge point gets most of the value without a graph DB.
- Don't store voiceprint embeddings, raw audio or emotional or family details in general memory. Keep the voiceprint separate (it is biometric data; see section 4) and keep only learning-relevant facts in memory.

### Gaps
- No primary OpenAI or Anthropic documentation was fetched; memory dates and feature names come from secondary sources that conflict.
- Doubao consumer-app memory design (豆包 记忆) and 豆包爱学 memory: no reliable source found.
- No independent (non-vendor) benchmark of Mem0, Zep, Letta and LangMem on Chinese-language or child-dialogue data found.

## 2. Tools and protocols: MCP, A2A, function calling for low-latency voice, agent frameworks (incl. China)

### Takeaway
The current MCP spec is 2026-07-28. It makes the protocol core stateless and moves tasks into an extension. The spec blog reports close to 500 M SDK downloads a month. For voice, the pattern teams have settled on is a short spoken preamble before a tool call plus async/background tools that voice progress updates. In China, Coze/扣子 and Dify dominate low-code agent building, and Alibaba's AgentScope is the code-level framework with native A2A support.

### Cited Findings
- MCP 2026-07-28 (final, published 2026-07-28; release candidate reportedly 2026-05-21; previous stable 2025-11-25):
  - The `initialize` handshake and `Mcp-Session-Id` are retired; each request carries its own protocol version, client identity and capabilities, and an optional `server/discover` call exists.
  - Multi Round-Trip Requests (`resultType: "input_required"`) replace held-open streams for elicitation and sampling.
  - Streamable HTTP requests must send `Mcp-Method` and `Mcp-Name` headers.
  - List results are cacheable (`ttlMs`, `cacheScope`).
  - Authorization is hardened (RFC 9207 issuer validation) and moves from Dynamic Client Registration to Client ID Metadata Documents.
  - Tasks move to the `io.modelcontextprotocol/tasks` extension.
  - Roots, Sampling, Logging and the legacy HTTP+SSE transport are deprecated, each with at least 12 months of support.
  - Adoption: Tier 1 SDKs see "close to half-a-billion downloads a month", and the TypeScript and Python SDKs have each passed 1 B total downloads.
  - Stewardship: MCP is "a Series of LF Projects, LLC" (Linux Foundation).
  — [MCP blog: The 2026-07-28 Specification](https://blog.modelcontextprotocol.io/posts/2026-07-28/); [Wikipedia: MCP](https://en.wikipedia.org/wiki/Model_Context_Protocol); [AAIF blog on 2026 changes](https://aaif.io/blog/mcp-2026-changes-the-rules)
- A2A (Google-originated agent-to-agent protocol): one Chinese survey says Microsoft Agent Framework, Google ADK and AgentScope support it natively, and LangGraph and CrewAI support it partly through community plugins. Alibaba documents AgentScope plus A2A plus Nacos for agent discovery. — [CSDN framework survey 2026](https://adg.csdn.net/6a39ddbf662f9a54cb82df4a.html); [阿里云开发者社区: AgentScope + A2A + Nacos](https://developer.aliyun.com/article/1709287)
- Chinese platforms: Coze/扣子 is seen as an early, low-barrier platform with many domestic plugins, built mainly around ByteDance models with limited multi-agent support; Coze 2.0 added "Agent Skills". Dify is open source and strong on RAG/knowledge bases but mostly workflow orchestration. AgentScope is Alibaba's open-source code framework. — [阿里云开发者社区: 2026 智能体开发平台优缺点](https://developer.aliyun.com/article/1735905); [阿里云开发者社区 on AgentScope](https://developer.aliyun.com/article/1705444) (community articles, not official docs)
- Alibaba's AI Guardrails plug into Bailian models and agents, Dify agents, AI Gateway, WAF and an OpenClaw plugin, which suggests Dify and Bailian agents are mainstream deployment targets in China. — [阿里云 AI 安全护栏产品概述](https://help.aliyun.com/zh/document_detail/2573826.html)
- Voice tool-calling latency patterns:
  - The common approach is an inline pre-tool preamble that the LLM emits because the system prompt tells it to (OpenAI Realtime prompting guide, LiveKit, Vapi). — [Stream blog: speculative tool calling](https://getstream.io/blog/speculative-tool-calling-voice/)
  - LiveKit async tools shipped in livekit-agents 1.6.0. Calling `ctx.update()` inside a tool has the agent voice a progress message while the tool keeps running. — [LiveKit blog: async tools](https://livekit.com/blog/async-tools-voice-agents)
  - Pre-tool speech can make the agent say things twice. — [LiveKit community thread](https://community.livekit.io/t/we-need-to-talk-about-pre-tool-call-speech/1152)
  - Gemini often skips the spoken preamble, so prompt-only fillers are unreliable. — [Google AI dev forum](https://discuss.ai.google.dev/t/anybody-succeeding-in-making-gemini-say-something-before-calling-functions/169087)
  - Deepgram makes the filler a callable function (`agent_filler`) and recommends a timeout on slow lookups. — [Deepgram](https://deepgram.com/learn/voice-agent-function-calling-real-time-data-lookup)
  - Silence during tool calls is missed by end-to-end latency metrics, so measure those gaps separately. — [Retell](https://www.retellai.com/blog/ai-voice-agent-silent-during-tool-calls)
  - Academic background on asynchronous tool use for real-time agents. — [arXiv 2410.21620](https://arxiv.org/html/2410.21620v1) (2024)

### Inferences
- For a child-facing voice tutor, a filler generated by your own code (a canned TTS clip such as "让我看看…", played as soon as a tool call starts) is more predictable than relying on the model to speak a preamble, especially with Chinese LLMs whose behavior here is undocumented. That avoids both silence and double speech.
- MCP's stateless 2026-07-28 core makes it simpler to expose internal tools (homework list, knowledge-point lookup, parent notification) as MCP servers behind an ordinary HTTP gateway. For a single-product app, though, plain function calling inside your own server is enough; MCP pays off only if third-party clients or agents need access.
- Using Coze or Dify for the core tutor loop would put children's data on a third-party platform. That adds a data processor to disclose to parents and to cover in the PI audit. A self-hosted orchestrator (custom code, or AgentScope/Dify self-hosted) keeps the data boundary simpler.

### Gaps
- No primary docs fetched for OpenAI Agents SDK, Claude Agent SDK, LangGraph, Mastra, Google ADK or Qwen-Agent; their current versions and features are unverified here.
- No usage-share data on which frameworks Chinese companies actually run in production.
- A2A's current spec version and governance were not verified.

## 3. Guardrails: input/output safety, Chinese moderation APIs, child-safety detection and escalation to parents

### Takeaway
Alibaba Cloud's AI Guardrails (formerly 内容安全) is the most fully documented Chinese option. It covers multimodal moderation plus prompt-attack, sensitive-data, hallucination and AIGC-detection checks, and has an education-content scenario but no dedicated child-safety product. Under the anthropomorphic-interaction rules, contacting the guardian on self-harm signals is now a legal duty for covered services, not just good practice.

### Cited Findings
- Alibaba Cloud AI Guardrails covers text, image, audio, video and documents, and detects content risk, prompt attacks, sensitive data, model hallucination and AI-generated content. Access is via API, AI Gateway, WAF, Bailian models and agents, Dify agents or an OpenClaw plugin. Custom LLM-based review agents are supported. Listed scenarios include reviewing course content and homework submissions "符合教育监管要求", but no child-specific product. — [阿里云 AI 安全护栏产品概述](https://help.aliyun.com/zh/document_detail/2573826.html); [面向大语言模型的文本审核PLUS](https://help.aliyun.com/zh/document_detail/2671445.html); [阿里云产品页](https://www.aliyun.com/product/lvwang)
- NetEase Yidun (网易易盾) is positioned for end-to-end AIGC governance: AIGC detection, LLM input/output safety and multimodal moderation. One K12 education case reportedly raised identification accuracy from 88% to 98.5% and risk recall precision from 80% to 99.3%. — [Sohu 2026 platform comparison](https://www.sohu.com/a/1067806922_121978013) (third-party, marketing-flavored; verify with your own POC)
- Volcano Engine (火山引擎) appears only as a candidate vendor in that comparison; no specific LLM-guardrail documentation was found. — [Sohu 2026 platform comparison](https://www.sohu.com/a/1067806922_121978013)
- Legal duties that shape guardrail design (anthropomorphic-interaction rules, effective 2026-07-15):
  - Art. 8(2) bans content that encourages, glorifies or hints at self-harm or suicide.
  - Art. 8(4) bans content that could lead minors to imitate unsafe behavior, reach extreme emotional states or pick up bad habits.
  - Art. 8(5) bans excessive catering to users and inducing emotional dependence.
  - Art. 13: on extreme emotion, generate soothing content and encourage help-seeking; on explicit self-harm or suicide intent (or major property loss), intervene and promptly contact the guardian or emergency contact.
  - Art. 24: on serious risk, restrict or suspend service and keep records.
  — [办法全文](https://www.elawcn.com/rule/2026/0630/1859.html)
- Guardian-facing functions required for covered services (Art. 14): guardians can receive risk alerts, view usage summaries, block specific characters and limit spending. Age and guardian or emergency-contact details must be collected at registration (Art. 12). — [办法全文](https://www.elawcn.com/rule/2026/0630/1859.html)

### Inferences
- Layered design for the tutor:
  1. ASR text goes to a Chinese moderation API (input) with a child-tuned custom label set.
  2. LLM output passes an output check before TTS. Streaming TTS needs sentence-level checks, which adds latency; budget for it.
  3. A separate classifier (or the moderation vendor's custom agent) flags self-harm, abuse, family violence and dangerous imitation, then triggers soothing scripted speech plus an immediate parent-app push.
  This maps directly onto Art. 13 and Art. 14 and onto the 12-category forbidden-content draft the team already has.
- Prompt injection is a lower risk for a voice-only child app than for a browsing agent. It still matters for homework photos (text in images) and for any OCR'd page content fed to the LLM, so treat OCR text as data, not instructions.
- A parent push needs working push infrastructure. Per project memory, iOS push waits on a paid Apple developer account, so in-app polling or the Android path may be the interim channel. Note this as a compliance dependency.

### Gaps
- No primary docs found for Volcano Engine's LLM safety product or Yidun's child-specific labels.
- No public pricing or latency figures for streaming output moderation found.
- No industry standard for "child-at-risk" escalation thresholds in China found.

## 4. China regulation relevant to a children's AI voice tutor

### Takeaway
Small apps that call an already-filed (已备案) model through an API go through local CAC registration (登记), not full filing (备案): as of 2026-10-31 there were 1,245 filed services and 955 registered ones. The anthropomorphic-interaction rules (CAC Order No. 21, published 2026-04-10, effective 2026-07-15) are the most important new rule if the tutor offers sustained emotional interaction. They require a minors' mode, guardian consent under 14, guardian alerts, 2-hour reminders, crisis escalation to guardians and a security assessment at launch. A State Council draft (2026-09-18) would require AI services that may affect minors' cognition to be offered through a minors' mode for under-16s.

### Cited Findings

**生成式人工智能服务 备案/登记 (Interim Measures for Generative AI Services, in force since 2023-08-15)**
- Running totals: 796 filed and 481 registered as of 2026-02-28; 988/598 as of 2026-06-30; 1,112/731 as of 2026-08-31; 1,245/955 as of 2026-10-31.
- Apps or features that call a filed model's capabilities through an API or similar means are registered by the provincial or local CAC rather than filed nationally.
- Provinces publish their own registration lists; Jiangsu, for example, had 117 registered as of 2026-10-12.
— [CAC 公告 2026年9–10月](https://www.cac.gov.cn/2026-11/20/c_1796918603542950.htm); [CAC 公告 2026年1–2月](https://www.cac.gov.cn/2026-03/17/c_1775482074695536.htm); [Sina 2026年5–6月](https://finance.sina.com.cn/roll/2026-07-10/doc-inihinfw3810936.shtml); [江苏 登记公告 2026-10-12](https://www.jswx.gov.cn/fwhd/tzgg/202610/t20261013_1364436.shtml)
- Showing the source model has become a hard requirement for filed and registered services ("来源公示成硬要求"). — [极欧互联 (secondary)](https://www.jiougeo.com/news/239)

**《人工智能拟人化互动服务管理暂行办法》 (verified: CAC + NDRC + MIIT + MPS + SAMR, Order No. 21; adopted 2026-02-02, published 2026-04-10, effective 2026-07-15 per Art. 32)**
- Scope (Art. 2): AI providing "持续性的情感互动服务" that simulates a natural person's personality, thinking and communication style. Customer service, knowledge Q&A, work assistants, **learning** and research services are excluded only if they involve no sustained emotional interaction.
- Minors:
  - Art. 12: collect age and guardian or emergency-contact details at registration.
  - Art. 14: no virtual relatives or partners for minors. Guardian consent for other services to users under 14. Minors' mode with periodic reality reminders and time limits. Guardians can get risk alerts, see usage summaries, block characters and limit spending. Identified minors are switched to minors' mode, with an appeal channel.
  - Art. 17: guardian consent for processing PI of users under 14, plus compliance audits.
- Other duties:
  - Art. 18: remind users after more than 2 h of continuous use; show prominent AI-generated reminders when signs of over-dependence appear; disclose that the user is talking to an AI, not a person; meet AIGC labeling obligations.
  - Art. 13: crisis intervention, including contacting the guardian.
  - Art. 16: data-sharing and training limits; copy/delete of chat history.
- Security assessment (Art. 22): required at launch or when adding related features, on major tech changes, at 1 M registered users or 100 k MAU, and in other listed cases. The report goes to the provincial CAC, which reviews annually (Art. 27). Assessment covers minor and elderly protections, crisis response and more (Art. 23).
- Art. 26: algorithm filing (算法备案) under the algorithm-recommendation rules, with annual verification.
— [办法全文及答记者问 (中国互联网法务网)](https://www.elawcn.com/rule/2026/0630/1859.html); [上海交大伦理委员会转载](https://irb.sjtu.edu.cn/info/1038/2721.htm); [新浪财经 2026-04-10](https://finance.sina.com.cn/jjxw/2026-04-10/doc-inhtztiu0109520.shtml); [武汉网信 转载 2026-08](http://www.whwx.gov.cn/zcfg/bmgz/202608/t20260806_2830514.shtml)

**State Council draft 《国务院关于保障未成年人健康安全使用网络的规定（征求意见稿）》 (CAC, released 2026-09-18; comments due 2026-10-17; NOT in force)**
- 25 articles. Providers serving users under 16 must deliver online audio/video, games, social and "可能影响未成年人认知的人工智能服务" through a minors' mode.
- Bans stranger social networking, virtual relatives or partners and addiction-inducing services for minors.
- Requires minor-identification capability.
- Art. 10: smart-terminal makers must ship a minors' mode with one-tap switching, exit verification, anti-circumvention and time, function and content controls.
- Art. 12: device minors' mode becomes part of telecom network-access testing.
— [21经济网](https://www.21jingji.com/article/20260918/herald/35a1e302a165fd47d2c9e4b132933a1b.html); [财新 2026-09-18](https://companies.caixin.com/2026-09-18/102486317.html); [经济观察网](http://www.eeo.com.cn/2026/0918/1041638.shtml); [China Law Translate](https://www.chinalawtranslate.com/kids-online-health/)

**《未成年人网络保护条例》 (in force since 2024-01-01) and the minors' PI compliance audit**
- Art. 37: PI handlers must audit their processing of minors' PI every year (themselves or through a professional body) and report to the CAC and other authorities. This covers everyone under 18, not just under-14s, and lawyers note there is no volume threshold.
- The 《个人信息保护合规审计管理办法》 (CAC, 2025-02-14; dated before June 2026) sets audit frequency by data volume (e.g. at least every 2 years above 10 M people), but the yearly minors' audit applies separately.
- A CAC notice reportedly required the first minors' PI audit report by end of January 2026.
— [安全内参 (袁立志 文璐玺)](https://www.secrss.com/articles/89564); [CAC 令 2025-02-14](https://www.cac.gov.cn/2025-02/14/c_1741233507681519.htm); [汉坤 PDF 2026-01](https://hankunlaw.com/upload/portal/20260112/7a68d9c01459c7de2d21ae9ce6b6a7d9.pdf); [安全内参](https://www.secrss.com/articles/86754)

**《人工智能生成合成内容标识办法》 (CAC + MIIT + MPS + NRTA, published 2025-03-14, effective 2025-09-01; dated before June 2026)**
- Explicit labels may be text, **sound** or graphics that users can clearly perceive; implicit labels (metadata) are also required.
- The mandatory national standard 《网络安全技术 人工智能生成合成内容标识方法》 took effect on the same date.
- Removing or tampering with labels is banned.
— [CAC 2025-03-14](https://www.cac.gov.cn/2025-03/14/c_1743654685899683.htm); [新华网](https://www.news.cn/politics/20250314/b7a24028f2924b7681e6ed1bfbd8fade/c.html); [新华网 2025-09-09](https://www.xinhuanet.com/tech/20250909/fb164c6d092146aa8e13ddc283fe416a/c.html)

**Ministry of Education**
- 《中小学生成式人工智能使用指南（2025年版）》 (MOE Basic Education Teaching Steering Committee, 2025-05; dated before June 2026):
  - Primary-school students should not use open-ended content-generation functions on their own; teachers may use them in class.
  - Students must not copy AI output as homework or exam answers.
  - Teachers must not use AI as a substitute teacher, and must not enter personal data or exam items into AI tools.
  - Schools need an admission (准入) mechanism for AI tools.
  — [澎湃](https://m.thepaper.cn/newsDetail_forward_30802716); [CERNET 全文](https://www.cernet.edu.cn/edu/jiao_yu_bu/202505/t20250513_2667992.shtml); [答记者问](https://www.edu.cn/xxh/focus/zc/202505/t20250513_2667996.shtml)
- No 2026 MOE update to this guide was found.

### Inferences
- **Filing path:** if the tutor calls an already-filed model (e.g. Doubao, Qwen or DeepSeek APIs), the realistic path is local CAC registration (登记) in the operator's province, not national filing. It must show the source model's filing number in the app. National filing applies only if the team trains or fine-tunes and serves its own model.
- **Does the anthropomorphic-interaction 办法 apply?** It depends on design. A named, persona-driven 小熊老师 with long-term memory, warmth and ongoing chat is close to "sustained emotional interaction"; a strictly task-bound homework helper is arguably excluded under Art. 2's learning carve-out. Given the product vision (a natural voice + camera learning Agent), the prudent assumption is that it applies. That means:
  - age and guardian contact at sign-up;
  - guardian consent (the child is under 14);
  - a minors' mode by default;
  - reality and time reminders (the 2 h rule; a shorter limit is better for 7–9-year-olds);
  - guardian risk alerts and usage summaries in the parent app;
  - crisis escalation to the parent;
  - the bear must never act as a "virtual relative or partner";
  - a security assessment report to the provincial CAC at launch and on major new features;
  - algorithm filing.
- **Voiceprint:** under general PIPL knowledge (not re-fetched this session), biometrics and all PI of under-14s are sensitive PI. That means separate guardian consent, a specific-purpose statement and an impact assessment, plus the yearly minors' PI audit under Art. 37 of the minors' regulation. The voiceprint toggle must default off until a parent consents, and parents must be able to delete it.
- **Labeling:** TTS speech counts as AI-generated audio. An explicit spoken or on-screen "AI" disclosure (e.g. the bear introducing itself as AI) plus implicit metadata on any exported audio satisfies both the labeling rules and Art. 18's AI-identity disclosure.
- **MOE guide:** a grade 2–3 child using an open-ended generative tutor alone runs against the spirit of the 2025 MOE guide (which targets schools, not consumer apps). Framing the product as parent-supervised, curriculum-bound, with no direct answers (already a project rule) aligns with it and matters for any school channel.
- **The pending State Council regulation:** if finalized, "AI services that may affect minors' cognition" for under-16s must be offered through a minors' mode, and iPad/Android tablets will ship a system minors' mode. The app should integrate with those device-level modes.

### Gaps
- PIPL Art. 28/31 text, 《儿童个人信息网络保护规定》 (2019) and the 2024-11 《移动互联网未成年人模式建设指南》 were not fetched this session; cite them from official texts before relying on article numbers.
- Whether the State Council draft was finalized after 2026-10-17: not found (one search only).
- Whether 学习类App 备案 (MOE 2019 教育移动互联网应用程序备案) still applies to consumer apps in 2026: not researched.
- The CAC link reported for an April 2026 minors' audit notice (cac.gov.cn/2026-04/29/…) returned 404 when fetched; its contents are unverified.
- Exact registration (登记) materials and timeline at a provincial CAC: no official checklist found.

## 5. How leading Chinese kids' AI products implement minors' mode, parental consent and content safety

### Takeaway
Public, verifiable details are scarce. What can be confirmed: Zebra (斑马) says its own children's model completed CAC filing in 2025 and adjusts explanations by age band; Qwen publishes a separate children's PI rule (under-14, guardian reads and agrees first); learning tablets from Xueersi and Zuoyebang put parental control at the device and parent-app level. No primary source was found for Youdao or 豆包爱学's minors' mode.

### Cited Findings
- Zebra (斑马) says its in-house children's education model completed CAC filing in 2025 and adjusts explanations by age band (3–5, 6–8, 9–12). This is the company's own claim, and no privacy-policy text was found. — [PingWest](https://www.pingwest.com/a/318590)
- Qwen's 《千问产品儿童个人信息保护规则》 (2024-01-19 version; dated before June 2026) defines a child as under 14 and requires the guardian to read and agree before use. It is a template example for a separate children's PI rule. — [千问 儿童个人信息保护规则](https://terms.alicdn.com/legal-agreement/terms/privacy_kid_protect/20240119161309958/20240119161309958.html)
- Learning tablets (Zuoyebang, Xueersi, iFlytek) advertise parental controls by time slot, app and download, multi-account switching, entertainment-app blocking and learning reports through a parent app. — [Sohu 2026 学习机榜单](https://www.sohu.com/a/1081840500_122645060); [cnblogs 2026 AI学习机](https://www.cnblogs.com/bokewang/p/20197308) (promotional sources)
- One article claims Zuoyebang's AI teacher received the top "教育智能体" rating from CAICT (中国信通院); no official source was found. — [Sohu 2026 学习机榜单](https://www.sohu.com/a/1081840500_122645060) (unverified)
- Academic commentary notes there is not yet consensus on whether AI applications need a separate minors' mode. — [央财 PDF](https://cjfx.cufe.edu.cn/__local/6/BC/78/631F822960E5F9A07DFDC9FBE52_2025B93C_14654D.pdf)

### Inferences
- The industry pattern is: (1) a separate children's PI rule with guardian consent before first use; (2) parental controls in a parent app (time, content, reports); (3) a filed model, either in-house (Zebra) or a filed vendor model. The planned parent iPhone/child iPad split and the reward-time controls already match (2). The gaps are a formal children's PI rule, guardian consent records, a crisis-alert path to the parent and yearly PI audit records.

### Gaps
- No primary source found for Youdao (小P老师), 豆包爱学, Xueersi's AI or Zuoyebang's AI-tutor minors' mode, consent flow or moderation vendor. Checking each app's in-app privacy policy and children's rules directly is the next step.
