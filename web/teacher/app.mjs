import { TeacherSession } from './session.mjs';
import { Whiteboard } from './board.mjs';

// 小熊老师 web page: connect this browser as a device (pairing code, or the parent secret), pick the child,
// then one tap starts the conversation. The conversation itself lives in session.mjs; this file is the UI.

const $ = id => document.getElementById(id);
const store = {
  get(key) { try { return localStorage.getItem(`teacher.${key}`); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem(`teacher.${key}`) : localStorage.setItem(`teacher.${key}`, value); } catch { /* private mode */ } }
};

// ---------- API ----------

const messages = {
  invalid_code: '配对码不对或已经过期，请家长重新生成。',
  unauthorized: '密钥不对。',
  rate_limited: '试得太多了，等一分钟再试。',
  api_not_configured: '服务器还没有设置家长密钥。',
  invalid_input: '填写的内容不符合要求。'
};
class ApiError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }

async function api(method, path, { token, body } = {}) {
  let response;
  try {
    response = await fetch(path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError(0, 'network'); }
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, value.error ?? '');
  return value;
}
const describe = error => (error instanceof ApiError && messages[error.code]) || (error?.code === 'network' ? '连不上服务器，请检查网络。' : '出了点问题，请再试一次。');

/** crypto.randomUUID needs HTTPS; this also works on a plain-HTTP home network address. */
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---------- setup: device, child ----------

/**
 * Inside the Android app the page runs in a WebView that already has this device's credential and knows which
 * child is using it: `window.LittleBearHost` hands them over (no pairing, no picking) and closes the screen at the end.
 * It also takes the photos the teacher asks for with the tablet's camera (`canPhoto`, `takePhoto`, see below).
 */
const host = (() => { try { return window.LittleBearHost?.token?.() ? window.LittleBearHost : null; } catch { return null; } })();
/** An app build that can take photos for the teacher (older builds have no `canPhoto`). */
const hostCanPhoto = () => { try { return Boolean(host?.canPhoto?.()); } catch { return false; } };
let token = host ? host.token() : store.get('token'), role = '', children = [], child = null;
const steps = ['loading', 'pair', 'add-child', 'pick', 'start'];

function show(step, error = '') {
  for (const name of steps) $(`step-${name}`).hidden = name !== step;
  $('sheet-error').hidden = !error;
  $('sheet-error').textContent = error;
  $('overlay').hidden = false;
  $(`step-${step}`).querySelector('input, button')?.focus({ preventScroll: true });
}

async function boot() {
  if (host) $('settings').hidden = true; // the app owns the device and the child
  if (!token) return show('pair');
  show('loading');
  let me;
  try { me = await api('GET', '/v1/me', { token }); }
  catch (error) {
    if (error.status === 401) { store.set('token', null); token = null; return show('pair', '这台设备的连接已失效，请重新连接。'); }
    return show('pair', describe(error));
  }
  role = me.device.role; children = me.children;
  if (!children.length) return role === 'parent' ? show('add-child') : show('pair', '家里还没有添加孩子，请家长先在家长端添加。');
  if (host) {
    const given = children.find(c => c.id === host.childId());
    if (given) return choose(given);
  }
  const remembered = children.find(c => c.id === store.get('child'));
  if (remembered || children.length === 1) return choose(remembered ?? children[0]);
  pick();
}

function pick() {
  $('children').replaceChildren(...children.map(c => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'secondary';
    const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = [...c.name][0] ?? '';
    button.append(avatar, `${c.name} · ${c.grade} 年级`);
    button.addEventListener('click', () => choose(c));
    return button;
  }));
  show('pick');
}

function choose(selected) {
  child = selected;
  store.set('child', child.id);
  $('who').textContent = `和${child.name}一起学`;
  $('avatar').textContent = [...child.name][0] ?? '';
  $('start-title').textContent = `${child.name}，我们开始吧`;
  show('start');
}

async function connect(form, request) {
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const grant = await request();
    token = grant.deviceToken;
    store.set('token', token);
    form.reset();
    await boot();
  } catch (error) { show('pair', describe(error)); }
  finally { button.disabled = false; }
}
const deviceName = () => `网页 · ${/iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? 'iPad' : /iPhone/.test(navigator.userAgent) ? 'iPhone' : '浏览器'}`;

