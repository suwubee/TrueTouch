/* 编曲台 UI: everything on screen. Talks to the song only through StudioCore.dispatch; one song object plus a little
 * view state; renders on change, and only the playhead, the step column and the level meter move every frame.
 * Global StudioUI (song(), dispatch(op), select(id), state(), undo(), redo()).
 */
(function (root) {
'use strict';

const C = root.StudioCore, A = root.StudioAudio;
const KEY = 'truetouch:studio:v1', HINT_KEY = 'truetouch:studio:v1:hint';
const UNDO_DEPTH = 50;
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MODE_NAMES = { major: '大调', minor: '小调' };
const SHAPE_NAMES = { flat: ['平', '每小节一样'], rise: ['渐强', '从轻到响一路上升'], arch: ['拱形', '中后段最响，结尾回落'], steps: ['阶梯', '每四小节上一个台阶'] };
const FILL_NAMES = { 0: '不加花', 4: '每 4 小节加花', 8: '每 8 小节加花' };
const NOTE_LENS = [[0.25, '十六分'], [0.5, '八分'], [0.75, '附点八分'], [1, '四分'], [1.5, '附点四分'], [2, '二分'], [4, '全音符']];
// what an instrument does when added with role 自动
const AUTO_ROLE = {
  cb: 'bass', tu: 'bass', bn: 'bass', pzz: 'bass', cello: 'ostinato', strs: 'pad', strs_va: 'chords', violin: 'double',
  hns: 'pad', org: 'pad', cha: 'pad', cho: 'pad', piano: 'chords', hp: 'arp', ce: 'arp', gl: 'double', xy: 'double',
  fl: 'double', pc: 'double', ob: 'double', eh: 'double', cl: 'double', tp: 'double', brs: 'chords', tb: 'chords', tim: 'timp',
};
const AUTO_VARIANT = { brs: 'stabs', tb: 'stabs' };

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clone = x => JSON.parse(JSON.stringify(x));
const r1 = x => Math.round(x * 10) / 10;
const pct = x => Math.round(x * 100) + '%';

// ---------------------------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------------------------
let song = null;
let past = [], future = [];
const view = {
  sel: null,            // selected track id
  noteLen: 0.5,         // piano roll note length in Q
  allNotes: false,      // piano roll: all twelve notes instead of the key's scale
  cue: 0,               // where play starts, in Q
  pop: null,            // open popover { kind, anchor, bar? }
  keepTempo: false,     // 一键风格 keeps the tempo
  grooveTempo: false,   // a groove change also takes the groove's tempo
  addRole: 'auto',      // 加乐器: the role a new instrument gets
};
let lay = { headW: 292, barW: 120, total: 0, vis: 0 };   // timeline geometry from the last render
let rollGeo = null;                                       // piano roll geometry from the last editor render
let stepCols = null, lastStep = -1;                       // drum grid columns for the playhead
const failedAt = new Map();                               // id → time a recording last failed
const reported = new Set();                               // load errors already shown

function track(id) { return song.tracks.find(t => t.id === id) || null; }
function selTrack() { return view.sel ? track(view.sel) : null; }
function M() { return C.METERS[song.meter]; }
function barQ() { return C.barQ(song.meter); }
function beatQ() { return M().barQ / M().beats; }
function famOf(t) { if (t.kind === 'drums') return 'drums'; const i = C.INSTRUMENTS[t.inst]; return i ? i.fam : 'str'; }
function famVar(f) { return 'var(--c-' + f + ')'; }
function idName(id) { return (C.INSTRUMENTS[id] && C.INSTRUMENTS[id].name) || (C.DRUM_VOICES[id] && C.DRUM_VOICES[id].name) || id; }
function mixOf(s) { const m = {}; for (const t of s.tracks) m[t.id] = { vol: t.vol, pan: t.pan }; return m; }
function noteName(m) { return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); }
function chordLabel(roman) {
  const c = C.chordInfo(roman, C.keyPc(song.key), song.mode);
  return c ? NOTE_NAMES[c.root] + (c.quality === 'min' ? 'm' : '') : '';
}
function tempoShown(s) { return s.meter === '6/8' ? s.bpm * 2 / 3 : s.bpm; }
function fileBase(title) { return (String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || '未命名').slice(0, 80); }
function errText(e) { return String((e && e.message) || e); }
function isTyping(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color'].includes(el.type);
}

// ---------------------------------------------------------------------------------------------------------------
// Changes: every edit goes through dispatch; snapshots for undo
// ---------------------------------------------------------------------------------------------------------------
function commit(ops) {
  let s = song;
  try { for (const op of ops) s = C.dispatch(s, op); }
  catch (e) { showMsg('没有改成：' + errText(e), 'error'); return false; }
  pushUndo();
  const before = new Set(song.tracks.map(t => t.id));
  const added = s.tracks.filter(t => !before.has(t.id));
  song = s;
  if (added.length) view.sel = (added.find(t => t.kind === 'drums') || added[added.length - 1]).id;
  afterChange();
  return true;
}
function pushUndo() {
  past.push(JSON.stringify(song));
  if (past.length > UNDO_DEPTH) past.shift();
  future = [];
}
function replaceSong(s, note) {
  pushUndo();
  song = s;
  view.sel = null;
  afterChange();
  if (note) showMsg(note, 'ok');
}
function undo() {
  if (!past.length) return;
  future.push(JSON.stringify(song));
  song = JSON.parse(past.pop());
  afterChange();
}
function redo() {
  if (!future.length) return;
  past.push(JSON.stringify(song));
  song = JSON.parse(future.pop());
  afterChange();
}
function fixSelection() {
  if (view.sel && track(view.sel)) return;
  const d = song.tracks.find(t => t.kind === 'drums');
  view.sel = d ? d.id : song.tracks.length ? song.tracks[0].id : null;
}
function afterChange() {
  fixSelection();
  if (!(view.cue >= 0 && view.cue < C.lengthQ(song))) view.cue = 0;
  save();
  sync(song);
  render();
}
// a live preview while a slider moves: audio only, the song is not changed
function preview(op) {
  try { sync(C.dispatch(song, op), true); } catch (e) { /* the commit on change reports it */ }
}

function save() { try { localStorage.setItem(KEY, JSON.stringify(song)); } catch (e) { /* private mode or full */ } }
function restore() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch (e) { return { song: null }; }
  if (!raw) return { song: null };
  try {
    const s = JSON.parse(raw);
    const p = C.validate(s);
    return p.length ? { song: null, bad: true } : { song: s };
  } catch (e) { return { song: null, bad: true }; }
}

// ---------------------------------------------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------------------------------------------
function sync(s, previewOnly) {
  try {
    const cp = C.compile(s);
    if (!previewOnly) {
      const now = Date.now();
      const ids = C.usedIds(s).filter(id => !(now - (failedAt.get(id) || -1e9) < 15000));
      A.ensure(ids).then(updateLoading, updateLoading);
    }
    A.setSong({ events: cp.events, lengthQ: cp.lengthQ, bpm: s.bpm });
    A.setMix(mixOf(s));
    updateLoading();
  } catch (e) { showMsg('声音没有更新：' + errText(e), 'error'); }
}

let loadDoneTimer = 0, loadCount = 0;
function updateLoading(done, total) {
  const el = $('loading');
  const pend = A.pending ? A.pending() : [];
  if (pend.length) {
    clearTimeout(loadDoneTimer); loadDoneTimer = 0;
    loadCount = Math.max(loadCount, pend.length);
    const names = pend.slice(0, 5).map(idName).join('、') + (pend.length > 5 ? ` 等 ${pend.length} 种` : '');
    const prog = typeof done === 'number' && typeof total === 'number' && total > 0 ? `（${done}/${total}）` : '';
    el.textContent = `正在载入声音${prog}：${names}。载入前这些声部先不出声，播放不用等。`;
    el.classList.remove('done');
    el.hidden = false;
  } else if (!el.hidden && !loadDoneTimer) {
    const errs = Object.keys(A.errors ? A.errors() : {});
    el.textContent = errs.length ? `声音载入完毕，${errs.length} 种没能载入：${errs.map(idName).join('、')}` : '声音都已就绪';
    el.classList.add('done');
    loadDoneTimer = setTimeout(() => { el.hidden = true; loadDoneTimer = 0; loadCount = 0; }, errs.length ? 8000 : 2500);
  }
}
function onLoadError(id, msg) {
  failedAt.set(id, Date.now());
  if (reported.has(id)) return;
  reported.add(id);
  showMsg(`「${idName(id)}」的声音没能载入：${msg}`, 'error');
}

