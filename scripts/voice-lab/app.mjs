// The voice lab page: prompted recording (one WAV per prompt and speaker) and labelling captured conversation audio.
const $ = id => document.getElementById(id);
const KIND = {
  asr: ['识别', '照平常跟小熊老师说话的样子读，不用特别字正腔圆。'],
  pause: ['停顿', '在省略号的地方真的停下来想一想，再接着说完。测的是：停一下不能被当成说完了。'],
  short: ['短答', '就说这一两个字，像回答问题那样。'],
  noise: ['噪音', '不要说话，只发出括号里的声音。测的是：这种声音不能打断小熊。'],
  voice: ['声纹', '自然地说这句话。家里每个人都读一遍，用来测“只听孩子的声音”。'],
};
// The worklet posts 40 ms batches, and the mic runs a little behind the button: keep recording this long after the
// release so the last syllable is not cut off.
const POST_ROLL_MS = 120;
/** A take stops itself here, just under the lab server's 60 s limit for one upload. */
const MAX_TAKE_MS = 58_000;
let takeTimer = null;
/** One player for listening back: stopped before a new take, so the speakers never play into the mic. */
const player = new Audio();
const PAGE = 50;

/** A call to the lab's own server; network and server failures both become an Error with a message to show. */
async function api(path, init) {
  let response;
  try { response = await fetch(path, init); } catch { throw new Error('连不上实验室的服务（node scripts/voice-lab/server.mjs 还开着吗？）'); }
  const answer = await response.json().catch(() => null);
  if (!response.ok || !answer) throw new Error(answer?.error ?? `服务返回 ${response.status}`);
  return answer;
}

// ---- Tabs
for (const [tab, section] of [['tab-record', 'record'], ['tab-label', 'label']]) {
  $(tab).onclick = () => {
    for (const [other, otherSection] of [['tab-record', 'record'], ['tab-label', 'label']]) {
      $(other).setAttribute('aria-pressed', String(other === tab));
      $(otherSection).hidden = otherSection !== section;
    }
    if (section === 'label') { cancelTake(); if (!finishing) closeMic(); loadCaptured(); } // the mic is off while labelling
    else pauseRows(); // a conversation playing on the speakers must not end up in the next take
  };
}

// ---- Mic: 16 kHz PCM16 through the web teacher's worklet, with the same processing the teacher's mic uses.
// One mic at a time: an open still under way is shared, and one that finishes after the mic was closed (leaving the
// tab) stops what it opened instead of keeping it.
let mic = null, opening = null, micGeneration = 0, chunks = null, finishing = false;
function openMic() {
  if (mic) return Promise.resolve(mic);
  if (opening) return opening;
  const generation = micGeneration;
  let ctx = null, stream = null;
  const release = () => { for (const track of stream?.getTracks() ?? []) track.stop(); ctx?.close().catch(() => {}); };
  opening = (async () => {
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      await ctx.audioWorklet.addModule('/capture-worklet.mjs');
      if (generation !== micGeneration) throw new Error('麦克风已经关了');
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'capture');
      const sink = ctx.createGain(); sink.gain.value = 0;
      source.connect(node).connect(sink).connect(ctx.destination);
      node.port.onmessage = ({ data }) => {
        const samples = new Int16Array(data);
        let sum = 0; for (const v of samples) sum += v * v;
        const db = 10 * Math.log10(sum / samples.length / 32768 ** 2 + 1e-12);
        $('level').style.width = `${Math.max(0, Math.min(100, (db + 60) / 45 * 100))}%`;
        chunks?.push(samples);
      };
      mic = { ctx, stream, node };
      return mic;
    } catch (error) {
      release(); // a half-open mic would keep the recording light on
      throw error;
    } finally { opening = null; }
  })();
  return opening;
}

function closeMic() {
  micGeneration += 1; // an open under way gives up when it finishes
  if (mic) {
    mic.node.port.close(); mic.node.disconnect();
    for (const track of mic.stream.getTracks()) track.stop();
    mic.ctx.close().catch(() => {});
    mic = null;
  }
  $('level').style.width = '0';
}

