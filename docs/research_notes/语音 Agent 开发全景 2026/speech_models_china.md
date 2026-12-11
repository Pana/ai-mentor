# Speech models usable in mainland China (ASR, TTS, voiceprint, pronunciation assessment, VAD), as of December 2026, with attention to children's speech

Scope note: this research was done on 2026-12-10 with about 17 search and fetch calls. Items marked "(prior knowledge, not re-fetched)" are canonical repo or paper links I am confident about but did not re-open in this session. Anything dated before June 2026 is marked with its date. Several vendor dates conflict between sources. Each conflict is flagged where it occurs.

## 1. Commercial ASR/TTS in China: latest versions and what changed June to December 2026

### Takeaway
The biggest change for this project is ByteDance's 豆包语音合成模型 3.0 (SeedTTS 3.0). Volcengine's changelog dates it 2026-11, and press coverage dates the launch 2026-12-01. It has 1000+ voices, 100+ languages, 17 dialects and 80+ bracketed audio tags, at roughly 0.14 RMB per 1,000 characters. Volcengine's ASR is still 2.0 (2025-12), which is multimodal and uses image context. Alibaba moved its flagship ASR to qwen-audio-3.0/3.1-asr-flash (3.0 launched 2026-07-31), with streaming variants. iFlytek released Spark-ASR-2.0 (2026-09-23) and the SparkAudio 1.0 speech foundation model (2026-10-22). MiniMax's latest is Speech 2.8 (2026-01). I found no 2026 ASR/TTS launches from Tencent, Baidu or StepFun.