function togglePlay() {
  if (A.playing) { A.stop(); }
  else {
    sync(song, true);
    if (!A.play(view.cue || 0)) showMsg('这个浏览器不能播放网页音频', 'error');
  }
  updatePlayBtn();
}
function updatePlayBtn() {
  const b = $('play'), on = !!A.playing;
  b.classList.toggle('on', on);
  b.setAttribute('aria-label', on ? '停止' : '播放');
}
function audition(id, m, v) {
  try { A.audition(id, m == null ? undefined : m, v == null ? 0.8 : v); } catch (e) { showMsg('试听失败：' + errText(e), 'error'); }
}
function auditionTrack(t) {
  if (t.kind === 'drums') {
    const r = t.rows.find(x => C.DRUM_VOICES[x.voice] && C.DRUM_VOICES[x.voice].low) || t.rows[0];
    if (r) audition(r.voice, null, 0.85);
  } else {
    const ns = C.trackNotes(song, t);
    audition(t.inst, ns.length ? ns[0][0] : null, 0.75);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------------------------
let msgTimer = 0;
function showMsg(text, kind, ms) {
  const el = $('msg');
  const body = Array.isArray(text)
    ? `<span>${esc(text[0])}<ul>${text.slice(1).map(x => `<li>${esc(x)}</li>`).join('')}</ul></span>`
    : `<span>${esc(text)}</span>`;
  el.innerHTML = body + '<button type="button" class="x" data-act="msgClose" aria-label="关闭消息">×</button>';
  el.className = 'msg ' + (kind || 'info');
  el.hidden = false;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(clearMsg, ms || (kind === 'error' ? 12000 : 5000));
}
function clearMsg() { const el = $('msg'); el.hidden = true; el.innerHTML = ''; }

// ---------------------------------------------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------------------------------------------
// rebuild a container's content, keeping scroll positions (its own and of inner [data-scroll] boxes) and focus
function rebuild(el, html, after) {
  const top = el.scrollTop, left = el.scrollLeft;
  const inner = {};
  el.querySelectorAll('[data-scroll]').forEach(x => { inner[x.dataset.scroll] = [x.scrollLeft, x.scrollTop]; });
  const a = document.activeElement;
  const fk = a && el.contains(a) && a.dataset ? a.dataset.k : null;
  el.innerHTML = html;
  if (after) after();
  el.scrollTop = top; el.scrollLeft = left;
  el.querySelectorAll('[data-scroll]').forEach(x => { const p = inner[x.dataset.scroll]; if (p) { x.scrollLeft = p[0]; x.scrollTop = p[1]; } });
  if (fk) { const f = el.querySelector(`[data-k="${CSS.escape(fk)}"]`); if (f) f.focus({ preventScroll: true }); }
}

function render() {
  renderTop();
  renderTimeline();
  renderEditor();
  renderPop();
  lastQ = NaN;
}

// a text field being typed in keeps what is typed
function setVal(el, v) { if (document.activeElement !== el && String(el.value) !== String(v)) el.value = v; }
function renderTop() {
  const six = song.meter === '6/8';
  setVal($('title'), song.title);
  $('tempoLbl').textContent = six ? '♩.=' : '♩=';
  $('tempoLbl').title = six ? '速度：每分钟附点四分音符数' : '速度：每分钟四分音符数';
  const tn = $('tempo'), tr = $('tempoRange');
  tn.min = tr.min = six ? 20 : 30; tn.max = tr.max = six ? 200 : 300;
  if (document.activeElement !== tn) tn.value = r1(tempoShown(song));
  tr.value = Math.round(tempoShown(song));
  $('meter').value = song.meter;
  $('key').value = song.key;
  $('mode').value = song.mode;
  $('bars').value = String(song.bars);
  const sw = $('swing');
  sw.value = song.swing; sw.disabled = six;
  $('swingOut').textContent = six ? '—' : pct(song.swing);
  $('undo').disabled = !past.length;
  $('redo').disabled = !future.length;
}

function computeLayout() {
  const tl = $('tl');
  const narrow = window.innerWidth <= 700;
  const headW = narrow ? 132 : 292;
  const vis = tl.clientWidth || window.innerWidth;
  const avail = Math.max(160, vis - headW - 2);
  const div = song.bars <= 8 ? song.bars : song.bars === 16 ? 8 : 12;
  const barW = Math.max(narrow ? 72 : 96, Math.floor(avail / div));
  return { headW, barW, narrow, vis, total: headW + barW * song.bars };
}

function instOptions(cur) {
  return C.FAMILIES.filter(f => f.id !== 'drums').map(f => {
    const opts = Object.values(C.INSTRUMENTS).filter(i => i.fam === f.id)
      .map(i => `<option value="${i.id}"${i.id === cur ? ' selected' : ''}>${esc(i.name)}</option>`).join('');
    return `<optgroup label="${esc(f.name)}">${opts}</optgroup>`;
  }).join('');
}
function roleVariantOptions(t) {
  return Object.values(C.ROLES).map(r => {
    const vs = C.variantsFor(r.id, song.meter);
    if (!vs.length) return '';
    return `<optgroup label="${esc(r.name)}">` + vs.map(v => {
      const val = r.id + '|' + v.id, on = t.role === r.id && t.variant === v.id;
      return `<option value="${val}"${on ? ' selected' : ''}>${esc(r.name + ' · ' + v.name)}</option>`;
    }).join('') + '</optgroup>';
  }).join('');
}
function trackKindText(t) {
  if (t.kind === 'drums') return '鼓';
  if (t.kind === 'melody') return '旋律';
  const r = C.ROLES[t.role]; return r ? r.name : t.role;
}

function renderTimeline() {
  lay = computeLayout();
  const { headW, barW, total, vis } = lay;
  const bars = song.bars, bq = barQ(), beatW = barW / M().beats;
  const tl = $('tl');
  tl.style.setProperty('--head-w', headW + 'px');
  const range = n => Array.from({ length: n }, (_, i) => i);
  const W = `style="width:${total}px"`;
  const cellsW = `style="width:${barW * bars}px"`;
  let h = '';
  // ruler
  h += `<div class="row ruler" ${W}><div class="hd">小节 · 点这里定起点</div><div class="cells" id="ruler" data-act="ruler" style="width:${barW * bars}px;--beatw:${beatW}px">` +
    range(bars).map(b => `<div class="rb${b % 4 === 0 ? ' phr' : ''}" style="width:${barW}px"><span>${b + 1}</span></div>`).join('') +
    `<div class="rhead${A.playing ? '' : ' cue'}" id="rulerHead"></div></div></div>`;
  // chords
  const tonic = song.mode === 'major' ? 'I' : 'i';
  h += `<div class="row lane chords" ${W}><div class="hd"><div class="lbl-row"><span class="lbl">和弦</span>` +
    `<button type="button" class="btn" id="progBtn" data-act="prog" data-k="progBtn" aria-haspopup="true">进行与配和弦 ▾</button></div></div>` +
    `<div class="cells" ${cellsW}>` + range(bars).map(b => {
      const c = song.chords[b];
      return `<button type="button" class="chord${c === tonic ? ' tonic' : ''}" style="width:${barW}px" id="chord-${b}" data-act="chord" data-bar="${b}" data-k="chord-${b}" aria-label="第 ${b + 1} 小节和弦 ${esc(c)}，点击更换" aria-haspopup="true"><b>${esc(c)}</b><small>${esc(chordLabel(c))}</small></button>`;
    }).join('') + '</div></div>';
  // intensity
  h += `<div class="row lane inten" ${W}><div class="hd"><div class="lbl-row"><span class="lbl">力度</span>` +
    `<button type="button" class="btn" id="shapeBtn" data-act="shape" data-k="shapeBtn" aria-haspopup="true">走向 ▾</button></div></div>` +
    `<div class="cells" id="intCells" ${cellsW}>` + range(bars).map(b => {
      const v = song.intensity[b];
      return `<button type="button" class="int" style="width:${barW}px" id="int-${b}" data-act="int" data-bar="${b}" data-k="int-${b}" aria-label="第 ${b + 1} 小节力度 ${pct(v)}，上下拖动或按方向键" title="力度 ${pct(v)}"><i style="height:${Math.max(2, v * 100)}%"></i></button>`;
    }).join('') + '</div></div>';
  // tracks
  for (const t of song.tracks) h += trackRow(t, bars, barW, W, cellsW);
  // under the tracks
  h += `<div class="tl-foot" style="width:${vis}px">` +
    `<button type="button" class="btn add" id="addBtn" data-act="add" data-k="addBtn" aria-haspopup="true">＋ 加乐器</button>` +
    `<button type="button" class="btn" id="orchBtn" data-act="orch" data-k="orchBtn" aria-haspopup="true">交响功能 ▾</button>` +
    `<span class="muted">点格子开关这一小节；点轨名试听并编辑。</span></div>`;
  h += `<div class="playhead${A.playing ? '' : ' cue'}" id="playhead"></div>`;
  const inner = $('tlInner');
  inner.style.width = total + 'px';
  // the scroll box (#tl) stays; only its inner content is replaced, with scroll and focus kept
  const top = tl.scrollTop, left = tl.scrollLeft;
  const a = document.activeElement;
  const fk = a && inner.contains(a) && a.dataset ? a.dataset.k : null;
  inner.innerHTML = h;
  tl.scrollTop = top; tl.scrollLeft = left;
  if (fk) { const f = inner.querySelector(`[data-k="${CSS.escape(fk)}"]`); if (f) f.focus({ preventScroll: true }); }
  drawPictures();
}

function trackRow(t, bars, barW, W, cellsW) {
  const fam = famOf(t), sel = t.id === view.sel;
  const id = esc(t.id);
  let l2;
  const vol = `<input type="range" min="0" max="1" step="0.01" value="${t.vol}" data-act="vol" data-track="${id}" data-k="vol-${id}" aria-label="${esc(t.name)} 音量" title="音量 ${pct(t.vol)}">`;
  if (t.kind === 'drums') {
    const g = t.groove && C.GROOVES[t.groove];
    const info = (g ? g.name : '自定义') + (t.edited ? ' · 已改' : '') + (t.fill ? ` · 每 ${t.fill} 小节加花` : '') + ` · ${t.rows.length} 行`;
    l2 = `<span class="info">${esc(info)}</span>${vol}`;
  } else if (t.kind === 'melody') {
    l2 = `<select data-act="inst" data-track="${id}" data-k="inst-${id}" aria-label="${esc(t.name)} 乐器">${instOptions(t.inst)}</select>` +
      `<span class="info">${t.notes.length} 个音</span>${vol}`;
  } else {
    l2 = `<select data-act="inst" data-track="${id}" data-k="inst-${id}" aria-label="${esc(t.name)} 乐器">${instOptions(t.inst)}</select>` +
      `<select data-act="rv" data-track="${id}" data-k="rv-${id}" aria-label="${esc(t.name)} 功能和型">${roleVariantOptions(t)}</select>${vol}`;
  }
  const cls = 'row track' + (sel ? ' sel' : '') + (t.mute ? ' muted' : '');
  let h = `<div class="${cls}" id="track-${id}" data-track="${id}" style="width:${lay.total}px;--fc:${famVar(fam)}">`;
  h += `<div class="hd" data-act="sel" data-track="${id}">` +
    `<div class="l1"><button type="button" class="nm" data-act="name" data-track="${id}" data-k="name-${id}" title="选中并试听">${esc(t.name || '（无名）')}<span class="kind">${esc(trackKindText(t))}</span></button>` +
    `<button type="button" class="tg m" data-act="mute" data-track="${id}" data-k="mute-${id}" aria-pressed="${t.mute}" title="静音" aria-label="${esc(t.name)} 静音">M</button>` +
    `<button type="button" class="tg s" data-act="solo" data-track="${id}" data-k="solo-${id}" aria-pressed="${t.solo}" title="独奏" aria-label="${esc(t.name)} 独奏">S</button>` +
    `<button type="button" class="del" data-act="del" data-track="${id}" data-k="del-${id}" title="删除这一轨" aria-label="删除 ${esc(t.name)}">×</button></div>` +
    `<div class="l2">${l2}</div></div>`;
  h += `<div class="cells" ${cellsW}><canvas class="pic" data-pic="${id}"></canvas>`;
  for (let b = 0; b < bars; b++) {
    const on = t.active[b];
    h += `<button type="button" class="cell ${on ? 'on' : 'off'}" style="width:${barW}px" id="cell-${id}-${b}" data-act="cell" data-track="${id}" data-bar="${b}" data-k="cell-${id}-${b}" aria-pressed="${on}" aria-label="${esc(t.name)} 第 ${b + 1} 小节${on ? '开' : '关'}"></button>`;
  }
  h += '</div></div>';
  return h;
}

let palette = null;
function readPalette() {
  const cs = getComputedStyle(document.documentElement), v = n => cs.getPropertyValue(n).trim();
  palette = { accent: v('--accent'), line: v('--line'), line2: v('--line2'), text: v('--text'), muted: v('--muted'), dim: v('--dim'),
    bg: v('--bg'), panel: v('--panel'), panel2: v('--panel2'), panel3: v('--panel3'), ok: v('--ok'), warn: v('--warn'), danger: v('--danger'), fam: {} };
  for (const f of ['drums', 'str', 'ww', 'br', 'kb', 'vo', 'mal']) palette.fam[f] = v('--c-' + f);
}
function sizeCanvas(cv, w, h) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2, 14000 / Math.max(1, w));
  cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr));
  cv.style.width = w + 'px'; cv.style.height = h + 'px';
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return g;
}
// drum rows shown low first (bass drums at the top of the grid and of the pictures), keeping their real index
function drumOrder(t) {
  return t.rows.map((r, i) => ({ r, i, low: !!(C.DRUM_VOICES[r.voice] && C.DRUM_VOICES[r.voice].low) }))
    .sort((a, b) => (b.low - a.low) || a.i - b.i);
}
function drawPictures() {
  if (!palette) readPalette();
  const bq = barQ(), bw = lay.barW;
  document.querySelectorAll('canvas[data-pic]').forEach(cv => {
    const t = track(cv.dataset.pic); if (!t) return;
    const w = bw * song.bars, h = cv.parentElement.clientHeight || 50;
    const g = sizeCanvas(cv, w, h), col = palette.fam[famOf(t)];
    const pad = 7, x = q => q / bq * bw;
    g.clearRect(0, 0, w, h);
    if (t.kind === 'drums') {
      const order = drumOrder(t), rowOf = {};
      const extra = ['snare', 'tomH', 'tomM', 'tomL', 'crash', 'osn', 'ocr'].filter(v => !t.rows.some(r => r.voice === v));
      order.forEach((o, k) => { rowOf[o.r.voice] = k; });
      let n = order.length;
      const hits = C.drumHits(song, t);
      for (const hh of hits) if (rowOf[hh.voice] === undefined && extra.includes(hh.voice)) rowOf[hh.voice] = n++;
      const rh = (h - 2 * pad) / Math.max(1, n);
      for (const hh of hits) {
        const k = rowOf[hh.voice]; if (k === undefined) continue;
        const low = C.DRUM_VOICES[hh.voice] && C.DRUM_VOICES[hh.voice].low;
        const y = pad + (k + 0.5) * rh, rad = Math.min(rh * 0.48, (low ? 1.9 : 1.2) + 1.6 * hh.v);
        g.globalAlpha = 0.35 + 0.65 * hh.v;
        g.fillStyle = col;
        g.beginPath(); g.arc(x(hh.t) + 3, y, Math.max(1, rad), 0, Math.PI * 2); g.fill();
      }
    } else {
      const ns = C.trackNotes(song, t);
      if (!ns.length) return;
      let lo = 127, hi = 0;
      for (const n of ns) { lo = Math.min(lo, n[0]); hi = Math.max(hi, n[0]); }
      if (hi - lo < 12) { const c = (hi + lo) / 2; lo = c - 6; hi = c + 6; }
      const sy = (h - 2 * pad) / (hi - lo);
      g.strokeStyle = col; g.lineCap = 'round'; g.lineWidth = 2;
      for (const n of ns) {
        const y = pad + (hi - n[0]) * sy, x0 = x(n[1]) + 2, x1 = Math.max(x0 + 1.5, x(n[1] + n[2]) - 1);
        g.globalAlpha = 0.45 + 0.55 * (n[3] == null ? 0.7 : n[3]);
        g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
      }
    }
    g.globalAlpha = 1;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------------------------------------------
function renderEditor() {
  const ed = $('editor'), t = selTrack();
  stepCols = null; lastStep = -1; rollGeo = null;
  if (!t) {
    rebuild(ed, `<div class="empty">还没有轨道。按时间线下面的 <b>＋ 加乐器</b>，先加一轨鼓。</div>`);
    return;
  }
  ed.style.setProperty('--fc', famVar(famOf(t)));
  const id = esc(t.id);
  let kind = t.kind === 'drums' ? '鼓' : t.kind === 'melody' ? '旋律' : '声部 · ' + trackKindText(t);
  let h = `<div class="ed-head"><span class="sw"></span><span class="kind">${esc(kind)}</span>` +
    `<label class="f"><span class="lbl">名称</span><input type="text" maxlength="40" value="${esc(t.name)}" data-act="ename" data-k="ename" autocomplete="off"></label>` +
    `<label class="f"><span class="lbl">音量</span><input type="range" min="0" max="1" step="0.01" value="${t.vol}" data-act="evol" data-k="evol"><output class="num muted" id="evolOut">${pct(t.vol)}</output></label>` +
    `<label class="f"><span class="lbl">声像</span><input type="range" min="-1" max="1" step="0.05" value="${t.pan}" data-act="epan" data-k="epan"><output class="num muted" id="epanOut">${panText(t.pan)}</output></label>` +
    `<button type="button" class="btn" data-act="mute" data-track="${id}" data-k="emute" aria-pressed="${t.mute}">静音</button>` +
    `<button type="button" class="btn" data-act="solo" data-track="${id}" data-k="esolo" aria-pressed="${t.solo}">独奏</button>` +
    `<button type="button" class="btn" data-act="del" data-track="${id}" data-k="edel">删除这一轨</button></div>`;
  h += '<div class="ed-body">' + (t.kind === 'drums' ? drumEditor(t) : t.kind === 'melody' ? melodyEditor(t) : partEditor(t)) + '</div>';
  rebuild(ed, h, () => {
    if (t.kind === 'drums') collectStepCols();
    else drawRoll(t);
  });
}
function panText(p) { return Math.abs(p) < 0.03 ? '中' : (p < 0 ? '左 ' : '右 ') + Math.round(Math.abs(p) * 100); }

function drumEditor(t) {
  const id = esc(t.id), steps = M().steps, per = steps / M().beats;
  const gs = C.groovesFor(song.meter), cur = t.groove && C.GROOVES[t.groove];
  let h = `<div class="tools"><span class="lbl muted">节奏型</span><div class="chips" role="group" aria-label="节奏型">` +
    gs.map(g => `<button type="button" class="chip" data-act="groove" data-groove="${g.id}" data-k="groove-${g.id}" aria-pressed="${t.groove === g.id}" title="${esc(g.about)}">${esc(g.name)}<span class="k">${g.kit === 'orch' ? '管弦' : '鼓组'}</span></button>`).join('') +
    '</div></div>';
  h += `<p class="about-line" id="grooveAbout">${grooveAboutHtml(t)}</p>`;
  h += `<div class="tools">` +
    `<label class="f"><span class="lbl">加花</span><select data-act="fill" data-k="fill">${[0, 4, 8].map(f => `<option value="${f}"${t.fill === f ? ' selected' : ''}>${FILL_NAMES[f]}</option>`).join('')}</select></label>` +
    `<label class="f"><input type="checkbox" data-act="grooveTempo" data-k="grooveTempo"${view.grooveTempo ? ' checked' : ''}>换节奏型时也用它的速度</label>` +
    (t.edited && cur ? `<button type="button" class="btn" data-act="restoreGroove" data-k="restoreGroove">恢复「${esc(cur.name)}」</button>` : '') +
    '</div>';
  // grid
  const beatNo = s => (s % per === 0 ? String(s / per + 1) : '·');
  const headCells = Array.from({ length: M().beats }, (_, b) => '<div class="beat">' +
    Array.from({ length: per }, (_, j) => `<span class="st" aria-hidden="true">${beatNo(b * per + j)}</span>`).join('') + '</div>').join('');
  h += `<div class="grid-wrap" data-scroll="grid"><div class="grid" role="grid" aria-label="鼓的格子，一小节">`;
  h += `<div class="grow head" aria-hidden="true"><span class="vname">拍</span><div class="steps">${headCells}</div><span class="rm"></span></div>`;
  for (const o of drumOrder(t)) {
    const v = C.DRUM_VOICES[o.r.voice], name = v ? v.name : o.r.voice;
    let cells = '';
    for (let b = 0; b < M().beats; b++) {
      cells += '<div class="beat">';
      for (let j = 0; j < per; j++) {
        const s = b * per + j, val = o.r.steps[s] || 0;
        const lv = val <= 0 ? 0 : val < 0.6 ? 1 : val < 0.9 ? 2 : 3;
        cells += `<button type="button" class="st lv${lv}" style="--v:${val}" id="step-${o.i}-${s}" data-act="step" data-track="${id}" data-row="${o.i}" data-step="${s}" data-k="step-${o.i}-${s}" aria-label="${esc(name)} 第 ${s + 1} 格 ${['关', '轻', '中', '重'][lv]}"><i></i></button>`;
      }
      cells += '</div>';
    }
    h += `<div class="grow${o.low ? ' low' : ''}" data-row="${o.i}">` +
      `<button type="button" class="vname" data-act="voice" data-voice="${esc(o.r.voice)}" data-k="voice-${o.i}" title="试听${o.low ? '（低音鼓，稳住拍子）' : ''}">${o.low ? '<b class="lowtag">低</b>' : ''}${esc(name)}</button>` +
      `<div class="steps">${cells}</div>` +
      `<button type="button" class="rm" data-act="rmrow" data-track="${id}" data-row="${o.i}" data-k="rm-${o.i}" aria-label="删除 ${esc(name)} 这一行">×</button></div>`;
  }
  h += '</div></div>';
  // add a row
  const have = new Set(t.rows.map(r => r.voice));
  const vs = Object.values(C.DRUM_VOICES).filter(v => !have.has(v.id)).sort((a, b) => (!!b.low - !!a.low));
  const grp = (kit, label) => {
    const o = vs.filter(v => v.kit === kit).map(v => `<option value="${v.id}">${esc(v.name)}${v.low ? '（低音鼓）' : ''}</option>`).join('');
    return o ? `<optgroup label="${label}">${o}</optgroup>` : '';
  };
  h += `<div class="tools" style="margin-top:10px">` +
    (vs.length ? `<label class="f"><span class="lbl">加一行</span><select id="addVoice" data-k="addVoice">${grp('kit', '鼓组（合成）')}${grp('orch', '管弦打击')}</select></label>` +
      `<button type="button" class="btn" data-act="addrow" data-track="${id}" data-k="addrow">加这一行</button>` : '') +
    `<span class="muted">点一格：轻 → 中 → 重 → 关；右键或长按清掉。${t.fill ? `每 ${t.fill} 小节的最后一小节自动加花，下一小节第一拍加镲。` : ''}</span></div>`;
  return h;
}
function grooveAboutHtml(t, g) {
  const cur = t.groove && C.GROOVES[t.groove];
  if (g && g !== cur) return `<b>${esc(g.name)}</b>：${esc(g.about)}`;
  return (cur ? esc(cur.about) : '自定义的鼓：一行一件鼓，每格一个十六分音符。') + (t.edited ? ' <span class="tag">已改动</span>' : '');
}
// hovering or focusing a groove chip shows what it plays; leaving shows the current one again
function onGrooveHover(e) {
  const ab = $('grooveAbout'), t = selTrack();
  if (!ab || !t || t.kind !== 'drums') return;
  const chip = e.type === 'mouseout' || e.type === 'focusout' ? null : e.target.closest('[data-act="groove"]');
  ab.innerHTML = grooveAboutHtml(t, chip ? C.GROOVES[chip.dataset.groove] : null);
}
function collectStepCols() {
  stepCols = [];
  const steps = M().steps;
  for (let s = 0; s < steps; s++) stepCols.push($('editor').querySelectorAll(`.st[data-step="${s}"]`));
}

function melodyEditor(t) {
  const id = esc(t.id);
  const src = t.source || '';
  const srcText = src.startsWith('gen:') ? `按规则生成，种子 ${src.slice(4)}` : src === 'manual' ? '手写或改过' : src;
  let h = `<div class="tools">` +
    `<button type="button" class="btn" data-act="gen" data-track="${id}" data-k="gen">按规则生成</button>` +
    `<button type="button" class="btn" data-act="again" data-track="${id}" data-k="again">再来一条</button>` +
    `<button type="button" class="btn" data-act="clear" data-track="${id}" data-k="clear"${t.notes.length ? '' : ' disabled'}>清空</button>` +
    `<label class="f"><span class="lbl">乐器</span><select data-act="einst" data-track="${id}" data-k="einst">${instOptions(t.inst)}</select></label>` +
    `<span class="muted">来源：${esc(srcText)} · ${t.notes.length} 个音</span></div>`;
  h += `<div class="tools"><span class="lbl muted">音长</span><div class="lens" role="group" aria-label="新音符的长度">` +
    NOTE_LENS.map(([q, n]) => `<button type="button" class="btn" data-act="len" data-len="${q}" data-k="len-${q}" aria-pressed="${view.noteLen === q}">${n}</button>`).join('') + '</div>' +
    `<label class="f"><input type="checkbox" data-act="allNotes" data-k="allNotes"${view.allNotes ? ' checked' : ''}>显示全部十二个音</label></div>`;
  h += rollShell('roll');
  h += `<p class="muted" style="margin:6px 0 0">点空白处加一个音（${esc(lenName(view.noteLen))}），点音符删掉它；点左边的音名试听。</p>`;
  return h;
}
function lenName(q) { const e = NOTE_LENS.find(x => x[0] === q); return e ? e[1] : q + ' 拍'; }
function rollShell(kind) {
  return `<div class="roll"><canvas class="keys" data-act="keys"></canvas><div class="roll-scroll" data-scroll="${kind}"><div class="roll-inner">` +
    `<canvas class="rollc" data-act="${kind === 'roll' ? 'roll' : 'proll'}" aria-label="${kind === 'roll' ? '钢琴卷帘：点击加音或删音' : '这个声部演奏的音'}"></canvas>` +
    `<div class="rollhead" id="rollhead"></div></div></div></div>`;
}

function partEditor(t) {
  const id = esc(t.id);
  const roles = Object.values(C.ROLES).filter(r => C.variantsFor(r.id, song.meter).length);
  const vs = C.variantsFor(t.role, song.meter);
  const mels = song.tracks.filter(x => x.kind === 'melody');
  let h = `<div class="tools">` +
    `<label class="f"><span class="lbl">乐器</span><select data-act="einst" data-track="${id}" data-k="einst">${instOptions(t.inst)}</select></label>` +
    `<label class="f"><span class="lbl">功能</span><select data-act="role" data-track="${id}" data-k="role">${roles.map(r => `<option value="${r.id}"${r.id === t.role ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>` +
    `<label class="f"><span class="lbl">型</span><select data-act="variant" data-track="${id}" data-k="variant">${vs.map(v => `<option value="${v.id}"${v.id === t.variant ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select></label>` +
    `<div class="oct" role="group" aria-label="八度"><span class="lbl muted">八度</span>` +
    `<button type="button" class="btn" data-act="oct" data-d="-1" data-track="${id}" data-k="oct-down" aria-label="低一个八度"${t.octave <= -2 ? ' disabled' : ''}>−</button>` +
    `<span class="num">${t.octave > 0 ? '+' : ''}${t.octave}</span>` +
    `<button type="button" class="btn" data-act="oct" data-d="1" data-track="${id}" data-k="oct-up" aria-label="高一个八度"${t.octave >= 2 ? ' disabled' : ''}>＋</button></div>`;
  if (t.role === 'double') {
    h += mels.length
      ? `<label class="f"><span class="lbl">叠哪条旋律</span><select data-act="of" data-track="${id}" data-k="of">${mels.map(m => `<option value="${esc(m.id)}"${m.id === t.of ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>`
      : '<span class="muted">还没有旋律轨，这一轨暂时不出声。</span>';
  }
  h += '</div>';
  const n = C.trackNotes(song, t).length;
  h += `<p class="about-line">${esc(C.INSTRUMENTS[t.inst] ? C.INSTRUMENTS[t.inst].name : t.inst)}，${esc(trackKindText(t))} · ${esc((vs.find(v => v.id === t.variant) || {}).name || t.variant)}：按每小节的和弦自动写出 ${n} 个音（下图）。改和弦、拍子或开关，这里跟着变。</p>`;
  h += rollShell('proll');
  return h;
}

// piano roll (melody: editable, rows from the key's scale; part: read-only, chromatic rows of what it plays)
function drawRoll(t) {
  const ed = $('editor');
  const cv = ed.querySelector('canvas.rollc'), kc = ed.querySelector('canvas.keys');
  if (!cv || !kc) return;
  if (!palette) readPalette();
  const editable = t.kind === 'melody';
  const L = C.lengthQ(song), bq = barQ(), btq = beatQ();
  const tonic = C.keyPc(song.key), scale = new Set(C.SCALES[song.mode].map(s => (s + tonic) % 12));
  const notes = editable ? t.notes.map(n => [n[0], n[1], n[2], n[3]]) : C.trackNotes(song, t);
  const I = C.INSTRUMENTS[t.inst] || { range: [21, 108] };
  let lo, hi;
  const ms = notes.map(n => n[0]);
  if (editable) {
    // a fixed window per instrument, widened only by notes outside it, so adding a note never shifts the rows
    hi = Math.min(I.range[1], 88); lo = Math.max(I.range[0], 55);
    if (hi - lo < 24) lo = Math.max(I.range[0], hi - 26);
    lo = Math.min(lo, ...ms); hi = Math.max(hi, ...ms);
  } else if (ms.length) {
    lo = Math.min(...ms) - 1; hi = Math.max(...ms) + 1;
  } else { lo = 48; hi = 72; }
  const has = new Set(ms);
  const rows = [];
  for (let m = hi; m >= lo; m--) if (!editable || view.allNotes || scale.has(m % 12) || has.has(m)) rows.push(m);
  const rowIdx = new Map(rows.map((m, i) => [m, i]));
  const rowH = editable ? (view.allNotes ? 13 : 18) : clamp(Math.floor(150 / Math.max(1, rows.length)), 5, 12);
  const headH = 18, stepW = editable ? (song.bars >= 32 ? 10 : 14) : (song.bars >= 32 ? 6 : 9);
  const qW = stepW * 4, W = Math.ceil(L * qW) + 1, H = headH + rows.length * rowH;
  const g = sizeCanvas(cv, W, H), k = sizeCanvas(kc, 46, H);
  const col = palette.fam[famOf(t)];
  // background rows
  g.fillStyle = palette.bg; g.fillRect(0, 0, W, H);
  rows.forEach((m, i) => {
    const y = headH + i * rowH, pc = m % 12;
    const black = [1, 3, 6, 8, 10].includes(pc);
    g.fillStyle = !scale.has(pc) ? '#0c0e11' : black ? '#15181d' : (i % 2 ? '#14171b' : '#171a1f');
    g.fillRect(0, y, W, rowH);
    if (pc === tonic) { g.fillStyle = 'rgba(255,255,255,0.025)'; g.fillRect(0, y, W, rowH); }
    g.fillStyle = pc === 0 ? palette.line2 : 'rgba(255,255,255,0.03)';
    g.fillRect(0, y + rowH - 1, W, 1);
  });
  // grid lines: steps (melody only), beats, bars
  for (let q = 0; q <= L + 1e-9; q += 0.25) {
    const x = Math.round(q * qW) + 0.5, isBar = Math.abs(q / bq - Math.round(q / bq)) < 1e-6, isBeat = Math.abs(q / btq - Math.round(q / btq)) < 1e-6;
    if (!isBar && !isBeat && !editable) continue;
    g.fillStyle = isBar ? palette.line2 : isBeat ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.025)';
    g.fillRect(x - 0.5, headH, isBar ? 1.5 : 1, H - headH);
  }
  // chord strip
  g.fillStyle = palette.panel; g.fillRect(0, 0, W, headH);
  g.font = '11px ' + getComputedStyle(document.body).fontFamily; g.textBaseline = 'middle';
  for (let b = 0; b < song.bars; b++) {
    const x = b * bq * qW;
    g.fillStyle = palette.line2; g.fillRect(x, 0, 1, headH);
    g.fillStyle = t.active[b] ? palette.muted : palette.dim;
    g.fillText(`${b + 1}  ${song.chords[b]} ${chordLabel(song.chords[b])}`, x + 4, headH / 2 + 1);
    if (!t.active[b]) { g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(x, headH, bq * qW, H - headH); }
  }
  // notes
  for (const n of notes) {
    const i = rowIdx.get(n[0]); if (i === undefined) continue;
    const x = n[1] * qW, w = Math.max(3, n[2] * qW - 1), y = headH + i * rowH;
    const bar = Math.floor(n[1] / bq + 1e-6), on = t.active[bar];
    g.globalAlpha = on ? 0.55 + 0.45 * (n[3] == null ? 0.75 : n[3]) : 0.3;
    g.fillStyle = col;
    roundRect(g, x + 0.5, y + 1, w, Math.max(2, rowH - 2), Math.min(4, rowH / 3)); g.fill();
    g.globalAlpha = 1;
  }
  // keys column
  k.fillStyle = palette.panel2; k.fillRect(0, 0, 46, H);
  k.font = (rowH >= 12 ? '10px ' : '8px ') + getComputedStyle(document.body).fontFamily; k.textBaseline = 'middle';
  rows.forEach((m, i) => {
    const y = headH + i * rowH, pc = m % 12;
    const black = [1, 3, 6, 8, 10].includes(pc);
    k.fillStyle = black ? '#20242b' : '#272c34'; k.fillRect(0, y, 46, rowH - 1);
    if (pc === 0 || rowH >= 12 || m === lo || m === hi) {
      k.fillStyle = pc === 0 ? palette.text : scale.has(pc) ? palette.muted : palette.dim;
      k.font = (pc === 0 ? '600 ' : '') + (rowH >= 12 ? '10px ' : '8px ') + getComputedStyle(document.body).fontFamily;
      k.fillText(noteName(m), 5, y + rowH / 2);
    }
  });
  rollGeo = { t: t.id, rows, rowH, headH, qW, L, editable, W, H };
  const ph = $('rollhead'); if (ph) ph.style.left = '0px';
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) { g.roundRect(x, y, w, h, r); return; }
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function rollHit(e, cv) {
  if (!rollGeo) return null;
  const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  if (y < rollGeo.headH) return { head: true, q: x / rollGeo.qW };
  const i = Math.floor((y - rollGeo.headH) / rollGeo.rowH);
  if (i < 0 || i >= rollGeo.rows.length) return null;
  return { m: rollGeo.rows[i], q: x / rollGeo.qW };
}

// ---------------------------------------------------------------------------------------------------------------
// Popovers
// ---------------------------------------------------------------------------------------------------------------
function openPop(kind, anchorK, extra) {
  if (view.pop && view.pop.kind === kind && view.pop.anchor === anchorK) { closePop(); return; }
  view.pop = Object.assign({ kind, anchor: anchorK }, extra || {});
  renderPop();
  const first = $('pop').querySelector('button:not(:disabled),select,input');
  if (first) first.focus({ preventScroll: true });
}
function closePop(refocus) {
  if (!view.pop) return;
  const a = view.pop.anchor;
  view.pop = null;
  renderPop();
  if (refocus) { const el = document.querySelector(`[data-k="${CSS.escape(a)}"]`); if (el) el.focus({ preventScroll: true }); }
}
function renderPop() {
  const pop = $('pop');
  if (!view.pop) { pop.hidden = true; pop.innerHTML = ''; return; }
  const p = view.pop;
  let h = '', w = '';
  if (p.kind === 'template') {
    w = '';
    h = `<div class="pop-h">一键风格 <small>换掉除旋律以外的所有轨</small></div>` +
      `<div class="tools"><label class="f"><input type="checkbox" data-act="keepTempo" data-k="keepTempo"${view.keepTempo ? ' checked' : ''}>保持现在的速度</label></div><div class="items">` +
      Object.values(C.TEMPLATES).map(tp => `<button type="button" class="item" data-act="tpl" data-template="${tp.id}" id="tpl-${tp.id}"><b>${esc(tp.name)}</b><span>${esc(tp.about)}</span><em>${Object.keys(tp.meters).join(' · ')} 拍</em></button>`).join('') + '</div>';
  } else if (p.kind === 'orch') {
    h = `<div class="pop-h">交响功能 <small>加几轨，原来的都保留</small></div><div class="items">` +
      Object.values(C.ORCH).map(o => {
        const off = o.needsMelody && !song.tracks.some(t => t.kind === 'melody');
        return `<button type="button" class="item" data-act="orchItem" data-orch="${o.id}" id="orch-${o.id}"${off ? ' disabled title="需要一条旋律轨"' : ''}><b>${esc(o.name)}</b><span>${esc(o.about)}</span></button>`;
      }).join('') + '</div>';
  } else if (p.kind === 'add') {
    w = 'w-l';
    const roleOpts = `<option value="auto"${view.addRole === 'auto' ? ' selected' : ''}>自动（按乐器）</option>` +
      Object.values(C.ROLES).map(r => `<option value="${r.id}"${view.addRole === r.id ? ' selected' : ''}>${esc(r.name)}</option>`).join('') +
      `<option value="melody"${view.addRole === 'melody' ? ' selected' : ''}>旋律（空白，自己写）</option>`;
    h = `<div class="pop-h">加乐器 <small>先选鼓：一个节奏型加一轨</small></div>` +
      `<section class="fam drums" style="--fc:${famVar('drums')}"><h4>鼓 · ${esc(song.meter)} 的节奏型</h4><div class="chips">` +
      C.groovesFor(song.meter).map(g => `<button type="button" class="chip" data-act="addDrums" data-groove="${g.id}" id="add-drums-${g.id}" title="${esc(g.about)}"><b>${esc(g.name)}</b><small>${g.kit === 'orch' ? '管弦打击 · ' : '鼓组 · '}${esc(g.about)}</small></button>`).join('') +
      '</div></section>' +
      `<div class="tools" style="margin-top:12px"><label class="f"><span class="lbl">新乐器的功能</span><select data-act="addRole" data-k="addRole">${roleOpts}</select></label></div>` +
      C.FAMILIES.filter(f => f.id !== 'drums').map(f => `<section class="fam" style="--fc:${famVar(f.id)}"><h4>${esc(f.name)}</h4><div class="chips">` +
        Object.values(C.INSTRUMENTS).filter(i => i.fam === f.id).map(i => `<button type="button" class="chip" data-act="addInst" data-inst="${i.id}" id="add-${i.id}">${esc(i.name)}</button>`).join('') +
        '</div></section>').join('');
  } else if (p.kind === 'chord') {
    w = 'w-s';
    const cur = song.chords[p.bar];
    h = `<div class="pop-h">第 ${p.bar + 1} 小节的和弦 <small>${esc(song.key)} ${MODE_NAMES[song.mode]}</small></div><div class="chordgrid">` +
      C.CHORD_NAMES[song.mode].map(c => `<button type="button" class="item${c === cur ? ' cur' : ''}" data-act="setChord" data-chord="${esc(c)}" data-bar="${p.bar}"><b>${esc(c)}</b><span>${esc(chordLabel(c))}</span></button>`).join('') + '</div>';
  } else if (p.kind === 'prog') {
    const hasMel = song.tracks.some(t => t.kind === 'melody' && t.notes.length);
    h = `<div class="pop-h">和弦进行 <small>平铺到 ${song.bars} 小节</small></div><div class="items">` +
      `<button type="button" class="item" data-act="harm"${hasMel ? '' : ' disabled'}><b>自动配和弦</b><span>${hasMel ? '按旋律的音配和弦，首尾落在主和弦' : '需要一条有音符的旋律'}</span></button>` +
      Object.values(C.PROGRESSIONS).map(pr => `<button type="button" class="item" data-act="applyProg" data-prog="${pr.id}"><b>${esc(pr.name)}</b><span>${esc(pr.chords.join(' – '))}${pr.mode !== song.mode ? `（${MODE_NAMES[pr.mode]}进行，换成${MODE_NAMES[song.mode]}）` : ''}</span></button>`).join('') + '</div>';
  } else if (p.kind === 'shape') {
    w = 'w-s';
    h = `<div class="pop-h">力度走向</div><div class="items">` +
      Object.keys(SHAPE_NAMES).map(s => `<button type="button" class="item" data-act="applyShape" data-shape="${s}"><b>${SHAPE_NAMES[s][0]}</b><span>${SHAPE_NAMES[s][1]}</span></button>`).join('') + '</div>';
  }
  pop.className = 'pop ' + w;
  const a = document.activeElement, fk = a && pop.contains(a) && a.dataset ? a.dataset.k : null, st = pop.scrollTop;
  pop.innerHTML = h;
  pop.setAttribute('aria-label', (pop.querySelector('.pop-h') || {}).textContent || '');
  pop.hidden = false;
  pop.scrollTop = st;
  if (fk) { const f = pop.querySelector(`[data-k="${CSS.escape(fk)}"]`); if (f) f.focus({ preventScroll: true }); }
  placePop();
}
function placePop() {
  const pop = $('pop');
  if (!view.pop || pop.hidden) return;
  const a = document.querySelector(`[data-k="${CSS.escape(view.pop.anchor)}"]`);
  const r = a ? a.getBoundingClientRect() : { left: 8, right: 8, top: 60, bottom: 60 };
  const pw = pop.offsetWidth, ph = pop.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
  let left = clamp(r.left, 8, Math.max(8, vw - pw - 8));
  let top = r.bottom + 6;
  if (top + ph > vh - 8) top = r.top - ph - 6 >= 8 ? r.top - ph - 6 : Math.max(8, vh - ph - 8);
  pop.style.left = left + 'px'; pop.style.top = top + 'px';
}

// ---------------------------------------------------------------------------------------------------------------
// Event handlers
// ---------------------------------------------------------------------------------------------------------------
function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act, tid = el.dataset.track;
  const t = tid ? track(tid) : null;
  switch (act) {
    case 'msgClose': clearMsg(); return;
    case 'sel':
      if (e.target.closest('select,input')) return;
      select(tid); return;
    case 'name': select(tid); if (t) auditionTrack(t); return;
    case 'mute': if (t) commit([{ op: 'updateTrack', id: t.id, mute: !t.mute }]); return;
    case 'solo': if (t) commit([{ op: 'updateTrack', id: t.id, solo: !t.solo }]); return;
    case 'del': if (t) { commit([{ op: 'removeTrack', id: t.id }]); showMsg(`删掉了「${t.name}」，可以撤销`, 'info'); } return;
    case 'cell': if (t) commit([{ op: 'toggleActive', id: t.id, bar: +el.dataset.bar }]); return;
    case 'ruler': {
      const r = el.getBoundingClientRect();
      const bt = beatQ(), q = clamp(Math.floor((e.clientX - r.left) / lay.barW * barQ() / bt + 1e-6) * bt, 0, C.lengthQ(song) - bt);
      view.cue = Math.max(0, q);
      if (A.playing) A.play(view.cue);
      lastQ = NaN;
      return;
    }
    case 'chord': openPop('chord', el.dataset.k, { bar: +el.dataset.bar }); return;
    case 'prog': openPop('prog', 'progBtn'); return;
    case 'shape': openPop('shape', 'shapeBtn'); return;
    case 'add': openPop('add', 'addBtn'); return;
    case 'orch': openPop('orch', 'orchBtn'); return;
    case 'int': return;   // pointer handlers and keys do the work
    // popover items
    case 'tpl': closePop(); if (commit([{ op: 'applyTemplate', id: el.dataset.template, keepTempo: view.keepTempo }])) showMsg(`换成了「${C.TEMPLATES[el.dataset.template].name}」`, 'ok'); return;
    case 'orchItem': closePop(); if (commit([{ op: 'applyOrch', id: el.dataset.orch }])) showMsg(`加上了「${C.ORCH[el.dataset.orch].name}」`, 'ok'); return;
    case 'addDrums': closePop(); if (commit([{ op: 'addTrack', kind: 'drums', groove: el.dataset.groove }]) && selTrack()) auditionTrack(selTrack()); return;
    case 'addInst': closePop(); addInstrument(el.dataset.inst); return;
    case 'setChord': closePop(true); commit([{ op: 'setChord', bar: +el.dataset.bar, chord: el.dataset.chord }]); return;
    case 'applyProg': closePop(); commit([{ op: 'applyProgression', id: el.dataset.prog }]); return;
    case 'harm': closePop(); if (commit([{ op: 'harmonize' }])) showMsg('按旋律配好了和弦', 'ok'); return;
    case 'applyShape': closePop(); commit([{ op: 'applyIntensity', shape: el.dataset.shape }]); return;
    // drum editor
    case 'groove': {
      const s = selTrack(); if (!s) return;
      const op = { op: 'setGroove', id: s.id, groove: el.dataset.groove };
      if (view.grooveTempo) op.tempo = true;
      commit([op]); return;
    }
    case 'restoreGroove': { const s = selTrack(); if (s && s.groove) commit([{ op: 'setGroove', id: s.id, groove: s.groove }]); return; }
    case 'step': {
      if (!t) return;
      const row = +el.dataset.row, step = +el.dataset.step, r = t.rows[row]; if (!r) return;
      const v = r.steps[step] || 0, nv = v <= 0 ? 0.45 : v < 0.6 ? 0.75 : v < 0.9 ? 1 : 0;
      if (commit([{ op: 'setStep', id: t.id, row, step, v: nv }]) && nv > 0) audition(r.voice, null, nv);
      return;
    }
    case 'voice': audition(el.dataset.voice, null, 0.85); return;
    case 'rmrow': if (t) commit([{ op: 'removeDrumRow', id: t.id, row: +el.dataset.row }]); return;
    case 'addrow': {
      const sel = $('addVoice'); if (!t || !sel || !sel.value) return;
      const voice = sel.value;
      if (commit([{ op: 'addDrumRow', id: t.id, voice }])) audition(voice, null, 0.8);
      return;
    }
    // melody editor
    case 'len': view.noteLen = +el.dataset.len; renderEditor(); return;
    case 'gen': if (t) commit([{ op: 'generateMelody', id: t.id, seed: 1 + Math.floor(Math.random() * 99999) }]); return;
    case 'again': if (t) commit([{ op: 'generateMelody', id: t.id }]); return;
    case 'clear': if (t) commit([{ op: 'setNotes', id: t.id, notes: [] }]); return;
    case 'roll': rollClick(e, el); return;
    case 'proll': { const h = rollHit(e, el); const s = selTrack(); if (h && !h.head && s) audition(s.inst, h.m, 0.75); return; }
    case 'keys': { const h = rollHit(e, el); const s = selTrack(); if (h && !h.head && s) audition(s.inst, h.m, 0.75); return; }
    // part editor
    case 'oct': if (t) commit([{ op: 'updateTrack', id: t.id, octave: clamp(t.octave + (+el.dataset.d), -2, 2) }]); return;
    default:
  }
}
function rollClick(e, cv) {
  const t = selTrack(); if (!t || t.kind !== 'melody') return;
  const h = rollHit(e, cv); if (!h || h.head) return;
  const L = C.lengthQ(song);
  const hit = t.notes.find(n => n[0] === h.m && h.q >= n[1] - 1e-6 && h.q < n[1] + n[2] - 1e-6);
  if (hit) { commit([{ op: 'removeNote', id: t.id, t: hit[1], m: hit[0] }]); return; }
  const q = Math.floor(h.q * 4 + 1e-6) / 4;
  if (q < 0 || q >= L) return;
  if (commit([{ op: 'addNote', id: t.id, note: [h.m, q, view.noteLen] }])) audition(t.inst, h.m, 0.75);
}
function addInstrument(inst) {
  const I = C.INSTRUMENTS[inst]; if (!I) return;
  const hasMel = song.tracks.some(t => t.kind === 'melody');
  let role = view.addRole === 'auto' ? (AUTO_ROLE[inst] || (I.sustain ? 'pad' : 'arp')) : view.addRole;
  let op;
  if (role === 'melody') op = { op: 'addTrack', kind: 'melody', inst };
  else {
    if (role === 'double' && !hasMel) role = I.sustain ? 'pad' : 'arp';
    op = { op: 'addTrack', kind: 'part', inst, role };
    const v = view.addRole === 'auto' && AUTO_VARIANT[inst];
    if (v && C.variantsFor(role, song.meter).some(x => x.id === v)) op.variant = v;
  }
  if (commit([op])) {
    const t = selTrack();
    if (t) auditionTrack(t);
    showMsg(`加上了「${I.name}」（${op.kind === 'melody' ? '旋律' : C.ROLES[op.role].name}）`, 'ok');
  }
}

function onChange(e) {
  const el = e.target, act = el.dataset && el.dataset.act;
  if (!act) return;
  const tid = el.dataset.track, t = tid ? track(tid) : selTrack();
  switch (act) {
    case 'inst': case 'einst': if (t && el.value !== t.inst && commit([{ op: 'updateTrack', id: t.id, inst: el.value }])) audition(el.value, null, 0.75); return;
    case 'rv': {
      if (!t) return;
      const [role, variant] = el.value.split('|');
      commit([{ op: 'updateTrack', id: t.id, role, variant }]); return;
    }
    case 'role': if (t && el.value !== t.role) commit([{ op: 'updateTrack', id: t.id, role: el.value }]); return;
    case 'variant': if (t && el.value !== t.variant) commit([{ op: 'updateTrack', id: t.id, variant: el.value }]); return;
    case 'of': if (t && el.value) commit([{ op: 'updateTrack', id: t.id, of: el.value }]); return;
    case 'vol': if (t) commit([{ op: 'updateTrack', id: t.id, vol: clamp(+el.value, 0, 1) }]); return;
    case 'evol': if (t) commit([{ op: 'updateTrack', id: t.id, vol: clamp(+el.value, 0, 1) }]); return;
    case 'epan': if (t) commit([{ op: 'updateTrack', id: t.id, pan: clamp(+el.value, -1, 1) }]); return;
    case 'ename': if (t && el.value !== t.name) commit([{ op: 'updateTrack', id: t.id, name: el.value.slice(0, 40) }]); return;
    case 'fill': if (t) commit([{ op: 'setFill', id: t.id, fill: +el.value }]); return;
    case 'grooveTempo': view.grooveTempo = el.checked; return;
    case 'keepTempo': view.keepTempo = el.checked; return;
    case 'addRole': view.addRole = el.value; return;
    case 'allNotes': view.allNotes = el.checked; renderEditor(); return;
    default:
  }
}
function onInput(e) {
  const el = e.target, act = el.dataset && el.dataset.act;
  if (act !== 'vol' && act !== 'evol' && act !== 'epan') return;
  const t = el.dataset.track ? track(el.dataset.track) : selTrack(); if (!t) return;
  if (act === 'epan') {
    A.setMix({ [t.id]: { pan: clamp(+el.value, -1, 1) } });
    const o = $('epanOut'); if (o) o.textContent = panText(+el.value);
  } else {
    A.setMix({ [t.id]: { vol: clamp(+el.value, 0, 1) } });
    el.title = '音量 ' + pct(+el.value);
    const o = $('evolOut'); if (o && act === 'evol') o.textContent = pct(+el.value);
  }
}
function onContextMenu(e) {
  const el = e.target.closest('[data-act="step"]');
  if (!el) return;
  e.preventDefault();
  const t = track(el.dataset.track), row = +el.dataset.row, step = +el.dataset.step;
  if (t && t.rows[row] && t.rows[row].steps[step] > 0) commit([{ op: 'setStep', id: t.id, row, step, v: 0 }]);
}

// intensity lane: press and drag across bars; one undo step per gesture
let intDrag = null;
function intDown(e) {
  const cell = e.target.closest('[data-act="int"]');
  if (!cell || e.button > 0) return;
  e.preventDefault();
  const cells = $('intCells');
  intDrag = { vals: {}, cells, pid: e.pointerId };
  try { cells.setPointerCapture(e.pointerId); } catch (err) { /* old Safari */ }
  intMove(e);
}
function intMove(e) {
  if (!intDrag || e.pointerId !== intDrag.pid) return;
  const r = intDrag.cells.getBoundingClientRect();
  const b = clamp(Math.floor((e.clientX - r.left) / lay.barW), 0, song.bars - 1);
  const v = Math.round(clamp(1 - (e.clientY - r.top - 4) / (r.height - 7), 0, 1) * 20) / 20;
  intDrag.vals[b] = v;
  const i = intDrag.cells.querySelector(`[data-bar="${b}"] i`);
  if (i) i.style.height = Math.max(2, v * 100) + '%';
}
function intUp(e) {
  if (!intDrag || e.pointerId !== intDrag.pid) return;
  const vals = intDrag.vals; intDrag = null;
  const ops = Object.keys(vals).filter(b => Math.abs(vals[b] - song.intensity[b]) > 1e-9).map(b => ({ op: 'setIntensity', bar: +b, value: vals[b] }));
  if (ops.length) commit(ops); else renderTimeline();
}

function onKeyDown(e) {
  if ($('aiPanel').open) return;
  const t = e.target, typing = isTyping(t), mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape' && view.pop) { e.preventDefault(); closePop(true); return; }
  if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
    if (typing) return;
    e.preventDefault(); if (e.shiftKey) redo(); else undo(); return;
  }
  if (mod && !e.altKey && (e.key === 'y' || e.key === 'Y') && !typing) { e.preventDefault(); redo(); return; }
  if ((e.key === ' ' || e.code === 'Space') && !typing && !mod && !(t && t.type === 'checkbox')) {
    e.preventDefault();
    if (!e.repeat) togglePlay();
    return;
  }
  // keyboard for the intensity lane
  if (t && t.dataset && t.dataset.act === 'int' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const b = +t.dataset.bar, v = clamp(Math.round((song.intensity[b] + (e.key === 'ArrowUp' ? 0.05 : -0.05)) * 20) / 20, 0, 1);
    commit([{ op: 'setIntensity', bar: b, value: v }]);
  }
}
function onKeyUp(e) {
  if ($('aiPanel').open) return;
  // a focused button would otherwise also be clicked by the space that toggled play
  if ((e.key === ' ' || e.code === 'Space') && !isTyping(e.target) && !(e.target && e.target.type === 'checkbox')) e.preventDefault();
}

function select(id) {
  if (!id || !track(id) || view.sel === id) return;
  view.sel = id;
  document.querySelectorAll('#tlInner .track').forEach(r => r.classList.toggle('sel', r.dataset.track === id));
  renderEditor();
  const ed = $('editor'); ed.scrollTop = 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Top bar
// ---------------------------------------------------------------------------------------------------------------
function initArrangementPanel() {
  const panel = $('aiPanel'), context = $('aiContext'), input = $('aiInput'), status = $('aiStatus');
  const result = $('aiResult'), apply = $('aiApply'), copy = $('aiCopyStatus');
  let checked = null;
  function reset() {
    checked = null;
    apply.disabled = true;
    status.textContent = result.textContent = '';
    status.className = '';
    result.hidden = true;
  }
  $('aiBtn').addEventListener('click', () => {
    reset();
    context.value = root.StudioArrange.context(song);
    copy.textContent = '';
    $('aiDetails').open = false;
    panel.showModal();
    $('aiCopy').focus();
  });
  $('aiClose').addEventListener('click', () => panel.close());
  $('aiCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(context.value);
      copy.textContent = '已复制，请粘贴到文本 AI 中。';
    } catch (e) {
      $('aiDetails').open = true;
      context.focus();
      context.select();
      copy.textContent = '已选中上下文，请手动复制。';
    }
  });
  input.addEventListener('input', reset);
  $('aiCheck').addEventListener('click', () => {
    reset();
    try {
      const preview = root.StudioArrange.preview(song, input.value);
      checked = { before: song, text: input.value, ...preview };
      status.textContent = preview.count + ' 条指令通过检查，下面是应用后的编曲预览。';
      result.textContent = C.describe(preview.song);
      result.hidden = false;
      apply.disabled = false;
    } catch (e) {
      status.className = 'error';
      status.textContent = errText(e);
    }
  });
  apply.addEventListener('click', () => {
    if (!checked || checked.before !== song || checked.text !== input.value) {
      reset();
      status.textContent = '歌曲或指令已更改，请重新检查。';
      return;
    }
    const { song: next, count } = checked;
    panel.close();
    input.value = '';
    reset();
    replaceSong(next, '已应用 ' + count + ' 条指令，可以一次撤销。');
  });
}

function initTop() {
  initArrangementPanel();
  const opt = (v, n, cur) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(n)}</option>`;
  $('meter').innerHTML = Object.keys(C.METERS).map(m => opt(m, m)).join('');
  $('key').innerHTML = C.KEYS.map(k => opt(k, k)).join('');
  $('mode').innerHTML = C.MODES.map(m => opt(m, MODE_NAMES[m] || m)).join('');
  $('bars').innerHTML = C.BARS.map(b => opt(b, b)).join('');

  $('play').addEventListener('click', togglePlay);
  $('title').addEventListener('change', e => { const v = e.target.value.slice(0, 80); if (v !== song.title) commit([{ op: 'setMeta', title: v }]); });
  $('title').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  const bpmFrom = v => clamp(Math.round((song.meter === '6/8' ? v * 1.5 : v) * 1000) / 1000, 30, 300);
  $('tempo').addEventListener('change', e => {
    const v = parseFloat(e.target.value);
    if (!isFinite(v)) { renderTop(); return; }
    const bpm = bpmFrom(v);
    if (Math.abs(bpm - song.bpm) > 1e-6) commit([{ op: 'setMeta', bpm }]); else renderTop();
  });
  $('tempo').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  $('tempoRange').addEventListener('input', e => {
    const bpm = bpmFrom(+e.target.value);
    $('tempo').value = r1(+e.target.value);
    preview({ op: 'setMeta', bpm });
  });
  $('tempoRange').addEventListener('change', e => { const bpm = bpmFrom(+e.target.value); if (Math.abs(bpm - song.bpm) > 1e-6) commit([{ op: 'setMeta', bpm }]); });
  $('meter').addEventListener('change', e => { if (e.target.value !== song.meter) commit([{ op: 'setMeta', meter: e.target.value }]); });
  $('key').addEventListener('change', e => { if (e.target.value !== song.key) commit([{ op: 'setMeta', key: e.target.value }]); });
  $('mode').addEventListener('change', e => { if (e.target.value !== song.mode) commit([{ op: 'setMeta', mode: e.target.value }]); });
  $('bars').addEventListener('change', e => { const b = +e.target.value; if (b !== song.bars) commit([{ op: 'setMeta', bars: b }]); });
  $('swing').addEventListener('input', e => { $('swingOut').textContent = pct(+e.target.value); preview({ op: 'setMeta', swing: +e.target.value }); });
  $('swing').addEventListener('change', e => { const v = +e.target.value; if (Math.abs(v - song.swing) > 1e-9) commit([{ op: 'setMeta', swing: v }]); });
  $('templateBtn').addEventListener('click', () => openPop('template', 'templateBtn'));
  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('export').addEventListener('click', exportWav);
  $('save').addEventListener('click', saveFile);
  $('load').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', loadFile);
  $('newSong').addEventListener('click', () => {
    try { replaceSong(C.newSong({ seed: 1 + Math.floor(Math.random() * 99999) }), '换了一首新歌（可以撤销）'); }
    catch (e) { showMsg('新建失败：' + errText(e), 'error'); }
  });
  // phone: 导出、保存、载入、新建 and 关于 fold into 更多
  const more = $('more'), moreBtn = $('moreBtn');
  const setMore = open => { more.classList.toggle('open', open); moreBtn.setAttribute('aria-expanded', String(open)); };
  moreBtn.addEventListener('click', () => setMore(!more.classList.contains('open')));
  $('moreMenu').addEventListener('click', e => { if (e.target.closest('button,a')) setMore(false); });
  document.addEventListener('pointerdown', e => { if (more.classList.contains('open') && !more.contains(e.target)) setMore(false); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && more.classList.contains('open')) { setMore(false); moreBtn.focus(); } });
  $('hintClose').addEventListener('click', () => { $('hint').hidden = true; try { localStorage.setItem(HINT_KEY, '1'); } catch (e) { /* no storage */ } });
}

function download(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function exportWav() {
  const btn = $('export');
  if (btn.disabled) return;
  const s = song, label = btn.textContent;
  btn.disabled = true; btn.textContent = '正在导出…';
  showMsg('正在导出 WAV，整首离线渲染，可能要几秒到几十秒…', 'info', 60000);
  try {
    const cp = C.compile(s);
    const r = await A.renderOffline({ events: cp.events, lengthQ: cp.lengthQ, bpm: s.bpm, mix: mixOf(s), tailSec: 2.5 });
    const blob = A.encodeWav(r.L, r.R, r.sampleRate);
    const name = fileBase(s.title) + '.wav';
    download(blob, name);
    const sec = Math.round(r.L.length / r.sampleRate);
    showMsg(`导出了 ${name}（${sec} 秒，峰值 ${r1(20 * Math.log10(Math.max(1e-9, r.peak)))} dB）`, 'ok');
  } catch (e) {
    showMsg('导出失败：' + errText(e), 'error');
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}
function saveFile() {
  try {
    download(new Blob([JSON.stringify(song, null, 1)], { type: 'application/json' }), fileBase(song.title) + '.json');
    showMsg(`保存了 ${fileBase(song.title)}.json`, 'ok');
  } catch (e) { showMsg('保存失败：' + errText(e), 'error'); }
}
function loadFile(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const rd = new FileReader();
  rd.onerror = () => showMsg('读不了这个文件', 'error');
  rd.onload = () => {
    let s;
    try { s = JSON.parse(String(rd.result)); }
    catch (err) { showMsg(`「${f.name}」不是 JSON 文件：${errText(err)}`, 'error'); return; }
    const p = C.validate(s);
    if (p.length) { showMsg([`「${f.name}」不能载入，有 ${p.length} 个问题：`].concat(p.slice(0, 8), p.length > 8 ? ['……'] : []), 'error', 20000); return; }
    replaceSong(s, `载入了「${s.title}」（可以撤销）`);
  };
  rd.readAsText(f);
}

// ---------------------------------------------------------------------------------------------------------------
// Animation: playhead, step column, level meter
// ---------------------------------------------------------------------------------------------------------------
let lastQ = NaN, lastPlaying = null, peakHold = -120, peakT = 0, lastUserScroll = 0;
function frame(now) {
  try {
    const playing = !!A.playing;
    if (playing !== lastPlaying) {
      lastPlaying = playing; updatePlayBtn(); lastQ = NaN;
      for (const id of ['playhead', 'rulerHead']) { const el = $(id); if (el) el.classList.toggle('cue', !playing); }
    }
    let q = playing ? A.posQ() : view.cue;
    if (!isFinite(q)) q = view.cue || 0;
    if (q !== lastQ) { lastQ = q; movePlayheads(q, playing); }
    drawMeter(now);
  } catch (e) { /* keep the loop alive */ }
  requestAnimationFrame(frame);
}
function movePlayheads(q, playing) {
  const bq = barQ();
  const ph = $('playhead');
  if (ph) {
    const x = lay.headW + q / bq * lay.barW;
    ph.style.left = x + 'px';
    const rh = $('rulerHead'); if (rh) rh.style.left = (x - lay.headW) + 'px';
    if (playing && performance.now() - lastUserScroll > 2500) {
      const tl = $('tl'), lx = x - tl.scrollLeft;
      if (lx > tl.clientWidth - 24 || lx < lay.headW) tl.scrollLeft = Math.max(0, x - lay.headW - 24);
    }
  }
  const bar = Math.floor(q / bq + 1e-9), beat = Math.floor((q - bar * bq) / beatQ() + 1e-9);
  $('pos').textContent = `${bar + 1} · ${beat + 1}`;
  if (stepCols) {
    const s = playing ? Math.floor((q - bar * bq) * 4 + 1e-9) : -1;
    if (s !== lastStep) {
      if (lastStep >= 0 && stepCols[lastStep]) stepCols[lastStep].forEach(c => c.classList.remove('now'));
      if (s >= 0 && stepCols[s]) stepCols[s].forEach(c => c.classList.add('now'));
      lastStep = s;
    }
  }
  if (rollGeo) {
    const rh = $('rollhead');
    if (rh) rh.style.left = q * rollGeo.qW + 'px';
  }
}
function drawMeter(now) {
  const cv = $('levels');
  if (!cv._g) cv._g = sizeCanvas(cv, cv.clientWidth || 96, cv.clientHeight || 16);
  const g = cv._g, w = cv._w || (cv._w = cv.clientWidth || 96), h = cv._h || (cv._h = cv.clientHeight || 16);
  let m = { peak: -120, rms: -120 };
  if (A.ready && A.meter) m = A.meter();
  const norm = db => clamp((db + 48) / 48, 0, 1);
  if (m.peak > peakHold || now - peakT > 1200) { peakHold = m.peak; peakT = now; }
  if (!palette) readPalette();
  g.clearRect(0, 0, w, h);
  g.fillStyle = palette.panel2; g.fillRect(0, 0, w, h);
  const rw = norm(m.rms) * w, pw = norm(m.peak) * w;
  g.fillStyle = palette.ok; g.globalAlpha = 0.35; g.fillRect(0, 3, pw, h - 6);
  g.globalAlpha = 1; g.fillStyle = m.rms > -6 ? palette.danger : m.rms > -14 ? palette.warn : palette.ok; g.fillRect(0, 3, rw, h - 6);
  const hx = norm(peakHold) * w;
  if (peakHold > -47) { g.fillStyle = peakHold > -1 ? palette.danger : palette.text; g.fillRect(Math.min(w - 2, hx), 1, 2, h - 2); }
  g.fillStyle = palette.line2; g.fillRect(norm(-6) * w, 0, 1, h);
}

// ---------------------------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------------------------
function fatal(msg) {
  const el = $('msg');
  if (el) { el.className = 'msg error'; el.hidden = false; el.textContent = msg; }
}
function start() {
  if (!C || !A) { fatal('页面没有载入完整：' + (!C ? 'core.js ' : '') + (!A ? 'audio.js' : '') + ' 缺失。'); return; }
  readPalette();
  const r = restore();
  try { song = r.song || C.newSong(); }
  catch (e) { fatal('不能新建歌曲：' + errText(e)); return; }
  fixSelection();
  initTop();
  A.onProgress = (done, total) => updateLoading(done, total);
  A.onError = onLoadError;
  const tl = $('tl'), ed = $('editor'), pop = $('pop');
  for (const el of [tl, ed, pop, $('msg')]) el.addEventListener('click', onClick);
  for (const el of [tl, ed, pop]) { el.addEventListener('change', onChange); el.addEventListener('input', onInput); }
  ed.addEventListener('contextmenu', onContextMenu);
  for (const ev of ['mouseover', 'mouseout', 'focusin', 'focusout']) ed.addEventListener(ev, e => { if (e.target.closest && e.target.closest('[data-act="groove"]')) onGrooveHover(e); });
  tl.addEventListener('pointerdown', intDown);
  document.addEventListener('pointermove', intMove);
  document.addEventListener('pointerup', intUp);
  document.addEventListener('pointercancel', intUp);
  for (const ev of ['wheel', 'touchstart', 'pointerdown']) tl.addEventListener(ev, () => { lastUserScroll = performance.now(); }, { passive: true });
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerdown', e => {
    if (!view.pop) return;
    const pop = $('pop');
    const a = document.querySelector(`[data-k="${CSS.escape(view.pop.anchor)}"]`);
    if (pop.contains(e.target) || (a && a.contains(e.target))) return;
    closePop();
  }, true);
  let rt = 0;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { const cv = $('levels'); cv._g = null; cv._w = cv._h = 0; renderTimeline(); renderEditor(); placePop(); lastQ = NaN; }, 120);
  });
  try { if (!localStorage.getItem(HINT_KEY)) $('hint').hidden = false; } catch (e) { $('hint').hidden = false; }
  if (r.bad) showMsg('上次存下的歌曲读不出来，换成了一首新歌。', 'info', 8000);
  save();
  sync(song);
  render();
  updatePlayBtn();
  requestAnimationFrame(frame);
}

root.StudioUI = {
  showMsg, download, fileBase, mixOf,
  song: () => clone(song),
  dispatch: op => commit([op]),
  select: id => { select(id); return view.sel; },
  state: () => ({ sel: view.sel, noteLen: view.noteLen, allNotes: view.allNotes, cue: view.cue, pop: view.pop ? Object.assign({}, view.pop) : null,
    keepTempo: view.keepTempo, grooveTempo: view.grooveTempo, addRole: view.addRole, undo: past.length, redo: future.length, playing: !!A.playing }),
  undo, redo,
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