function wavUrl(pcm) {
  const header = new DataView(new ArrayBuffer(44));
  const text = (at, s) => [...s].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); header.setUint32(4, 36 + pcm.byteLength, true); text(8, 'WAVE'); text(12, 'fmt ');
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, 16000, true); header.setUint32(28, 32000, true); header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  text(36, 'data'); header.setUint32(40, pcm.byteLength, true);
  return URL.createObjectURL(new Blob([header, pcm], { type: 'audio/wav' }));
}

// ---- Prompted recording
let prompts = [], index = 0, speaker = '', role = 'child';
/** The take just saved, to listen back to: only for the same reader and prompt. */
let lastTake = null;
const forgetTake = () => {
  if (!lastTake) return;
  player.pause(); player.removeAttribute('src'); player.load(); // let go of the old take before revoking it
  URL.revokeObjectURL(lastTake.url); lastTake = null;
};
/** Who is reading what, fixed when the button goes down: switching reader meanwhile cannot relabel the take. */
let take = null;
/** The button or Space is down; cleared on release, so a release while the mic is still opening is not lost. */
let pressed = false;
/** Counts presses: a take whose mic opened after a newer press began leaves that press alone. */
let press = 0;
const busy = () => Boolean(chunks || finishing || pressed);
/** Space started the take under way: its release ends it, wherever the focus went meanwhile. */
let spaceHeld = false;
/** Stops every player on the labelling list. */
const pauseRows = () => { for (const audio of document.querySelectorAll('#rows audio')) audio.pause(); };

/** Counts presses of 开始: only the newest one's answer (or error) is shown, so a slow older one never takes the card. */
let starting = 0;
$('load').onclick = async () => {
  $('record-error').textContent = '';
  if (busy()) return;
  const mine = ++starting;
  const name = $('speaker').value.trim().toLowerCase(); // the server files Kid1 and kid1 together
  const asRole = $('role').value; // read once: the prompts asked for are the ones recorded under this role
  if (!/^[\p{Letter}\p{Number}_-]{1,24}$/u.test(name)) { $('record-error').textContent = '先写一个名字（字母、数字或中文，不要空格）。'; return; }
  try { await openMic(); } catch (error) { if (mine === starting) $('record-error').textContent = `打不开麦克风：${error.message}`; return; }
  let answer;
  try { answer = await api(`/api/prompts?speaker=${encodeURIComponent(name)}&role=${asRole}`); }
  catch (error) {
    if (mine !== starting) return;
    // The card still belongs to the reader loaded before: the form shows that reader again, so a take is never theirs by mistake.
    if (speaker) { $('speaker').value = speaker; $('role').value = role; }
    $('record-error').textContent = `${error.message}${speaker ? `（还是 ${speaker} 在录）` : ' 再点一次“开始”。'}`;
    return;
  }
  if (mine !== starting) return; // a newer 开始 was pressed meanwhile: its answer decides
  if (busy()) { $('record-error').textContent = '正在录音，录完再点“开始”换人。'; return; }
  if (name !== speaker) forgetTake();
  speaker = name; role = asRole; $('speaker').value = name; $('role').value = asRole;
  prompts = answer.prompts;
  index = Math.max(0, prompts.findIndex(p => !p.done));
  $('prompt-card').hidden = false;
  show();
  $('rec').focus(); // so Space records straight away
};

function show() {
  const prompt = prompts[index];
  if (!prompt) return;
  const [name, hint] = KIND[prompt.kind];
  $('kind').textContent = name; $('kind-hint').textContent = hint;
  $('show').textContent = prompt.show ?? prompt.said;
  $('progress').textContent = `第 ${index + 1} / ${prompts.length} 句，已录 ${prompts.filter(p => p.done).length} 句`;
  $('play').disabled = !(lastTake && lastTake.speaker === speaker && lastTake.id === prompt.id);
  $('list').replaceChildren(...prompts.map((p, i) => {
    const button = document.createElement('button');
    button.textContent = `${p.done ? '✓ ' : ''}${p.show ?? p.said}`;
    button.className = `${p.done ? 'done' : ''} ${i === index ? 'current' : ''}`;
    button.onclick = () => { if (!busy()) { index = i; show(); $('rec').focus(); } };
    return button;
  }));
}

