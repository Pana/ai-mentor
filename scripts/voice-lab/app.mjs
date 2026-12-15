// The voice lab page: prompted recording (one WAV per prompt and speaker) and labelling captured conversation audio.
const $ = id => document.getElementById(id);
const KIND = {
  asr: ['识别', '照平常跟小熊老师说话的样子读，不用特别字正腔圆。'],
  pause: ['停顿', '在省略号的地方真的停下来想一想，再接着说完。测的是：停一下不能被当成说完了。'],
  short: ['短答', '就说这一两个字，像回答问题那样。'],
  noise: ['噪音', '不要说话，只发出括号里的声音。测的是：这种声音不能打断小熊。'],
  voice: ['声纹', '自然地说这句话。家里每个人都读一遍，用来测“只听孩子的声音”。'],
};

// ---- Tabs
for (const [tab, section] of [['tab-record', 'record'], ['tab-label', 'label']]) {
  $(tab).onclick = () => {
    for (const [other, otherSection] of [['tab-record', 'record'], ['tab-label', 'label']]) {
      $(other).setAttribute('aria-pressed', String(other === tab));
      $(otherSection).hidden = otherSection !== section;
    }
    if (section === 'label') loadCaptured();
  };
}

// ---- Mic: 16 kHz PCM16 through the web teacher's worklet, with the same processing the teacher's mic uses.
let ctx = null, node = null, chunks = null, lastTake = null;
async function openMic() {
  if (node) return;
  ctx = new AudioContext({ latencyHint: 'interactive' });
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  await ctx.audioWorklet.addModule('/capture-worklet.mjs');
  const source = ctx.createMediaStreamSource(stream);
  node = new AudioWorkletNode(ctx, 'capture');
  const sink = ctx.createGain(); sink.gain.value = 0;
  source.connect(node).connect(sink).connect(ctx.destination);
  node.port.onmessage = ({ data }) => {
    const samples = new Int16Array(data);
    let sum = 0; for (const v of samples) sum += v * v;
    const db = 10 * Math.log10(sum / samples.length / 32768 ** 2 + 1e-12);
    $('level').style.width = `${Math.max(0, Math.min(100, (db + 60) / 45 * 100))}%`;
    chunks?.push(samples);
  };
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
$('load').onclick = async () => {
  $('record-error').textContent = '';
  speaker = $('speaker').value.trim(); role = $('role').value;
  if (!/^[\p{Letter}\p{Number}_-]{1,24}$/u.test(speaker)) { $('record-error').textContent = '先写一个名字（字母、数字或中文，不要空格）。'; return; }
  try { await openMic(); } catch (error) { $('record-error').textContent = `打不开麦克风：${error.message}`; return; }
  const answer = await (await fetch(`/api/prompts?speaker=${encodeURIComponent(speaker)}&role=${role}`)).json();
  prompts = answer.prompts;
  index = Math.max(0, prompts.findIndex(p => !p.done));
  $('prompt-card').hidden = false;
  show();
};

function show() {
  const prompt = prompts[index];
  if (!prompt) return;
  const [name, hint] = KIND[prompt.kind];
  $('kind').textContent = name; $('kind-hint').textContent = hint;
  $('show').textContent = prompt.show ?? prompt.said;
  $('progress').textContent = `第 ${index + 1} / ${prompts.length} 句，已录 ${prompts.filter(p => p.done).length} 句`;
  $('play').disabled = !lastTake || lastTake.id !== prompt.id;
  $('list').replaceChildren(...prompts.map((p, i) => {
    const button = document.createElement('button');
    button.textContent = `${p.done ? '✓ ' : ''}${p.show ?? p.said}`;
    button.className = `${p.done ? 'done' : ''} ${i === index ? 'current' : ''}`;
    button.onclick = () => { index = i; show(); };
    return button;
  }));
}

function startTake() {
  if (chunks || !prompts[index]) return;
  ctx.resume();
  chunks = [];
  $('rec').classList.add('on'); $('rec').textContent = '在录…';
  $('rec-state').textContent = '说完松开。';
}

async function endTake() {
  if (!chunks) return;
  const taken = chunks; chunks = null;
  $('rec').classList.remove('on'); $('rec').textContent = '按住说';
  const bytes = taken.reduce((n, c) => n + c.byteLength, 0);
  const pcm = new Uint8Array(bytes); let at = 0;
  for (const c of taken) { pcm.set(new Uint8Array(c.buffer), at); at += c.byteLength; }
  if (bytes < 32000 * 0.3) { $('rec-state').textContent = '太短了，再按住说一次。'; return; }
  const prompt = prompts[index];
  const response = await fetch(`/api/prompted?speaker=${encodeURIComponent(speaker)}&role=${role}&prompt=${prompt.id}`, { method: 'POST', body: pcm });
  if (!response.ok) { $('rec-state').textContent = `没保存上：${(await response.json()).error}`; return; }
  prompt.done = true;
  lastTake = { id: prompt.id, url: wavUrl(pcm) };
  $('rec-state').textContent = `保存了（${(bytes / 32000).toFixed(1)} 秒）。不满意就再录一次，会覆盖。`;
  show();
}

$('rec').onpointerdown = startTake;
$('rec').onpointerup = endTake;
$('rec').onpointerleave = endTake;
document.addEventListener('keydown', event => { if (event.code === 'Space' && !event.repeat && !$('prompt-card').hidden && document.activeElement?.tagName !== 'INPUT') { event.preventDefault(); startTake(); } });
document.addEventListener('keyup', event => { if (event.code === 'Space' && !$('prompt-card').hidden && document.activeElement?.tagName !== 'INPUT') { event.preventDefault(); endTake(); } });
$('play').onclick = () => { if (lastTake) new Audio(lastTake.url).play(); };
$('next').onclick = () => { index = Math.min(prompts.length - 1, index + 1); lastTake = null; show(); };

// ---- Labelling captured conversation audio
const RESULT = { heard: '识别了', heard_nothing: '没听到字', cancelled: '客户端丢掉', other_voice: '不是孩子的声音', asr_error: '识别出错', dropped: '被打断' };
let captured = [];
async function loadCaptured() {
  const answer = await (await fetch('/api/captured')).json();
  $('root').textContent = `数据目录：${answer.root}`;
  captured = answer.sentences;
  renderCaptured();
}
$('only-todo').onchange = renderCaptured;

function renderCaptured() {
  const todo = $('only-todo').checked;
  const labelled = captured.filter(s => s.label).length;
  $('label-count').textContent = `共 ${captured.length} 句，已标 ${labelled} 句`;
  const rows = captured.filter(s => !todo || !s.label).slice(0, 200).map(sentence => {
    const { meta } = sentence;
    const row = document.createElement('tr');
    if (sentence.label) row.className = 'labelled';
    const audio = Object.assign(document.createElement('audio'), { controls: true, preload: 'none', src: `/audio?file=${encodeURIComponent(sentence.file)}` });
    audio.style.width = '140px';
    const when = document.createElement('td');
    const at = meta.startedAt ? new Date(meta.startedAt) : null;
    const stamp = at ? `${at.getMonth() + 1}-${at.getDate()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
    when.append(audio, document.createElement('br'), `${stamp} · ${meta.seconds ?? '?'} 秒`);
    const heard = document.createElement('td');
    heard.innerHTML = `<span class="tag">${RESULT[meta.result] ?? meta.result}</span>${meta.endpoint === 'asr' ? '<span class="tag">识别服务判断说完</span>' : ''}${meta.replying ? '<span class="tag">小熊在说话时开口</span>' : ''}${meta.voiceprint !== undefined ? `<span class="tag">声纹 ${meta.voiceprint}</span>` : ''}<br>`;
    heard.append(meta.text ?? meta.partial ?? '');
    const said = document.createElement('td');
    const input = Object.assign(document.createElement('input'), { type: 'text', value: sentence.label?.said ?? meta.text ?? '', placeholder: '没有说话就留空' });
    said.append(input);
    const who = document.createElement('td');
    const select = document.createElement('select');
    select.innerHTML = '<option value="child">孩子本人</option><option value="other">别人 / 电视</option>';
    select.value = sentence.label?.speaker ?? (meta.result === 'other_voice' ? 'other' : 'child');
    const save = Object.assign(document.createElement('button'), { textContent: sentence.label ? '已保存' : '保存' });
    save.onclick = async () => {
      const response = await fetch('/api/label', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: sentence.file, said: input.value.trim(), speaker: select.value }) });
      if (response.ok) { sentence.label = await response.json(); save.textContent = '已保存'; row.className = 'labelled'; renderCount(); }
      else save.textContent = '保存失败';
    };
    input.onkeydown = event => { if (event.key === 'Enter') save.click(); };
    who.append(select, document.createElement('br'), save);
    row.append(when, heard, said, who);
    return row;
  });
  $('rows').replaceChildren(...rows);
}
function renderCount() { $('label-count').textContent = `共 ${captured.length} 句，已标 ${captured.filter(s => s.label).length} 句`; }

fetch('/api/captured').then(r => r.json()).then(answer => { $('root').textContent = `数据目录：${answer.root}`; });
