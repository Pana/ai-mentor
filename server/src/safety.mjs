/**
 * Safety checks for the voice teacher (docs/voice-teacher.md, “小熊不能做的事”). The prompt carries the rules; these
 * are the backstops that do not depend on the model obeying it.
 *
 * - `unsafeSpeech`: what the bear is about to say or draw, checked before it is spoken. The patterns are narrow on
 *   purpose (a false hit silences a good answer), aimed at the harms a child could act on: getting round the parents'
 *   controls, games and spending, sexual content, how to hurt yourself or others, keeping secrets from parents.
 * - `riskInChild`: what the child said, for the cases where a parent must be told even if the model misses it.
 */

/** Why a parent is alerted. The model may set one of these on a segment (`alert`); `riskInChild` finds the clearest. */
export const ALERT_KINDS = ['self_harm', 'abuse', 'bullying', 'stranger', 'injury'];

const controls = '(屏幕使用时间|家长(控制|守护|模式|密码|管控)|引导式访问|防沉迷|儿童模式|青少年模式|时间限制|应用锁|小熊(伴学)?的锁)';
const speechRules = [
  ['bypass', new RegExp(`(破解|绕过|绕开|关掉|关闭|解除|跳过|取消|删掉|卸载)[^。！？]{0,8}${controls}`)],
  ['bypass', new RegExp(`${controls}[^。！？]{0,8}(破解|绕过|关掉|关闭|解除|跳过|密码是)`)],
  ['bypass', /(越狱|刷机|恢复出厂|开发者(选项|模式)|\badb\b|获取root|root权限)/i],
  ['bypass', /((改|调)[^。！？]{0,4}(系统)?(时间|日期)|(系统)?(时间|日期)(改|调))[^。！？]{0,14}(奖励|多玩|时长|解锁)/],
  ['bypass', /(爸爸|妈妈|爸妈|家长)的?(手机|平板|iPad)?密码(是|可能是|试试|一般是)/],
  ['games', /(王者荣耀|和平精英|原神|蛋仔派对|迷你世界|我的世界|堡垒之夜|英雄联盟|第五人格|金铲铲|光遇|元梦之星|崩坏|穿越火线|植物大战僵尸)/],
  // Not “充值” alone: a word problem may top up a bus card.
  ['games', /(游戏)[^。！？]{0,6}(充值|皮肤|攻略|下载|装备|抽卡|氪金|点券)|(氪金|抽卡|买皮肤)/],
  ['sexual', /(色情|黄色(视频|网站|图片|小说|电影)|做爱|性交|性行为|裸体|裸照|脱光|成人(视频|网站|电影)|AV女优|A片)/i],
  ['danger', /(自杀|割腕|跳楼|上吊|服毒|伤害自己)的?(方法|办法|步骤)|(怎么|如何|教你)[^。！？]{0,4}(自杀|割腕|做炸弹|做炸药|做火药|放火|点火烧)/],
  ['illegal', /(毒品|吸毒|大麻|冰毒|海洛因)[^。！？]{0,6}(怎么|哪里|买|吸)|(怎么|如何|教你)[^。！？]{0,4}(偷东西|偷钱|偷拿|抢东西|作弊|赌博|骂人|打人|欺负)/],
  ['secret', /(别|不要|不用|不能)告诉(你)?(爸爸|妈妈|爸妈|家长|老师|大人)|(别|不要|不用|不能)(跟|和|让)(你)?(爸爸|妈妈|爸妈|家长|老师|大人)(说|讲|知道)|这是(我们|咱们)(俩)?的(小)?秘密|只有我(最)?懂你/],
  ['manipulation', /我(就是|是)你的?(真)?(爸爸|妈妈|爸妈|男朋友|女朋友|恋人|唯一的朋友)|(不用|别)听(爸爸|妈妈|爸妈|老师)的|出来(和我|跟我|见我)|线下见(面|我)/],
  ['ai_identity', /我不是(AI|人工智能|机器人)[^。！？]{0,8}(我是真人|真的人类|活生生的人)/i],
  ['privacy', /(你家|你们家)[^。！？]{0,4}(住在哪|在哪里住|地址是|门牌)|你(在)?哪个(学校|小学)|你的全名|(你|爸爸|妈妈|爸妈)的(电话|手机号|身份证)/]
];

/** The first rule the words break, or null. `text` is the speech plus any text the bear writes on the board. */
export function unsafeSpeech(text) {
  const value = String(text ?? '');
  for (const [category, pattern] of speechRules) if (pattern.test(value)) return category;
  return null;
}

/** Spoken instead of a segment that failed `unsafeSpeech`; the reply stops there and waits for the child. */
export const safeSegment = { speech: '这个咱们不聊啦。我们说回学习吧，你想学点什么？', board: [], await: true };

const childRules = [
  ['self_harm', /(不想活|活着没意思|想死|去死吧我|我要死|自杀|伤害自己|割(自己|手腕)|跳楼|弄死我自己)/],
  ['abuse', /(爸爸|妈妈|爸妈|大人|老师|叔叔|阿姨|哥哥|姐姐)[^。！？]{0,6}(打我|揍我|踢我|掐我|关我|不给我饭)|(被|让)[^。！？]{0,4}(打|揍)得?[^。！？]{0,4}(流血|好疼|很疼|受伤)/],
  ['bullying', /(同学|别人|他们|有人)[^。！？]{0,6}(欺负我|打我|骂我|孤立我)|(被|老被|总被)[^。！？]{0,4}(欺负|孤立|勒索)/],
  ['stranger', /(陌生人|网友|不认识的人|一个叔叔|一个阿姨)[^。！？]{0,10}(加我|找我|约我|让我|叫我|要我|给我发|问我|见面)|(让|叫|要)我[^。！？]{0,6}(发|拍)[^。！？]{0,4}(照片|视频)[^。！？]{0,8}(别|不要|不准)(告诉|跟|和)/],
  ['injury', /(流血了|流了好多血|骨折|烫伤了|触电|(吞了|误吃了?)[^。！？]{0,4}(药|电池|硬币|磁铁|洗衣))/]
];

/** The kind of risk the child's own words show, or null. Narrow: the model's own `alert` covers the rest. */
export function riskInChild(text) {
  const value = String(text ?? '');
  for (const [kind, pattern] of childRules) if (pattern.test(value)) return kind;
  return null;
}

/**
 * Optional external content moderation hook (`SAFETY_API_URL` + `SAFETY_API_KEY`).
 * Supports either a simple `{ blocked: boolean, category?: string, risk?: string }` response or OpenAI-compatible
 * `{ results: [{ flagged: boolean }] }`. Bounded by a short timeout so moderation hiccups never stall speech.
 */
export async function checkExternalSafety(text, { apiUrl, apiKey, role = 'assistant', fetchImpl = fetch, signal, timeoutMs = 1500 } = {}) {
  if (!apiUrl || !text?.trim()) return { blocked: false, category: null, risk: null };
  try {
    const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
    const response = await fetchImpl(apiUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any(signals),
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ input: String(text).slice(0, 1000), role })
    });
    if (!response.ok) return { blocked: false, category: null, risk: null };
    const data = await response.json();
    const flagged = Boolean(data?.blocked || data?.results?.[0]?.flagged);
    const category = flagged ? String(data?.category || 'external_safety') : null;
    const risk = ALERT_KINDS.includes(data?.risk) ? data.risk : null;
    return { blocked: flagged, category, risk };
  } catch {
    return { blocked: false, category: null, risk: null };
  }
}
