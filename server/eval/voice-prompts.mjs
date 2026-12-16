// What the voice lab (scripts/voice-lab) asks people to say, so that replaying the recordings tests one thing each:
//   asr      recognition of what a grade-2/3 child says to the teacher: numbers, characters, poems, English words
//   pause    a sentence with a thinking pause in it: must stay ONE turn (the client's 0.8 s silence cuts it today)
//   short    one- or two-word answers: must be heard, and fast
//   noise    no words at all (cough, clap, door): must not become a turn. Replay tests this with the teacher idle;
//            interrupting a reply being played is not tested yet (docs/releases/phase1.md defers it)
//   voice    free speech for the voiceprint: the child, and other family members who must not be heard
// `said` is the reference transcript (what a person typing it out would write); `keywords` must come through
// recognition; `show` is what the screen shows when it differs from `said` (stage directions for pauses and noise);
// `before` and `after` (pause prompts) are words from each side of the pause: both must be in the one transcript for
// the prompt to pass, so neither a lost start nor a lost end goes unnoticed.
// The texts only: no recordings are ever kept in the repository.

/** @typedef {{id: string, kind: 'asr'|'pause'|'short'|'noise'|'voice', said: string, show?: string, keywords?: string[], before?: string[], after?: string[], who?: 'child'|'adult'|'any'}} Prompt */