function resetButton() { $('rec').classList.remove('on'); $('rec').textContent = '按住说'; }

/** Whether the name and role fields still show the reader whose prompts are on the card. */
const readerShown = () => $('speaker').value.trim().toLowerCase() === speaker && $('role').value === role;

async function startTake() {
  if (busy() || !prompts[index]) return;
  if (!readerShown()) { $('rec-state').textContent = `名字或身份改了：先点“开始”换人（现在的卡片是 ${speaker} 的）。`; return; }
  const mine = ++press;
  pressed = true;
  take = { speaker, role, prompt: prompts[index] };
  try { await openMic(); await mic.ctx.resume(); } catch (error) {
    if (mine !== press) return; // a newer press owns the state now
    pressed = false; take = null; $('rec-state').textContent = `打不开麦克风：${error.message}`; return;
  }
  if (mine !== press) return;
  if (!pressed) { take = null; return; } // let go (or the window lost focus) while the mic was opening
  player.pause(); pauseRows();
  chunks = [];
  clearTimeout(takeTimer);
  takeTimer = setTimeout(() => { endTake(); $('rec-state').textContent = '一句最长 58 秒，已经自动停了。'; }, MAX_TAKE_MS);
  $('rec').classList.add('on'); $('rec').textContent = '在录…';
  $('rec-state').textContent = '说完松开。';
}

/** Drops the take in progress: the window lost focus, the pointer was taken away, or the page was hidden. */
function cancelTake() {
  if (finishing) return;
  const wasRecording = Boolean(chunks);
  pressed = false;
  if (!wasRecording) return;
  clearTimeout(takeTimer);
  chunks = null; take = null; resetButton();
  $('rec-state').textContent = '没录完（窗口切走了），这句没保存，再按住说一次。';
}

/** Ends the take, then saves it; the page stays busy until the save is over, so a retake cannot overtake it on disk. */
async function endTake() {
  pressed = false; spaceHeld = false;
  if (!chunks || finishing) return;
  clearTimeout(takeTimer);
  finishing = true;
  $('rec').textContent = '收尾…';
  try {
    await new Promise(resolve => setTimeout(resolve, POST_ROLL_MS));
    const taken = chunks, which = take; chunks = null; take = null;
    if ($('record').hidden) closeMic(); // moved to labelling during the post-roll: the mic goes off now
    if (!taken || !which) return;
    const bytes = taken.reduce((n, c) => n + c.byteLength, 0);
    const pcm = new Uint8Array(bytes); let at = 0;
    for (const c of taken) { pcm.set(new Uint8Array(c.buffer), at); at += c.byteLength; }
    if (bytes < 32000 * 0.3) { $('rec-state').textContent = '太短了，再按住说一次。'; return; }
    $('rec').textContent = '保存中…';
    try {
      await api(`/api/prompted?speaker=${encodeURIComponent(which.speaker)}&role=${which.role}&prompt=${which.prompt.id}`, { method: 'POST', body: pcm });
    } catch (error) { $('rec-state').textContent = `没保存上：${error.message} 再录一次。`; return; }
    which.prompt.done = true;
    forgetTake();
    lastTake = { speaker: which.speaker, id: which.prompt.id, url: wavUrl(pcm) };
    $('rec-state').textContent = `保存了（${(bytes / 32000).toFixed(1)} 秒）。不满意就再录一次，会覆盖。`;
    show();
  } finally {
    finishing = false;
    resetButton();
  }
}

$('rec').onpointerdown = event => { $('rec').setPointerCapture?.(event.pointerId); startTake(); };
$('rec').onpointerup = endTake;
$('rec').onpointercancel = cancelTake;
window.addEventListener('blur', cancelTake);
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelTake(); });