$('pair-form').addEventListener('submit', event => {
  event.preventDefault();
  const code = $('pair-code').value.trim();
  if (!/^\d{6}$/.test(code)) return show('pair', '配对码是 6 位数字。');
  connect(event.target, () => api('POST', '/v1/devices/pair', { body: { code, deviceId: uuid(), name: deviceName() } }));
});
$('secret-form').addEventListener('submit', event => {
  event.preventDefault();
  connect(event.target, () => api('POST', '/v1/devices/bootstrap', { body: { token: $('secret').value.trim(), deviceId: uuid(), name: deviceName() } }));
});
$('child-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('PUT', `/v1/children/${uuid()}`, { token, body: { name: $('child-name').value.trim(), grade: Number($('child-grade').value) } });
    await boot();
  } catch (error) { show('add-child', describe(error)); }
});

// ---------- conversation ----------

const session = new TeacherSession();
const board = new Whiteboard($('board'), $('board-content'));
const debugMode = !host && new URLSearchParams(location.search).get('debug') === '1';
const debugTimings = [];
let debugMicText = '麦: 未启动';
let typing = false, wakeLock = null;

const debugKinds = { voice: '语音', text: '打字', photo: '拍照' };
const fmtSec = ms => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
function formatTiming(record) {
  const parts = [debugKinds[record.kind] ?? record.kind];
  if (record.first !== undefined) parts.push(`开口 ${fmtSec(record.first)}`);
  const steps = [];
  if (record.voiceprint !== undefined) steps.push(`声纹 ${fmtSec(record.voiceprint)}`);
  if (record.asr !== undefined) steps.push(`识别 ${fmtSec(record.asr)}`);
  if (record.vision !== undefined) steps.push(`看图 ${fmtSec(record.vision)}`);
  if (record.model !== undefined) steps.push(`模型 ${fmtSec(record.model)}`);
  if (record.tts !== undefined) steps.push(`合成 ${fmtSec(record.tts)}`);
  if (steps.length) parts.push(`(${steps.join(' / ')})`);
  if (record.total !== undefined) parts.push(`共 ${fmtSec(record.total)}`);
  if (record.segments !== undefined) parts.push(`${record.segments}段`);
  if (record.retries) parts.push(`重试 ${record.retries}`);
  if (record.result) parts.push(record.result);
  return parts.join(' · ');
}
function formatBuild(build) {
  if (!build) return '已连接（未报告版本）';
  const ref = build.commit ? (build.branch ? `${build.branch}@${build.commit}` : build.commit) : 'local';
  const caps = [build.model || 'no-model', build.asr ? 'ASR' : 'no-ASR', build.tts ? 'TTS' : 'no-TTS'];
  if (build.voiceprint) caps.push('声纹');
  return `${ref} · ${caps.join(' / ')}`;
}
function renderDebug(state) {
  if (!debugMode) return;
  $('debug-build').textContent = state.build ? formatBuild(state.build) : `${state.phase}`;
  if (state.micError) {
    debugMicText = `麦异常: ${state.micError}`;
    $('debug-mic').textContent = debugMicText;
    $('debug-mic').dataset.error = 'true';
    $('debug-mic').dataset.active = 'false';
  } else if (!state.voiceInput && ['listening', 'thinking', 'speaking'].includes(state.phase)) {
    debugMicText = `麦未开启 (secure=${window.isSecureContext}, ctx=${session.audio.ctxState})`;
    $('debug-mic').textContent = debugMicText;
    $('debug-mic').dataset.error = 'true';
    $('debug-mic').dataset.active = 'false';
  }
}
function recordDebugTiming(timing) {
  if (!debugMode) return;
  const line = formatTiming(timing);
  debugTimings.unshift({ at: new Date().toTimeString().slice(0, 8), line, raw: timing });
  if (debugTimings.length > 10) debugTimings.pop();
  $('debug-timing').textContent = line;
  $('debug-history-toggle').hidden = false;
  $('debug-history-toggle').textContent = `历史 (${debugTimings.length})`;
  $('debug-history').replaceChildren(...debugTimings.map(item => {
    const li = document.createElement('li');
    li.textContent = `[${item.at}] ${item.line}`;
    return li;
  }));
}

