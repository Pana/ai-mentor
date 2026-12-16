/**
 * Pre-synthesized short filler phrases ("嗯，我看看。""好，让我想一想。") played when the model or photo reading
 * takes longer than expected (Phase 2: "前端快、后端聪明"). Fillers are driven by code rather than the prompt,
 * never enter conversation history, and are synthesized once per voice and cached in memory.
 */

export const DEFAULT_FILLERS = {
  think: ['嗯，让我想一想。', '好，我来看看。'],
  photo: ['嗯，我看看你拍的题。', '好，小熊正在看照片。']
};

/**
 * Creates a lazy filler cache bound to a TTS instance.
 * @param {object | null} tts a TTS client with `synthesize(text, { signal })`
 * @param {{ phrases?: { think: string[], photo: string[] } }} [options]
 */
export function createFillerBank(tts, { phrases = DEFAULT_FILLERS } = {}) {
  const cache = new Map(); // text -> Promise<Buffer | null>
  const cursor = { think: 0, photo: 0 };

  function load(text) {
    if (!tts) return Promise.resolve(null);
    if (!cache.has(text)) {
      const pending = (async () => {
        try {
          const chunks = [];
          for await (const chunk of tts.synthesize(text)) {
            if (chunk?.length) chunks.push(Buffer.from(chunk));
          }
          const pcm = Buffer.concat(chunks);
          return pcm.length >= 2 ? pcm.subarray(0, pcm.length - (pcm.length % 2)) : null;
        } catch (error) {
          cache.delete(text); // allow retry later if TTS was momentarily down
          console.error('teacher filler tts error', error?.message);
          return null;
        }
      })();
      cache.set(text, pending);
    }
    return cache.get(text);
  }

  return {
    /** Warms the cache in the background without blocking startup. */
    warm() {
      if (!tts) return;
      for (const text of [...(phrases.think ?? []), ...(phrases.photo ?? [])]) load(text);
    },
    /** Picks the next filler phrase for `kind` ('think' | 'photo') and returns `{ speech, pcm }`. */
    async next(kind = 'think') {
      const list = phrases[kind]?.length ? phrases[kind] : DEFAULT_FILLERS.think;
      const speech = list[cursor[kind] % list.length];
      cursor[kind] = (cursor[kind] ?? 0) + 1;
      const pcm = await load(speech);
      return { speech, pcm };
    }
  };
}