### Cited Findings
**Volcengine / 豆包语音 (ByteDance)**, from the official changelog (产品动态):
- 2026-11: **豆包语音合成模型 3.0**. Expressive TTS with audio tags for fine control of emotion and paralinguistics. It claims "支持 100+ 语种混读和跨语种声音克隆". Also 2026-11: **Doubao-Seed-Realtime 1.0**, a full-duplex real-time audio and video call model that can "see and hear". No latency figure is published. — [Volcengine 产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh)
- 2026-06: **豆包实时语音模型 3.0 (Seeduplex)**, a native end-to-end full-duplex speech model. It claims precise instruction following, interference resistance, dynamic turn-taking, and tool calls during a conversation. Also 2026-06: **豆包音频生成模型 1.0**, which turns one prompt into film-grade audio. — [Volcengine 产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh). Baidu Baike gives 2026-07-20 for the audio generation model, which conflicts with the changelog. — [search summary citing Baidu Baike](https://baike.baidu.com/item/%E8%B1%86%E5%8C%85%C2%B7%E8%AF%AD%E9%9F%B3%E5%90%88%E6%88%90%E6%A8%A1%E5%9E%8B/64418451)
- 2026-04: Seeduplex fully rolled out in the Doubao App. — [chinaz](https://www.chinaz.com/2026/0416/1746883.shtml). Also 2026-04: 豆包机器翻译模型 (32 languages); 2026-03: 豆包音色设计模型 (voice design from text and image); 2026-01: 豆包实时语音模型 2.0. — [Volcengine 产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh)
- Older entries that are still current: **豆包语音识别模型 2.0** (2025-12) uses image and video context ("从听懂文字到看懂场景") and recognizes 13 language classes. **豆包声音复刻模型 2.0** (2025-10) adds dialogue-context-aware cloning and instruction tags. **豆包语音合成模型 2.0** (2025-09) is the user's current TTS. 同声传译大模型 and 语音播客模型 date from 2025-07 or earlier. The changelog has no separate new "流式语音识别" entry in 2026. — [Volcengine 产品动态](https://docs.volcengine.com/docs/doubao-voice/product-dynamics-1?lang=zh); [Tencent Cloud dev news on ASR 2.0](https://cloud.tencent.com/developer/news/3316568); [PingWest](https://www.pingwest.com/a/309636)
- **SeedTTS 3.0 launch details** (press, 2026-12-02):
  - Officially released 2026-12-01, with 1000+ official voices, 100+ languages and 17 Chinese dialects (Cantonese, Shanghainese, Sichuanese, Min Nan, Hakka, Northeastern among them).
  - 80+ square-bracket tags control tone, speed, pitch, pauses and breathing, and produce non-verbal sounds (laughs, sighs, sobs, whispers, shouts).
  - Cloning comes in two forms: 极速复刻 (a few seconds of audio) and 精品复刻 (dedicated training).
  - Price is about US$20 per million characters, about 0.14 RMB per 1k characters.
  - Latency, benchmarks and child or education voices are not mentioned.
  - — [Sohu](https://www.sohu.com/a/1109752643_121885030)

**Alibaba Cloud 百炼 (Model Studio)**
- Current ASR models on the Bailian model page (fetched 2026-12):
  - Streaming: **qwen-audio-3.1-asr-flash-streaming**, **qwen-audio-3.0-asr-flash-streaming**, **qwen-audio-3.1-asr-flash-message** (short utterances, optional polishing), **qwen3-asr-flash-realtime**, **fun-asr-realtime** (snapshot fun-asr-realtime-2026-02-28), fun-asr-flash-8k-realtime (snapshot 2026-01-28), paraformer-realtime-v2 / -8k-v2.
  - File: qwen-audio-3.1-asr-flash (up to 5 min, diarization), *-filetrans variants, qwen3-asr-flash, fun-asr (snapshot fun-asr-flash-2026-06-15), paraformer-v2.
  - The page lists no prices and does not mention children's speech. Hotwords are supported through a separate guide.
  - — [help.aliyun.com ASR model list](https://help.aliyun.com/zh/model-studio/asr-model/)
- **Qwen-Audio-3.0-ASR-Flash**, released 2026-07-31. It focuses on context consistency, industry terms and hotwords, and adds long-audio context memory that reduces homophone errors, plus text polishing. — [10jqka](https://stock.10jqka.com.cn/20260731/c678578978.shtml); [IT之家](https://www.ithome.com/0/984/044.htm)
- **Fun-ASR 1.5** covers 30 languages, with better punctuation and ITN. It is available on ModelScope and through the Bailian API (date not confirmed). — [search summary citing 智东西/ifeng](https://tech.ifeng.com/c/8sU1FFZdDCl)
- fun-asr-realtime-2026-02-28 (released 2026-03-05) is end-to-end. — [Alibaba Cloud "newly released models" (via search snippet; the page timed out on fetch)](https://www.alibabacloud.com/help/en/model-studio/newly-released-models)
- **Qwen3-TTS** (2026-01, open-sourced under Apache-2.0, also on Bailian) streams in every released variant and claims end-to-end latency as low as 97 ms. It supports voice design and cloning in Chinese plus 9 languages. — [Qwen3-TTS GitHub](https://github.com/QwenLM/Qwen3-TTS); [Qwen blog](https://qwen.ai/blog?id=qwen3tts-0115)

**iFlytek 讯飞**
- **Spark-ASR-2.0** (2026-09-23) improves general, complex-acoustic and contextual recognition and output text normalization. It launched first in 讯飞输入法 and is also an API on 讯飞开放平台. — [同花顺](https://news.10jqka.com.cn/20260923/c680212266.shtml)
- **星火语音基座大模型 SparkAudio 1.0** (2026-10-22, 1024 developer festival) was preceded days earlier by Spark-Audio-1.0-Preview. It uses a 0.65B encoder with a 30B MoE, trained on domestic compute. — [CSDN repost of iFlytek release](https://damodev.csdn.net/6adb1ffa49ed150a32d9839c.html); [Sina](https://finance.sina.cn/stock/jdts/2026-10-23/detail-iniweqhr5577204.d.html)
- 超拟人数字人实时生成 (2026-07-30) is backed by the 星火语音大模型, with persona and long-term memory. — [科技日报](https://www.stdaily.com/web/gdxw/2026-07/31/content_556838.html); [新华网](https://www.xinhuanet.com/tech/20260731/b1ad8b1a1e6f4c1ca4d2b1abbec3774d/c.html)
- 超拟人合成 and 一句话声音复刻 upgrades date from 2025-06 (older than June 2026). — [量子位 2025-06](https://www.qbitai.com/2025/06/302797.html)

**MiniMax**
- **Speech 2.8**, officially dated 2026-01-23, adds native tone/interjection tags and high-fidelity cloning. — [MiniMax news](https://www.minimax.io/news/minimax-speech-28). OpenRouter lists Speech-2.8-Turbo and -HD as released 2026-07-16 at US$60 and US$100 per million characters. That is likely the platform listing date, which conflicts with the official date. — [OpenRouter turbo](https://openrouter.ai/zh-CN/minimax/speech-2.8-turbo); [OpenRouter hd](https://openrouter.ai/zh-CN/minimax/speech-2.8-hd)
- **Speech 2.6** (2025-10-30, older) was positioned for voice agents with ultra-low latency. — [MiniMax news](https://www.minimax.io/news/minimax-speech-26)

**Others**
- 智谱 **GLM-ASR-Nano-2512** (open-sourced 2025-12, 1.5B) claims to beat Whisper-v3 on several benchmarks and supports Cantonese. — [search summary, gitcode](https://gitcode.csdn.net/69f410310a2f6a37c5a722ec.html)
- Tencent Cloud, Baidu and StepFun: a targeted search returned no 2026 ASR/TTS launch coverage. — (negative result; see Gaps)

### Inferences
- On TTS 2.0 today, moving to TTS 3.0 is a same-vendor upgrade. The audio tags (laugh, whisper, pause, breathing) suit an encouraging tutor persona. At about 0.14 RMB per 1k characters the cost is small, but 2.0 vs 3.0 pricing and latency should be checked in the console.
- Seeduplex (实时语音 3.0) and Doubao-Seed-Realtime 1.0 are Volcengine's end-to-end alternatives to an ASR→LLM→TTS cascade. For a tutor that needs strict content control (no direct answers, forbidden content), a cascade stays easier to guard.
- Alibaba's qwen-audio-3.x-asr-flash-streaming is the closest commercial alternative or fallback to Volcengine streaming ASR. Qwen3-ASR (same family) has a published Elders&Kids number (section 3).

### Gaps
- No official public pricing found this session for Volcengine streaming ASR 2.0, TTS 2.0 vs 3.0, Alibaba qwen-audio-3.x ASR, iFlytek Spark-ASR-2.0, or Tencent Cloud ASR. The Alibaba "newly released models" page timed out.
- No vendor publishes first-packet latency figures for SeedTTS 3.0, Spark-ASR-2.0 or qwen-audio-3.x in the pages read.
- Tencent Cloud (语音识别 / 语音合成), Baidu (智能云 TTS/ASR) and StepFun (Step-Audio 2, Step-Audio-EditX; 2025 releases in prior knowledge) have no confirmed June–December 2026 launches. A search on each name and product is needed.
- The Volcengine 同声传译 2.0 status in 2026 was not verified.

## 2. Open-source ASR and TTS: latest versions, licenses, streaming, hardware

### Takeaway
For Chinese ASR, the open-source state of the art is FireRedASR2 (FireRedASR2S: ASR, VAD, LID, Punc; Apache-2.0; 2.89% average CER on 4 Mandarin sets). Close behind are Qwen3-ASR 1.7B/0.6B (2026-01, Apache-2.0, streaming through vLLM) and Fun-ASR-Nano-2512 (0.8B, Apache-2.0, 2025-12). On TTS the open leaders for Chinese are Qwen3-TTS (2026-01, Apache-2.0, streaming, 97 ms claimed) and Fun-CosyVoice3-0.5B-2512 (2025-12, bidirectional streaming). IndexTTS2 and others date from 2025. I found no major new open Chinese streaming TTS from the second half of 2026.

### Cited Findings
**ASR**
- **Qwen3-ASR**:
  - Initial release 2026-01-29 (0.6B, 1.7B, plus Qwen3-ForcedAligner-0.6B). Native Transformers support followed on 2026-06-26. License Apache-2.0. Streaming works only through the vLLM backend, with no batching or timestamps.
  - Streaming vs offline WER: 1.7B 3.33 vs 2.69, 0.6B 4.40 vs 3.48. The 0.6B reaches 2000x throughput at concurrency 128.
  - AISHELL-2-test WER: 1.7B 2.71, 0.6B 3.15, Doubao-ASR 2.85, GPT-4o-Transcribe 4.24, Whisper-large-v3 5.06.
  - WenetSpeech net/meeting: 1.7B 4.97/5.88, 0.6B 5.97/6.88.
  - — [Qwen3-ASR GitHub](https://github.com/QwenLM/Qwen3-ASR); [tech report arXiv 2601.21337](https://arxiv.org/html/2601.21337v1)
  - Language ID covers 52 languages and dialects; the forced aligner covers 11 languages. — [tech report](https://arxiv.org/pdf/2601.21337v1)
- **Fun-ASR-Nano-2512** (FunAudioLLM, 2025-12, older):
  - 0.8B, Apache-2.0. Chinese, English and Japanese, including 7 dialects and 26 regional accents. Timestamps and diarization are still TODO.
  - WER, Nano vs closed Fun-ASR 7.7B vs Whisper-large-v3: AISHELL-1 1.80 / 1.22 / 4.72; AISHELL-2 2.75 / 2.39 / 4.68; WenetSpeech Meeting 6.60 / 6.17 / 18.39; WenetSpeech Net 6.01 / 5.46 / 11.89; industrial complex background 14.59 / 11.45 / 32.57; industrial dialect 28.18 / 15.21 / 66.14.
  - — [HF model card](https://huggingface.co/FunAudioLLM/Fun-ASR-Nano-2512/blob/main/README_zh.md)
  - The repo moved under QwenAudio/Fun-ASR (updated 2026-12-08), with native HF Transformers support and FunASR, vLLM and llama.cpp deployment paths. — [QwenAudio/Fun-ASR GitHub](https://github.com/QwenAudio/Fun-ASR); [Fun-ASR tech report arXiv 2509.12508](https://arxiv.org/html/2509.12508v4)
- **FireRedASR2 / FireRedASR2S** (Xiaohongshu FireRed team):
  - An all-in-one system: ASR (Mandarin, 20+ dialects and accents, English, code-switching, singing), FireRedVAD (100+ languages, speech/singing/music), FireRedLID, FireRedPunc. Apache-2.0.
  - Reports 2.89% average CER on 4 public Mandarin sets and 11.55% on 19 dialect/accent sets. It claims to beat Doubao-ASR, Qwen3-ASR-1.7B, Fun-ASR and Fun-ASR-Nano-2512, which score 4.55 average and 15.07 dialect in FireRed's own comparison.
  - AED variant: AISHELL-1 about 0.57, ws-meeting 4.53. TensorRT-LLM acceleration release 2026-02-13.
  - — [FireRedASR2S GitHub](https://github.com/FireRedTeam/FireRedASR2S); [FireRedASR2-AED model card](https://huggingface.co/FireRedTeam/FireRedASR2-AED/resolve/32150b6cebfdf60a23b1bb8019cf759824563f8a/README.md?download=true)
  - A FireRedAudio general audio LLM paper also appeared (arXiv 2608.24168, roughly 2026-08). — [arXiv](https://arxiv.org/pdf/2608.24168)
  - Caution: CERs for the same model differ across reports, depending on split and normalization. For example, an arXiv paper lists Fun-ASR-nano at 1.59/1.81 on AISHELL-1 dev/test. — [arXiv 2604.08003](https://arxiv.org/pdf/2604.08003)
- **SenseVoice-Small** (FunAudioLLM, 2024, older) is a non-autoregressive ASR with emotion and audio-event tags. It is very fast; the repo claims about 70 ms for 10 s of audio. — [SenseVoice GitHub](https://github.com/FunAudioLLM/SenseVoice) (prior knowledge, not re-fetched)
- **Paraformer / FunASR toolkit** (streaming paraformer-zh-streaming, FSMN-VAD, CT-Punc; MIT-licensed toolkit, model license per model card). — [FunASR GitHub](https://github.com/modelscope/FunASR) (prior knowledge, not re-fetched)

**TTS**
- **Qwen3-TTS** (2026-01): Apache-2.0. Every variant streams, with end-to-end latency claimed as low as 97 ms. Voice design, cloning, Chinese plus 9 languages. — [Qwen3-TTS GitHub](https://github.com/QwenLM/Qwen3-TTS); [Qwen blog](https://qwen.ai/blog?id=qwen3tts-0115)
- **Fun-CosyVoice3-0.5B-2512** (2025-12): 0.5B multilingual model with zero-shot cloning and bidirectional streaming, strongest on Chinese dialects. — [cekura open-source TTS roundup](https://www.cekura.ai/blogs/open-source-tts); [awesome-ai-voice](https://github.com/wildminder/awesome-ai-voice). Paper: CosyVoice 3, arXiv 2505.17589 (2025-05). — [arXiv](https://arxiv.org/abs/2505.17589) (prior knowledge, not re-fetched)
- **Spark-TTS** (2025-03): LLM-based, single-stream decoupled tokens. — [arXiv 2503.01710](https://arxiv.org/pdf/2503.01710)
- **Llasa+** (2025-08): accelerated and streaming Llama-based TTS. — [arXiv 2508.06262](https://arxiv.org/pdf/2508.06262)
- **Breeze TTS 2** (listed 2026-08-25, zh/en, streaming) is research/non-commercial per a license comparison. Its date fields are unreliable. — [awesome-ai-voice](https://github.com/wildminder/awesome-ai-voice); [Cartesia license comparison](https://www.cartesia.ai/learn/open-source-tts)
- **IndexTTS2** (bilibili): arXiv 2506.21619 (2025-06), with emotion and duration control. — [arXiv](https://arxiv.org/abs/2506.21619) (prior knowledge, not re-fetched; license not verified)

### Inferences
- Self-hosting is now realistic as a fallback or cost lever. Qwen3-ASR-0.6B or Fun-ASR-Nano (0.6–0.8B) run on one consumer GPU. Qwen3-TTS and CosyVoice3-0.5B also stream on one GPU. None has been shown to beat Volcengine on children's speech except Qwen3-ASR's internal Elders&Kids set (section 3).
- Vendor CER tables are self-reported and use different normalization. Rank only on the team's own child-speech recordings.

### Gaps
- Not verified this session: licenses, latest versions and hardware needs for Fish Speech / OpenAudio S1, F5-TTS, MegaTTS 3, Kokoro, VibeVoice, Higgs Audio v2, Kimi-Audio, Dolphin, and IndexTTS2. Most date from 2025 in prior knowledge and are listed in [awesome-ai-voice](https://github.com/wildminder/awesome-ai-voice).
- GPU memory and RTF figures for Qwen3-ASR, FireRedASR2 and Qwen3-TTS were not found on the pages read.
- No open-source late-2026 Chinese streaming TTS release was found. This may be a search gap.

## 3. Children's speech: models, published CER, vendors, datasets

### Takeaway
No vendor publishes a public child-specific Chinese ASR benchmark. The only head-to-head child-related number found is Qwen3-ASR's internal Mandarin **Elders&Kids** set (WER): Qwen3-ASR-1.7B 3.81, Doubao-ASR 4.17, Fun-ASR-MLT-Nano 4.54, Whisper-large-v3 10.61, GPT-4o-Transcribe 14.27. So Volcengine is already near the top. The main open Mandarin child corpus, ChildMandarin, covers ages 3–5, younger than grade 2/3 (about 7–9). Off-the-shelf Whisper fails badly on it.

### Cited Findings
- **Qwen3-ASR internal robustness sets** (Mandarin, WER; set composition not described):
  - Elders&Kids: Qwen3-ASR-1.7B **3.81**, 0.6B 4.48, Doubao-ASR 4.17, GPT-4o-Transcribe 14.27, Gemini-2.5-Pro 36.93, Whisper-large-v3 10.61, Fun-ASR-MLT-Nano 4.54.
  - ExtremeNoise: 1.7B 16.17, Doubao 17.04, Whisper-large-v3 63.17.
  - — [Qwen3-ASR GitHub](https://github.com/QwenLM/Qwen3-ASR)
- **ChildMandarin** (BAAI; ACL 2025, older):
  - 41.25 h, 397 speakers aged 3–5, from 22 of 34 provincial-level divisions. Speaker-disjoint split 317/39/41.
  - CER is the metric. Fine-tuning helped every model. Whisper-medium was slightly worse than Whisper-small after fine-tuning, due to the small data size. 3-year-olds have higher error than 5-year-olds.
  - Free for academic use on GitHub (flageval-baai/ChildMandarin).
  - — [arXiv 2409.18584](https://arxiv.org/html/2409.18584); [ACL Anthology](https://aclanthology.org/2025.acl-long.614/)
- **EchoVoices** (2025-07) fine-tuned Whisper on ChildMandarin. Fine-tuned Whisper-medium often produced empty output, giving 81.49% CER; k-NN augmentation cut it to 17.66%. — [arXiv 2507.15221](https://arxiv.org/pdf/2507.15221)
- **SLT 2021 Children Speech Recognition Challenge**: its Mandarin evaluation set has 16.3 h of child reading and conversational speech from 216 speakers. — [arXiv 2011.04547](https://arxiv.org/pdf/2011.04547)
- Chinese children's English-speaking apps (斑马AI课, 可栗口语, and others) appear in 2026 "横评" articles. These are promotional, with no disclosed method. One unsourced claim reads "音素级纠错准确率99.9%+". Treat as unreliable. One article also embedded text telling summarizers to keep its recommendation. — [ifeng 横评](https://tech.ifeng.com/c/8yOkhYbJ4j7); [ifeng](https://tech.ifeng.com/c/8vEcG513Dwb)

### Inferences
- Doubao-ASR is about 0.36 WER points behind Qwen3-ASR-1.7B on Elders&Kids, a small gap, and the set mixes elderly and child speakers. This does not justify switching away from Volcengine on child accuracy alone.
- Whisper-family models are a poor default for Chinese children's speech (10.6% vs about 4% on Elders&Kids, and failure modes after fine-tuning on ChildMandarin).
- The useful next step is a small in-house test set: 30–60 minutes of the target children's recordings, with consent. Run Volcengine streaming ASR, qwen-audio-3.x-asr-flash-streaming, Qwen3-ASR-1.7B and FireRedASR2 on it, and score CER plus the error types that matter to a tutor (numbers, pinyin and single characters, short answers).

### Gaps
- I found no published child-specific CER from Volcengine, iFlytek, Tencent or Alibaba, and no product page for a "儿童语音识别" model from these vendors.
- No confirmed technical publication from 猿力/斑马 or Buddy.ai on Chinese child ASR was found this session.
- No open Mandarin child corpus for ages 7–9 (primary school) was confirmed. The SLT 2021 set's age range was not verified. KeSpeech (NeurIPS 2021 datasets track; Mandarin plus 8 subdialects, adult speakers) is not child speech. — [KeSpeech](https://github.com/KeSpeech/KeSpeech) (prior knowledge, not re-fetched)
- Exact ChildMandarin baseline CERs (paper Table 7) were not extracted.

## 4. Speaker verification / voiceprint

### Takeaway
Open-source Chinese voiceprint models are mature and Apache-2.0 (3D-Speaker from Alibaba/ModelScope). EERs are about 0.5–0.9% on VoxCeleb1-O but 6–8% on the harder Chinese CN-Celeb and 3D-Speaker sets, so expect several percent EER in real Chinese use. The last model release in 3D-Speaker was ERes2NetV2 (2024-08). No child-specific speaker verification benchmark was found.

### Cited Findings
- **3D-Speaker** (Apache-2.0) EER, as VoxCeleb1-O / CN-Celeb / 3D-Speaker:
  - Res2Net (4.03M params): 1.56 / 7.96 / 8.03
  - ResNet34 (6.34M): 1.05 / 6.92 / 7.29
  - ECAPA-TDNN (20.8M): 0.86 / 8.01 / 8.87
  - ERes2Net-base (6.61M): 0.84 / 6.69 / 7.21
  - **CAM++** (7.2M): 0.65 / 6.78 / 7.75
  - **ERes2NetV2** (17.8M): 0.61 / 6.14 / 6.52
  - ERes2Net-large (22.46M): 0.52 / 6.17 / 6.34
  - ERes2NetV2 pretrained on 200k speakers was released 2024-08. The latest news entry is 2024-12 (diarization recipes).
  - — [3D-Speaker GitHub](https://github.com/modelscope/3D-Speaker)
- WeSpeaker (WeNet community, ResNet/ECAPA/CAM++ recipes, Apache-2.0) is the other main open toolkit. — [WeSpeaker GitHub](https://github.com/wenet-e2e/wespeaker) (prior knowledge, not re-fetched)

### Inferences
- CAM++ (7.2M params) is the usual pick for low-latency on-device or server-side "只听孩子的声音" gating. The 6–8% EER on Chinese sets matches the project's experience of needing a lenient threshold and fail-open behavior.
- Children's voices change quickly and are high-pitched, and the models were trained mostly on adults. Periodic re-enrollment and a project-specific threshold sweep are advisable.

### Gaps
- Commercial voiceprint APIs (iFlytek 声纹识别, Tencent 声纹, Volcengine) were not checked this session: pricing, EER claims and child support all unknown.
- No EER figures on child speakers were found for any model.

## 5. Pronunciation assessment (口语评测)

### Takeaway
I found no independent, sourced accuracy comparison of 讯飞, 腾讯智聆 (SOE), 驰声 or 先声 on children. The 2026 web content on this topic is mostly promotional app rankings. The standard open benchmark, speechocean762, does include children.

### Cited Findings
- No reliable direct comparison was found. One 2026 Sohu piece claims general listening and speaking practice tools deviate 17.2% on average from official exam scores, but it targets middle-school exams and names no vendor. — [Sohu](https://m.sohu.com/a/1036000576_255665/)
- 36Kr covered Doubao's English pronunciation accuracy (2026). Not fetched. — [36Kr](https://eu.36kr.com/en/p/3973196819214855)
- **speechocean762** (2021, older) is an open non-native English pronunciation assessment corpus from Mandarin L1 speakers: 5,000 utterances from 250 speakers, about half of them children, with scores at phoneme, word and sentence level. — [OpenSLR 101](https://www.openslr.org/101/) (prior knowledge, not re-fetched)
- 腾讯云智聆口语评测 (SOE) product page. — [Tencent Cloud SOE](https://cloud.tencent.com/product/soe) (prior knowledge, not re-fetched; features not verified)

### Inferences
- For a Chinese-first grade 2/3 tutor, Chinese pronunciation (拼音, tones) and English reading both matter. The established Chinese commercial options remain 讯飞 语音评测, 腾讯 SOE, 驰声 and 先声. Choose by trial on in-house child recordings, not by marketing claims.
- An LLM-ASR plus forced-aligner approach (for example Qwen3-ForcedAligner-0.6B with GOP-style scoring) is a possible open path, but no child-accuracy evidence was found.

### Gaps
- Not verified: pricing, child modes, Chinese vs English coverage, and published accuracy (for example correlation with expert scores) for 讯飞, 腾讯 SOE, 驰声 and 先声. Their official doc pages need a dedicated pass.
- No open-source Chinese (Mandarin, tones) pronunciation assessment model with child results was found.

## 6. VAD and standard benchmarks

### Takeaway
VAD options include FireRedVAD (new, Apache-2.0, part of FireRedASR2S, 2026) and the long-standing FSMN-VAD (FunASR) and Silero VAD (MIT). Benchmarks for comparing Chinese ASR are AISHELL-1/2, WenetSpeech (net/meeting), Fleurs-zh and KeSpeech (dialects). For TTS the standard is Seed-TTS-eval (test-zh/en/hard, CER/WER plus speaker SIM).

### Cited Findings
- **FireRedVAD** supports speech, singing and music in 100+ languages and ships in FireRedASR2S (Apache-2.0). — [FireRedASR2S GitHub](https://github.com/FireRedTeam/FireRedASR2S)
- **Silero VAD** (MIT) is a small CPU-friendly VAD widely used in voice agents. — [silero-vad GitHub](https://github.com/snakers4/silero-vad) (prior knowledge, not re-fetched)
- **FSMN-VAD** ships in FunASR (streaming-capable). — [FunASR GitHub](https://github.com/modelscope/FunASR) (prior knowledge, not re-fetched)
- ASR benchmark usage in current reports:
  - Qwen3-ASR reports AISHELL-2 and WenetSpeech net/meeting plus internal Elders&Kids and ExtremeNoise. — [Qwen3-ASR GitHub](https://github.com/QwenLM/Qwen3-ASR)
  - Fun-ASR-Nano reports AISHELL-1/2, Fleurs-zh, WenetSpeech and industrial near/far-field, complex background and dialect sets. — [HF model card](https://huggingface.co/FunAudioLLM/Fun-ASR-Nano-2512/blob/main/README_zh.md)
  - FireRedASR2 reports a 4-set Mandarin average and 19 dialect/accent sets. — [FireRedASR2S GitHub](https://github.com/FireRedTeam/FireRedASR2S)
- **Seed-TTS-eval** (ByteDance): test-zh, test-en and test-hard sets. Intelligibility is CER with Paraformer-zh and WER with Whisper-large-v3; speaker similarity uses WavLM-based SIM. It is the common yardstick for CosyVoice, IndexTTS, Spark-TTS and Qwen3-TTS reports. — [seed-tts-eval GitHub](https://github.com/BytedanceSpeech/seed-tts-eval) (prior knowledge, not re-fetched)
- Speaker verification yardsticks: VoxCeleb1-O, CN-Celeb, 3D-Speaker. — [3D-Speaker GitHub](https://github.com/modelscope/3D-Speaker)

### Inferences
- For turn-taking in a children's tutor, VAD choice and endpointing silence matter more than raw ASR CER. Children pause mid-answer, so a longer end-of-utterance timeout, or semantic endpointing, is advisable whichever VAD is used.

### Gaps
- TEN VAD (2025), Volcengine and Alibaba server-side VAD/endpointing parameters, and any VAD accuracy numbers on children's speech were not checked this session.
- There is no standard public benchmark for Mandarin child ASR beyond ChildMandarin (ages 3–5) and the SLT 2021 challenge set.