const statusText = state => ({
  idle: '', connecting: '正在叫小熊老师…',
  listening: state.muted ? '麦克风关着，可以打字' : state.voiceInput ? '我在听，说吧' : '打字和小熊说话吧',
  hearing: '听着呢…', thinking: state.looking ? '小熊在看照片…' : '让我想一想…', speaking: '点我可以打断',
  camera: '放好就会自动拍', ended: '下次见', failed: state.failure,
  enrolling: enrollingText(state)
}[state.phase] ?? '');

function enrollingText(state) {
  if (state.muted) return '麦克风关着，打开才能录';
  if (state.enrollment?.reading) return '听着呢…';
  if (state.enrollment?.checking) return '小熊在听…';
  return '大声读出这句话';
}

/** 让小熊记住你的声音: which sentence to read, how many are done, and how the last one went. */
function renderEnrollment(enrollment) {
  $('enroll').hidden = !enrollment;
  $('board').classList.toggle('enrolling', Boolean(enrollment));
  if (!enrollment) return;
  if (child) $('enroll-title').textContent = `让小熊记住${child.name}的声音`;
  const dots = $('enroll-dots');
  if (dots.children.length !== enrollment.needed) dots.replaceChildren(...Array.from({ length: enrollment.needed }, () => document.createElement('span')));
  [...dots.children].forEach((dot, index) => dot.classList.toggle('done', index < enrollment.count));
  dots.setAttribute('aria-label', `读完 ${enrollment.count} 句，一共 ${enrollment.needed} 句`);
  const sentence = enrollment.sentences[Math.min(enrollment.count, enrollment.sentences.length - 1)] ?? '';
  $('enroll-step').textContent = sentence ? `第 ${Math.min(enrollment.count + 1, enrollment.needed)} 句，大声读：` : '';
  $('enroll-sentence').textContent = sentence || '…';
  $('enroll-sentence').classList.toggle('reading', enrollment.reading);
  $('enroll-hint').textContent = enrollment.hint;
}

function render(state) {
  renderEnrollment(state.phase === 'enrolling' ? state.enrollment : null);
  if (state.phase !== 'camera') closeCamera();
  $('orb').dataset.phase = state.phase;
  $('status').textContent = statusText(state);
  $('status').dataset.tone = state.phase;
  $('your-turn').hidden = !(state.awaiting && state.phase === 'listening');
  $('caption').hidden = !state.caption;
  if ($('caption').textContent !== state.caption) $('caption').textContent = state.caption;
  $('heard').hidden = !state.heard;
  $('heard-text').textContent = state.heard;
  $('notice').hidden = !state.notice;
  $('notice').textContent = state.notice;
  $('retry').hidden = state.phase !== 'failed';
  $('mute').hidden = !state.voiceInput;
  $('mute').setAttribute('aria-pressed', String(state.muted));
  $('mute').setAttribute('aria-label', state.muted ? '打开麦克风' : '关闭麦克风');
  const ready = session.canTalk;
  for (const button of document.querySelectorAll('.suggestion')) button.disabled = !ready;
  $('input-bar').querySelector('button').disabled = !ready;
  renderDebug(state);
}
session.onChange = render;
session.onBoard = ops => board.apply(ops);
session.onLevel = level => $('orb').style.setProperty('--level', level.toFixed(2));
session.onTiming = recordDebugTiming;
// The child said goodbye: leave the last words up for a moment, then go back to “开始”.
session.onEnded = () => setTimeout(() => {
  if (session.state.phase !== 'ended') return;
  if (host) { try { host.close(); return; } catch { /* fall back to the start screen */ } }
  board.clear(); show('start');
}, 1500);

// The teacher asked to see the child's paper: the app shows its camera over the whiteboard, counts down and takes
// the photo, then calls `window.littleBearPhoto.taken(request)` (and the page fetches the JPEG with `host.photo()`,
// once) or `.cancelled(request, notice)`. An answer to any request but the open one is dropped.
let cameraOpen = false, cameraRequest = 0;
/**
 * Tells the app where the whiteboard is, as fractions of the page, so the camera covers only it and the bear and
 * what it said stay in sight. Again whenever the layout changes while the camera is up. Older app builds have no
 * `cameraArea` and cover the whole page.
 */