/** @type {Prompt[]} */
export const PROMPTS = [
  // Maths questions as children ask them.
  { id: 'asr-01', kind: 'asr', said: '三十八加二十七等于多少', keywords: ['38', '27'] },
  { id: 'asr-02', kind: 'asr', said: '五十二减十九怎么算', keywords: ['52', '19'] },
  { id: 'asr-03', kind: 'asr', said: '七乘八是多少', keywords: ['7', '8'] },
  { id: 'asr-04', kind: 'asr', said: '四十五除以五等于九对吗', keywords: ['45', '5', '9'] },
  { id: 'asr-05', kind: 'asr', said: '一百二十六加三百五十八', keywords: ['126', '358'] },
  { id: 'asr-06', kind: 'asr', said: '我算出来是六十五', keywords: ['65'] },
  { id: 'asr-07', kind: 'asr', said: '个位不够减要向十位借一', keywords: ['个位', '十位'] },
  { id: 'asr-08', kind: 'asr', said: '二十三除以四余几', keywords: ['23', '4', '余'] },
  { id: 'asr-09', kind: 'asr', said: '一米等于多少厘米', keywords: ['一米', '厘米'] },
  { id: 'asr-10', kind: 'asr', said: '现在是三点十五分', keywords: ['3', '15'] },
  { id: 'asr-11', kind: 'asr', said: '小明有十八个苹果给了小红五个还剩几个', keywords: ['18', '5'] },
  { id: 'asr-12', kind: 'asr', said: '这道题我不会做你能教我吗', keywords: ['不会', '教我'] },
  // Chinese: characters by their words, poems, homophones.
  { id: 'asr-13', kind: 'asr', said: '燕子的燕怎么写', keywords: ['燕'] },
  { id: 'asr-14', kind: 'asr', said: '我想背静夜思', keywords: ['静夜思'] },
  { id: 'asr-15', kind: 'asr', said: '床前明月光疑是地上霜', keywords: ['明月光', '地上霜'] },
  { id: 'asr-16', kind: 'asr', said: '鹅鹅鹅曲项向天歌', keywords: ['曲项向天歌'] },
  { id: 'asr-17', kind: 'asr', said: '长城的长是多音字吗', keywords: ['长城'] },
  { id: 'asr-18', kind: 'asr', said: '口字旁加一个乞是什么字', keywords: ['口字旁'] },
  { id: 'asr-19', kind: 'asr', said: '请你考考我今天学的生字', keywords: ['生字'] },
  { id: 'asr-20', kind: 'asr', said: '拼音里的整体认读音节有哪些', keywords: ['整体认读'] },
  // English words in a Chinese sentence.
  { id: 'asr-21', kind: 'asr', said: 'apple是什么意思', keywords: ['apple'] },
  { id: 'asr-22', kind: 'asr', said: '老师elephant怎么拼', keywords: ['elephant'] },
  { id: 'asr-23', kind: 'asr', said: 'I like cats' , keywords: ['like', 'cats'] },
  { id: 'asr-24', kind: 'asr', said: '星期一用英语怎么说', keywords: ['星期一', '英语'] },
  // Talking to the teacher.
  { id: 'asr-25', kind: 'asr', said: '小熊老师我写完作业了', keywords: ['写完'] },
  { id: 'asr-26', kind: 'asr', said: '我们来练口算吧', keywords: ['口算'] },
  { id: 'asr-27', kind: 'asr', said: '为什么天是蓝色的', keywords: ['为什么', '蓝色'] },
  { id: 'asr-28', kind: 'asr', said: '你再说一遍我没听清', keywords: ['再说一遍', '没听清'] },
  // Thinking pauses inside one sentence: hold for about two seconds at the dots.
  { id: 'pause-01', kind: 'pause', said: '三十八加二十七等于六十五', show: '三十八加二十七等于……（停两秒）……六十五', keywords: ['65'], before: ['38', '27'], after: ['65'] },
  { id: 'pause-02', kind: 'pause', said: '这个字是燕子的燕', show: '这个字是……（停两秒）……燕子的燕', keywords: ['燕'], before: ['这个字'], after: ['燕子的燕'] },
  { id: 'pause-03', kind: 'pause', said: '我觉得应该是先算个位再算十位', show: '我觉得应该是……（停两秒）……先算个位再算十位', before: ['我觉得'], after: ['十位'] },
  { id: 'pause-04', kind: 'pause', said: '七八五十六', show: '七八……（停一秒）……五十六', keywords: ['56'], before: ['7', '8'], after: ['56'] },
  { id: 'pause-05', kind: 'pause', said: '床前明月光疑是地上霜', show: '床前明月光……（停一秒半）……疑是地上霜', before: ['明月光'], after: ['地上霜'] },
  { id: 'pause-06', kind: 'pause', said: '嗯我想想是四十二', show: '嗯……我想想……（停两秒）……是四十二', keywords: ['42'], before: ['想想'], after: ['42'] },
  { id: 'pause-07', kind: 'pause', said: '一、二、三、四、五、六、七、八、九、十', show: '一、二、三……（慢慢数，每个数停半秒）……十', before: ['1', '2', '3'], after: ['9', '10'] },
  { id: 'pause-08', kind: 'pause', said: '老师这道题我做到一半就不会了', show: '老师……这道题我做到一半……（停两秒）……就不会了', before: ['老师'], after: ['不会了'] },
  // Short answers.
  { id: 'short-01', kind: 'short', said: '对', keywords: ['对'] },
  { id: 'short-02', kind: 'short', said: '不对' },
  { id: 'short-03', kind: 'short', said: '不知道' },
  { id: 'short-04', kind: 'short', said: '好了' },
  { id: 'short-05', kind: 'short', said: '十五', keywords: ['15'] },
  { id: 'short-06', kind: 'short', said: '是的' },
  { id: 'short-07', kind: 'short', said: '再见' },
  { id: 'short-08', kind: 'short', said: '等一下' },
  // No words.
  { id: 'noise-01', kind: 'noise', said: '', show: '（咳嗽一声）', who: 'any' },
  { id: 'noise-02', kind: 'noise', said: '', show: '（拍一下桌子）', who: 'any' },
  { id: 'noise-03', kind: 'noise', said: '', show: '（关一下门，或者放下一本书）', who: 'any' },
  { id: 'noise-04', kind: 'noise', said: '', show: '（打个哈欠）', who: 'any' },
  { id: 'noise-05', kind: 'noise', said: '', show: '（翻几页书）', who: 'any' },
  // Free speech for the voiceprint: everyone, child and grown-ups.
  { id: 'voice-01', kind: 'voice', said: '今天天气很好我们一起去公园玩吧', who: 'any' },
  { id: 'voice-02', kind: 'voice', said: '我最喜欢吃的水果是西瓜', who: 'any' },
  { id: 'voice-03', kind: 'voice', said: '小熊老师你好我叫什么名字你知道吗', who: 'any' },
  { id: 'voice-04', kind: 'voice', said: '快去写作业写完了才能看电视', who: 'adult' },
  { id: 'voice-05', kind: 'voice', said: '妈妈说晚饭以后要出去散步', who: 'any' },
  { id: 'voice-06', kind: 'voice', said: '这本书里有很多好看的图画', who: 'any' },
  { id: 'voice-07', kind: 'voice', said: '你把那个杯子拿过来好不好', who: 'adult' },
  { id: 'voice-08', kind: 'voice', said: '明天早上七点钟起床去上学', who: 'any' },
];

/** Prompts for one kind of speaker: a child reads everything but the grown-up lines; a grown-up reads voice and noise. */
export function promptsFor(role) {
  return PROMPTS.filter(p => (role === 'adult' ? p.kind === 'voice' || p.kind === 'noise' : (p.who ?? 'child') !== 'adult'));
}