/** Space records only on the recording card, and not while typing a name or using another control. */
function spaceRecords(event) {
  if (event.code !== 'Space' || $('record').hidden || $('prompt-card').hidden) return false;
  const focused = document.activeElement;
  return !focused || focused === document.body || focused === $('rec') || !focused.matches('input, select, textarea, button, [contenteditable]');
}
document.addEventListener('keydown', event => {
  if (!spaceRecords(event)) return;
  event.preventDefault();
  if (!event.repeat && !busy()) { spaceHeld = true; startTake(); }
});
document.addEventListener('keyup', event => {
  if (event.code !== 'Space' || !(spaceHeld || spaceRecords(event))) return;
  event.preventDefault();
  endTake();
});
$('play').onclick = () => {
  if (!lastTake || busy()) return;
  player.pause(); player.src = lastTake.url; player.currentTime = 0;
  player.play().catch(() => {});
};
$('next').onclick = () => { if (!busy()) { index = Math.min(prompts.length - 1, index + 1); show(); $('rec').focus(); } };

// ---- Labelling captured conversation audio
const RESULT = { heard: '识别了', heard_nothing: '没听到字', cancelled: '客户端丢掉', other_voice: '不是孩子的声音', asr_error: '识别出错', dropped: '被打断' };
// The server pages the list (an export can be tens of thousands of sentences); this is what is loaded so far.
let captured = [], totals = { total: 0, labelled: 0, queued: 0 };
/** What was typed but not saved yet, by file, with a revision number: kept when the list is reloaded or paged. */
const drafts = new Map();
/** Files whose label is being saved: a row drawn again meanwhile shows it, and the answer lands in that row. */
const saving = new Set();
/** Labels saved from this page, numbered: a list fetched before a save finished shows the saved label anyway. */
let saves = 0;
const savedHere = new Map();
let listing = 0; // the newest list request; an older answer is dropped

/** Whether the first page for the filter now chosen is shown: until then, “more” would page through the old list. */
let pageReady = false, remaining = 0;
async function fetchPage({ after = '', refresh = false } = {}) {
  const mine = ++listing, since = saves;
  const query = new URLSearchParams({ limit: String(PAGE), todo: $('only-todo').checked ? '1' : '0' });
  if (after) query.set('after', after); // a cursor: labelling rows meanwhile does not shift it
  if (refresh) query.set('refresh', '1');
  for (const file of [...drafts.keys()].slice(0, 200)) query.append('keep', file); // an edit not saved yet stays listed
  const answer = await api(`/api/captured?${query}`);
  if (mine !== listing) return null;
  for (const sentence of answer.sentences) {
    const saved = savedHere.get(sentence.file);
    if (saved && saved.at > since) sentence.label = saved.label;
  }
  return answer;
}

/** The first page again. `refresh` reads the folder from disk again (entering the tab, 刷新); a filter change does not. */
async function loadCaptured({ refresh = true } = {}) {
  $('label-error').textContent = '';
  pageReady = false; $('more').disabled = true;
  let answer;
  try { answer = await fetchPage({ refresh }); } catch (error) { $('label-error').textContent = `${error.message} 点“刷新”再试。`; return; }
  if (!answer) return;
  captured = answer.sentences; totals = answer; remaining = answer.remaining;
  pauseRows(); // a player taken off the page would go on playing, out of reach
  $('rows').replaceChildren(...captured.map(row));
  pageReady = true;
  renderMore();
}
$('only-todo').onchange = () => loadCaptured({ refresh: false });
$('reload-captured').onclick = () => loadCaptured();
$('more').onclick = async () => {
  if (!pageReady) return;
  $('more').disabled = true;
  let answer;
  try { answer = await fetchPage({ after: captured.at(-1)?.file ?? '' }); } catch (error) { $('label-error').textContent = error.message; renderMore(); return; }
  if (!answer) return;
  const have = new Set(captured.map(s => s.file));
  const added = answer.sentences.filter(s => !have.has(s.file));
  captured.push(...added);
  totals = answer; remaining = answer.remaining;
  $('rows').append(...added.map(row)); // the rows already there keep their players and the text being typed
  renderMore();
};

function renderMore() {
  renderCount();
  $('more').hidden = remaining <= 0;
  $('more').disabled = !pageReady;
  $('more').textContent = `再显示 ${Math.min(PAGE, remaining)} 句（还有 ${remaining} 句）`;
}