function sendCameraArea() {
  if (!cameraOpen || !innerWidth || !innerHeight) return;
  const area = $('board').getBoundingClientRect();
  try { host.cameraArea?.(area.left / innerWidth, area.top / innerHeight, area.width / innerWidth, area.height / innerHeight); }
  catch { /* the app covers the whole page instead */ }
}
if (host) {
  // ResizeObserver also catches the board changing size on its own; an old WebView without it still has 'resize'.
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(sendCameraArea).observe($('board'));
  addEventListener('resize', sendCameraArea);
}
session.onPhotoRequest = () => {
  cameraRequest += 1;
  cameraOpen = true; // before asking: the app may answer at once
  sendCameraArea();
  try { host.takePhoto(session.state.caption, String(cameraRequest)); }
  catch { cameraOpen = false; session.cancelPhoto('相机打不开，可以把题念给小熊听。'); }
};
const current = request => cameraOpen && request === String(cameraRequest);
function closeCamera() {
  if (!cameraOpen) return;
  cameraOpen = false;
  try { host.closeCamera(); } catch { /* already closed */ }
}
window.littleBearPhoto = {
  taken(request) {
    if (!current(request)) return;
    cameraOpen = false;
    let image = '';
    try { image = host.photo() ?? ''; } catch { /* nothing to read */ }
    if (!session.sendPhoto(image)) session.cancelPhoto('这张照片没拍好，再说一次“帮我拍一下”吧。');
  },
  cancelled(request, notice) {
    if (!current(request)) return;
    cameraOpen = false;
    session.cancelPhoto(notice || undefined);
  }
};

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed right now */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && session.canTalk && wakeLock?.released !== false) keepAwake();
});

function start() {
  if (!token || !child) return boot();
  board.clear();
  $('overlay').hidden = true;
  if (debugMode) {
    session.audio.endAfterMs = Number($('debug-end-ms').value);
    $('debug-timing').textContent = '等待第一轮对话…';
  }
  session.start({ token, childId: child.id, canPhoto: hostCanPhoto(), debug: debugMode }); // inside the tap: unlocks sound
  keepAwake();
}
$('start').addEventListener('click', start);
$('retry').addEventListener('click', start);

if (debugMode) {
  $('app').classList.add('debug-on');
  $('debug-bar').hidden = false;
  let micListLoaded = false;
  async function refreshMicList(activeId = '') {
    try {
      const mics = await session.audio.listMicrophones();
      const select = $('debug-mic-select');
      const current = session.audio.deviceId || activeId || '';
      select.replaceChildren(new Option('默认麦', ''), ...mics.map(m => new Option(m.label, m.deviceId)));
      if (current && [...select.options].some(o => o.value === current)) select.value = current;
      micListLoaded = mics.some(m => m.label && m.label !== '麦克风');
    } catch { /* ignore */ }
  }
  const savedMic = store.get('debug.micDeviceId');
  if (savedMic) session.audio.deviceId = savedMic;
  session.audio.onMicStats = stats => {
    if (!micListLoaded && stats.device) refreshMicList(stats.deviceId);
    const dev = stats.device ? `${stats.device.slice(0, 18)} · ` : '';
    const lvl = stats.dbfs == null ? '等待音频帧' : `${Math.round(stats.dbfs)}dB / 门槛${Math.round(stats.threshold)}dB`;
    const flags = [stats.ctxState, stats.muted ? 'muted!' : '', stats.trackRate ? `${stats.trackRate}Hz` : '',
      stats.aec === false ? 'AEC关' : ''].filter(Boolean).join(',');
    debugMicText = `麦: ${dev}${lvl} (${flags})`;
    $('debug-mic').textContent = debugMicText;
    $('debug-mic').dataset.error = (stats.ctxState !== 'running' || stats.muted) ? 'true' : 'false';
    $('debug-mic').dataset.active = stats.speaking ? 'true' : 'false';
  };
  $('debug-mic-select').addEventListener('change', async () => {
    const id = $('debug-mic-select').value;
    session.audio.deviceId = id;
    store.set('debug.micDeviceId', id || null);
    if (!session.state.voiceInput) return;
    try { await session.audio.reopenMic(); } catch (error) {
      debugMicText = `麦异常: ${error?.name || 'Error'}: ${error?.message || ''}`;
      $('debug-mic').textContent = debugMicText;
      $('debug-mic').dataset.error = 'true';
    }
  });
  const savedEnd = store.get('debug.endAfterMs');
  if (savedEnd && [...$('debug-end-ms').options].some(option => option.value === savedEnd)) $('debug-end-ms').value = savedEnd;
  session.audio.endAfterMs = Number($('debug-end-ms').value);
  $('debug-end-ms').addEventListener('change', () => {
    const value = $('debug-end-ms').value;
    session.audio.endAfterMs = Number(value);
    store.set('debug.endAfterMs', value);
  });
  $('debug-aec').addEventListener('click', async () => {
    session.audio.processing = !session.audio.processing;
    $('debug-aec').textContent = session.audio.processing ? 'AEC: 开' : 'AEC: 关';
    try { await session.audio.reopenMic(); } catch (error) {
      debugMicText = `麦异常: ${error?.name || 'Error'}: ${error?.message || ''}`;
      $('debug-mic').textContent = debugMicText;
      $('debug-mic').dataset.error = 'true';
    }
  });
  $('debug-history-toggle').addEventListener('click', () => {
    $('debug-history').hidden = !$('debug-history').hidden;
  });
  $('debug-restart').addEventListener('click', () => {
    if (token && child) start();
  });
  $('debug-copy').addEventListener('click', async () => {
    const lines = [
      `小熊老师调试诊断 (${location.origin})`,
      `版本: ${formatBuild(session.state.build)}`,
      `${debugMicText}`,
      `前端判停 endAfterMs: ${session.audio.endAfterMs}ms | 状态: ${session.state.phase}`,
      ...(debugTimings.length ? ['最近轮次:', ...debugTimings.slice(0, 5).map(item => `- [${item.at}] ${item.line}`)] : ['最近轮次: 无'])
    ];
    const button = $('debug-copy');
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      button.textContent = '已复制';
    } catch {
      button.textContent = '复制失败';
    }
    setTimeout(() => { button.textContent = '复制诊断'; }, 1500);
  });
}