function row(sentence) {
  const { meta } = sentence;
  const tr = document.createElement('tr');
  tr.dataset.file = sentence.file;
  if (sentence.label) tr.className = 'labelled';
  const audio = Object.assign(document.createElement('audio'), { controls: true, preload: 'none', src: `/audio?file=${encodeURIComponent(sentence.file)}` });
  audio.style.width = '140px';
  const when = document.createElement('td');
  const at = meta.startedAt ? new Date(meta.startedAt) : null;
  const stamp = at ? `${at.getMonth() + 1}-${at.getDate()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
  when.append(audio, document.createElement('br'), `${stamp} · ${meta.seconds ?? '?'} 秒`);
  const heard = document.createElement('td');
  const tags = [RESULT[meta.result] ?? meta.result, meta.endpoint === 'asr' && '识别服务判断说完', (meta.replyInProgress ?? meta.replying) && '小熊还在回复时开口',
    meta.voiceprint !== undefined && `声纹 ${meta.voiceprint}`, meta.voiceprintFailed && '声纹没算出来'].filter(Boolean);
  heard.append(...tags.map(text => Object.assign(document.createElement('span'), { className: 'tag', textContent: text })), document.createElement('br'), meta.text ?? meta.partial ?? '');
  const said = document.createElement('td');
  const draft = drafts.get(sentence.file);
  const input = Object.assign(document.createElement('input'), { type: 'text', value: draft?.said ?? sentence.label?.said ?? meta.text ?? '', placeholder: '没有说话就留空' });
  said.append(input);
  const who = document.createElement('td');
  const select = document.createElement('select');
  select.innerHTML = '<option value="child">孩子本人</option><option value="other">别人 / 电视</option>';
  select.value = draft?.speaker ?? sentence.label?.speaker ?? (meta.result === 'other_voice' ? 'other' : 'child');
  const save = Object.assign(document.createElement('button'), { className: 'save', textContent: sentence.label && !draft ? '已保存' : '保存',
    disabled: saving.has(sentence.file) });
  const edited = () => {
    drafts.set(sentence.file, { said: input.value, speaker: select.value, revision: (drafts.get(sentence.file)?.revision ?? 0) + 1 });
    save.textContent = '保存';
  };
  input.oninput = edited; select.onchange = edited;
  save.onclick = async () => {
    const { file } = sentence;
    if (saving.has(file)) return;
    saving.add(file); save.disabled = true;
    const revision = drafts.get(file)?.revision; // what is being saved; an edit meanwhile stays unsaved
    // The list may be reloaded or paged while this is saving: the answer goes to the row and sentence shown then.
    const liveRow = () => [...$('rows').children].find(r => r.dataset.file === file);
    const liveButton = () => liveRow()?.querySelector('button.save');
    try {
      const label = await api('/api/label', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file, said: input.value.trim(), speaker: select.value }) });
      const current = captured.find(s => s.file === file);
      if (!(current?.label ?? sentence.label)) totals.labelled += 1;
      sentence.label = label;
      if (current) current.label = label;
      savedHere.set(file, { at: ++saves, label });
      const button = liveButton();
      if (drafts.get(file)?.revision === revision) {
        drafts.delete(file);
        if (button) button.textContent = '已保存';
        if (liveRow()) liveRow().className = 'labelled';
      } else if (button) button.textContent = '保存'; // changed while saving: the newer words still need saving
      if (button) button.title = '';
      renderCount();
      // The row stays where it is (the list does not jump while labelling); 刷新 or 只看没标的 takes it away.
    } catch (error) {
      const button = liveButton();
      if (button) { button.textContent = '重试保存'; button.title = error.message; }
      $('label-error').textContent = `没保存上：${error.message}`;
    } finally {
      saving.delete(file);
      const button = liveButton();
      if (button) button.disabled = false;
    }
  };
  // Enter also picks a candidate in a Chinese input method: that one is not a save (Safari reports it as keyCode 229).
  input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) save.click(); };
  who.append(select, document.createElement('br'), save);
  tr.append(when, heard, said, who);
  return tr;
}
function renderCount() { $('label-count').textContent = `共 ${totals.total} 句，已标 ${totals.labelled} 句`; }

api('/api/info').then(answer => { $('root').textContent = `数据目录：${answer.root}`; }).catch(error => { $('root').textContent = error.message; });