// Inside the Android app nothing but the system back gesture would leave the page: “结束” in the top bar (where the
// iPad app has it) and “返回” on the start screen close it.
function leave() {
  session.stop();
  try { host.close(); } catch { /* the back gesture still closes the screen */ }
}
if (host) {
  document.body.classList.add('hosted');
  for (const id of ['leave', 'sheet-leave']) { $(id).hidden = false; $(id).addEventListener('click', leave); }
}
$('orb').addEventListener('click', () => session.interrupt());
$('enroll-skip').addEventListener('click', () => session.skipEnrollment());
$('mute').addEventListener('click', () => session.setMuted(!session.state.muted));
$('suggestions').addEventListener('click', event => {
  const button = event.target.closest('.suggestion');
  if (button) session.say(button.textContent);
});

$('keyboard').addEventListener('click', () => {
  typing = !typing;
  $('input-bar').hidden = !typing;
  $('keyboard').setAttribute('aria-pressed', String(typing));
  if (typing) $('draft').focus();
});
$('input-bar').addEventListener('submit', event => {
  event.preventDefault();
  if (session.say($('draft').value)) $('draft').value = ''; // keep the text when the connection is down
});

// ---------- parent settings ----------

$('settings').addEventListener('click', () => {
  $('settings-info').textContent = child ? `这台设备已连接，当前是${child.name}（${child.grade} 年级）。` : '这台设备还没有连接。';
  $('switch-child').hidden = children.length < 2;
  $('settings-dialog').showModal();
});
$('close-settings').addEventListener('click', () => $('settings-dialog').close());
$('switch-child').addEventListener('click', () => {
  $('settings-dialog').close();
  session.stop();
  board.clear();
  pick();
});
$('disconnect').addEventListener('click', () => {
  session.stop();
  for (const key of ['token', 'child']) store.set(key, null);
  location.reload();
});

// The on-screen keyboard covers the bottom of the page on iPad; keep the whole app in the part that is visible.
// Set from the start too: in an Android WebView 100vh can come out as 0 when the view was laid out empty first.
const viewport = window.visualViewport;
const fit = () => {
  if (viewport && Math.abs(viewport.scale - 1) > 0.01) return; // pinch-zoomed: leave the page alone
  const height = viewport?.height || innerHeight;
  if (!height) return;
  document.documentElement.style.setProperty('--app-height', `${height}px`);
  scrollTo(0, 0);
};
viewport?.addEventListener('resize', fit);
addEventListener('resize', fit);
fit();

addEventListener('pagehide', () => session.stop());
render(session.state);
boot();
