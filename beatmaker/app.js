'use strict';

/* =========================================================
 * BEAT LAB — 16ステップのドラムシーケンサー
 * ステップの値: 0=なし 1=通常 2=強め 3=連打(2回)
 * ========================================================= */

const STEPS = 16;
const STORAGE_KEY = 'beatlab_state_v1';
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const TRACKS = [
  { id: 'kick',   name: 'キック',         play: Sounds.kick },
  { id: 'snare',  name: 'スネア',         play: Sounds.snare },
  { id: 'clap',   name: 'クラップ',       play: Sounds.clap },
  { id: 'rim',    name: 'リム',           play: Sounds.rim },
  { id: 'hat',    name: 'ハイハット',     play: Sounds.hat, chokes: 'ohat' },
  { id: 'ohat',   name: 'オープンハット', play: Sounds.openHat, chokeSelf: true },
  { id: 'shaker', name: 'シェイカー',     play: Sounds.shaker },
  { id: 'bass',   name: '808ベース',      play: Sounds.bass808, chokeSelf: true, hasNote: true },
];

const PRESETS = {
  boombap: {
    bpm: 90, swing: 35, lofi: 10, note: 4,
    kick:   '1000000101100000',
    snare:  '0000200000002000',
    clap:   '0000000000000000',
    rim:    '0000000000000010',
    hat:    '1010201010102010',
    ohat:   '0000000000000001',
    shaker: '0000000000000000',
    bass:   '1000000001000000',
  },
  trap: {
    bpm: 140, swing: 0, lofi: 0, note: 1,
    kick:   '2000001000100000',
    snare:  '0000000020000000',
    clap:   '0000000020000000',
    rim:    '0000000000000000',
    hat:    '1111311111313131',
    ohat:   '0000000000000000',
    shaker: '0000000000000000',
    bass:   '1000001000100000',
  },
  lofi: {
    bpm: 78, swing: 50, lofi: 65, note: 9,
    kick:   '1000000010100000',
    snare:  '0000100000001000',
    clap:   '0000000000000000',
    rim:    '0000000100000000',
    hat:    '2010201020102011',
    ohat:   '0000000000000000',
    shaker: '0101010101010101',
    bass:   '1000000010100000',
  },
  oldschool: {
    bpm: 100, swing: 15, lofi: 0, note: 7,
    kick:   '2000001010002000',
    snare:  '0000200000002000',
    clap:   '0000100000001000',
    rim:    '0000000000000000',
    hat:    '2020202020202020',
    ohat:   '0000000000100000',
    shaker: '0000000000000000',
    bass:   '0000000000000000',
  },
};

/* ---------------- 状態 ---------------- */

function emptyTrackState() {
  return { steps: new Array(STEPS).fill(0), vol: 80, mute: false, solo: false };
}

let state = {
  bpm: 90, swing: 0, lofi: 0, master: 80, note: 4,
  tracks: Object.fromEntries(TRACKS.map((t) => [t.id, emptyTrackState()])),
};

const $ = (s) => document.querySelector(s);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

function bassFreq(note) {
  // C2(65.4Hz) 〜 B2
  return 65.406 * Math.pow(2, note / 12);
}

function audible(id) {
  const anySolo = TRACKS.some((t) => state.tracks[t.id].solo);
  const tr = state.tracks[id];
  if (anySolo) return tr.solo;
  return !tr.mute;
}

/* ---------------- オーディオ ---------------- */

let ctx = null;
let engine = null;     // { input, filter, master, gains }
let playing = false;
let nextTime = 0;
let curStep = 0;
let timer = null;
const drawQueue = [];

function buildEngine(c) {
  const master = c.createGain();
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 0.5;
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 6;
  comp.ratio.value = 8;
  comp.attack.value = 0.003;
  comp.release.value = 0.15;
  const trim = c.createGain();   // 音割れ防止の出力調整
  trim.gain.value = 0.85;
  master.connect(filter).connect(comp).connect(trim).connect(c.destination);
  const gains = {};
  for (const t of TRACKS) {
    gains[t.id] = c.createGain();
    gains[t.id].connect(master);
  }
  const eng = { master, filter, gains, voices: {} };
  applyMix(eng);
  return eng;
}

function lofiFreq(v) { return 20000 * Math.pow(1800 / 20000, v / 100); }

function applyMix(eng = engine) {
  if (!eng) return;
  eng.master.gain.value = state.master / 100;
  eng.filter.frequency.value = lofiFreq(state.lofi);
  for (const t of TRACKS) {
    eng.gains[t.id].gain.value = audible(t.id) ? state.tracks[t.id].vol / 100 : 0;
  }
}

function ensureAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    engine = buildEngine(ctx);
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function stepDuration() { return 60 / state.bpm / 4; }

function triggerTrack(c, eng, track, t, vel) {
  const out = eng.gains[track.id];
  if (track.chokeSelf) Sounds.choke(eng.voices[track.id], t);
  if (track.chokes) Sounds.choke(eng.voices[track.chokes], t);
  const opts = track.hasNote ? { freq: bassFreq(state.note), decay: Math.min(1.4, stepDuration() * 7) } : undefined;
  eng.voices[track.id] = track.play(c, out, t, vel, opts);
}

// 1ステップ分の音を予約する(リアルタイム・書き出し共通)
function scheduleStep(c, eng, step, time) {
  const dur = stepDuration();
  const swing = step % 2 === 1 ? dur * 0.5 * (state.swing / 100) : 0;
  const t = time + swing;
  for (const track of TRACKS) {
    const v = state.tracks[track.id].steps[step];
    if (!v) continue;
    if (v === 3) {
      triggerTrack(c, eng, track, t, 0.75);
      triggerTrack(c, eng, track, t + dur / 2, 0.6);
    } else {
      triggerTrack(c, eng, track, t, v === 2 ? 1 : 0.72);
    }
  }
}

function scheduler() {
  while (nextTime < ctx.currentTime + 0.12) {
    scheduleStep(ctx, engine, curStep, nextTime);
    drawQueue.push({ step: curStep, time: nextTime });
    nextTime += stepDuration();
    curStep = (curStep + 1) % STEPS;
  }
}

function start() {
  ensureAudio();
  playing = true;
  curStep = 0;
  nextTime = ctx.currentTime + 0.06;
  drawQueue.length = 0;
  timer = setInterval(scheduler, 25);
  scheduler();
  requestAnimationFrame(draw);
  $('#btn-play').classList.add('on');
  $('#btn-play').textContent = '■ 停止';
}

function stop() {
  playing = false;
  clearInterval(timer);
  drawQueue.length = 0;
  highlight(-1);
  $('#btn-play').classList.remove('on');
  $('#btn-play').textContent = '▶ 再生';
}

/* ---------------- 再生位置の表示 ---------------- */

let cellsByStep = [];
let shownStep = -1;

function highlight(step) {
  if (step === shownStep) return;
  if (shownStep >= 0) cellsByStep[shownStep].forEach((c) => c.classList.remove('now'));
  if (step >= 0) cellsByStep[step].forEach((c) => c.classList.add('now'));
  shownStep = step;
}

function draw() {
  if (!playing) return;
  let step = null;
  while (drawQueue.length && drawQueue[0].time <= ctx.currentTime) step = drawQueue.shift().step;
  if (step !== null) highlight(step);
  requestAnimationFrame(draw);
}

/* ---------------- グリッド描画 ---------------- */

function renderGrid() {
  const grid = $('#grid');
  grid.innerHTML = '';
  cellsByStep = Array.from({ length: STEPS }, () => []);
  shownStep = -1;

  const head = document.createElement('div');
  head.className = 'track steps-head';
  head.appendChild(document.createElement('span'));
  for (let i = 0; i < STEPS; i++) {
    const s = document.createElement('span');
    s.textContent = i % 4 === 0 ? String(i / 4 + 1) : '·';
    if (i % 4 === 0) s.className = 'beat';
    head.appendChild(s);
  }
  grid.appendChild(head);

  for (const track of TRACKS) {
    const tr = state.tracks[track.id];
    const row = document.createElement('div');
    row.className = 'track';
    row.dataset.id = track.id;
    if (!audible(track.id)) row.classList.add('muted');

    const h = document.createElement('div');
    h.className = 't-head';
    h.innerHTML = `
      <button class="t-name" title="試聴">${track.name}</button>
      ${track.hasNote ? `<select class="note" title="808のキー">${NOTES.map((n, i) => `<option value="${i}" ${i === state.note ? 'selected' : ''}>${n}</option>`).join('')}</select>` : ''}
      <input class="vol" type="range" min="0" max="100" value="${tr.vol}" title="音量">
      <button class="mini m ${tr.mute ? 'on' : ''}" title="ミュート">M</button>
      <button class="mini s ${tr.solo ? 'on' : ''}" title="ソロ">S</button>`;
    row.appendChild(h);

    for (let i = 0; i < STEPS; i++) {
      const c = document.createElement('button');
      c.className = `cell s${tr.steps[i]}${Math.floor(i / 4) % 2 === 0 ? ' g' : ''}`;
      c.dataset.step = i;
      c.setAttribute('aria-label', `${track.name} ${i + 1}`);
      row.appendChild(c);
      cellsByStep[i].push(c);
    }
    grid.appendChild(row);
  }
}

function syncControls() {
  $('#bpm').value = state.bpm;
  $('#swing').value = state.swing;
  $('#swing-val').textContent = `${state.swing}%`;
  $('#lofi').value = state.lofi;
  $('#lofi-val').textContent = `${state.lofi}%`;
  $('#master').value = state.master;
}

/* ---------------- 保存・共有 ---------------- */

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(state)), 200);
}

function load() {
  const fromHash = decodeHash(location.hash);
  if (fromHash) return applyPattern(fromHash, false);
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (s && s.tracks) {
      state = { ...state, ...s };
      for (const t of TRACKS) state.tracks[t.id] = { ...emptyTrackState(), ...(s.tracks[t.id] || {}) };
      return;
    }
  } catch { /* 破損時は無視 */ }
  applyPattern(PRESETS.boombap, false);
}

function encodeHash() {
  const steps = TRACKS.map((t) => state.tracks[t.id].steps.join('')).join('.');
  return `#${state.bpm}-${state.swing}-${state.lofi}-${state.note}-${steps}`;
}

function decodeHash(hash) {
  const m = /^#(\d+)-(\d+)-(\d+)-(\d+)-([0-3.]+)$/.exec(hash || '');
  if (!m) return null;
  const rows = m[5].split('.');
  if (rows.length !== TRACKS.length || rows.some((r) => r.length !== STEPS)) return null;
  const p = { bpm: +m[1], swing: +m[2], lofi: +m[3], note: +m[4] };
  TRACKS.forEach((t, i) => { p[t.id] = rows[i]; });
  return p;
}

function applyPattern(p, rerender = true) {
  state.bpm = clamp(p.bpm, 60, 180);
  state.swing = clamp(p.swing, 0, 100);
  state.lofi = clamp(p.lofi, 0, 100);
  state.note = clamp(p.note, 0, 11);
  for (const t of TRACKS) {
    state.tracks[t.id].steps = (p[t.id] || '0'.repeat(STEPS)).split('').map(Number);
  }
  if (rerender) { renderGrid(); syncControls(); applyMix(); save(); }
}

function randomPattern() {
  const r = (prob) => Math.random() < prob;
  const row = (fn) => Array.from({ length: STEPS }, (_, i) => fn(i)).join('');
  const trapish = r(0.5);
  const kick = row((i) => (i === 0 ? 2 : i % 4 === 0 ? (r(0.3) ? 1 : 0) : r(0.18) ? 1 : 0));
  return {
    bpm: trapish ? 130 + Math.floor(Math.random() * 20) : 84 + Math.floor(Math.random() * 16),
    swing: trapish ? 0 : 20 + Math.floor(Math.random() * 35),
    lofi: trapish ? 0 : Math.floor(Math.random() * 50),
    note: Math.floor(Math.random() * 12),
    kick,
    snare: trapish ? row((i) => (i === 8 ? 2 : 0)) : row((i) => (i === 4 || i === 12 ? 2 : r(0.06) ? 1 : 0)),
    clap: trapish ? row((i) => (i === 8 ? 2 : 0)) : row(() => 0),
    rim: row((i) => (i % 4 === 3 && r(0.2) ? 1 : 0)),
    hat: trapish
      ? row(() => (r(0.2) ? 3 : 1))
      : row((i) => (i % 2 === 0 ? (i % 4 === 0 ? 2 : 1) : r(0.2) ? 1 : 0)),
    ohat: row((i) => (i === 14 && r(0.5) ? 1 : 0)),
    shaker: row((i) => (i % 2 === 1 && r(0.3) ? 1 : 0)),
    bass: r(0.8) ? kick.replace(/2/g, '1') : row(() => 0),
  };
}

/* ---------------- WAV 書き出し ---------------- */

async function exportWav() {
  const bars = Number($('#loops').value);
  const sr = 44100;
  const dur = stepDuration();
  const length = bars * STEPS * dur + 1.5;
  const off = new OfflineAudioContext(2, Math.ceil(sr * length), sr);
  const eng = buildEngine(off);
  for (let b = 0; b < bars; b++) {
    for (let s = 0; s < STEPS; s++) scheduleStep(off, eng, s, (b * STEPS + s) * dur + 0.01);
  }
  const buf = await off.startRendering();
  const blob = encodeWav(buf);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `beatlab_${state.bpm}bpm_${bars}bars.wav`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function encodeWav(buf) {
  const ch = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate;
  const dataLen = len * ch * 2;
  const view = new DataView(new ArrayBuffer(44 + dataLen));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
  str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, ch, true);
  view.setUint32(24, sr, true); view.setUint32(28, sr * ch * 2, true); view.setUint16(32, ch * 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, dataLen, true);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const s = clamp(chans[c][i], -1, 1);
      view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}

/* ---------------- イベント ---------------- */

function msg(text) {
  $('#msg').textContent = text;
  clearTimeout(msg.t);
  msg.t = setTimeout(() => { $('#msg').textContent = ''; }, 4000);
}

function bind() {
  $('#btn-play').onclick = () => (playing ? stop() : start());
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    e.preventDefault();
    playing ? stop() : start();
  });

  $('#bpm').onchange = () => { state.bpm = clamp(Number($('#bpm').value) || 90, 60, 180); syncControls(); save(); };
  $('#swing').oninput = () => { state.swing = Number($('#swing').value); syncControls(); save(); };
  $('#lofi').oninput = () => { state.lofi = Number($('#lofi').value); syncControls(); applyMix(); save(); };
  $('#master').oninput = () => { state.master = Number($('#master').value); applyMix(); save(); };

  const taps = [];
  $('#btn-tap').onclick = () => {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
      state.bpm = clamp(Math.round(60000 / avg), 60, 180);
      syncControls(); save();
    }
  };

  document.querySelectorAll('[data-preset]').forEach((b) => {
    b.onclick = () => { applyPattern(PRESETS[b.dataset.preset]); msg(`プリセット「${b.textContent}」を読み込みました`); };
  });
  $('#btn-random').onclick = () => { applyPattern(randomPattern()); msg('ランダムなビートを作りました'); };
  $('#btn-clear').onclick = () => {
    for (const t of TRACKS) state.tracks[t.id].steps.fill(0);
    renderGrid(); save();
  };

  const grid = $('#grid');
  grid.addEventListener('click', (e) => {
    const row = e.target.closest('.track[data-id]');
    if (!row) return;
    const id = row.dataset.id;
    const tr = state.tracks[id];
    const track = TRACKS.find((t) => t.id === id);

    if (e.target.classList.contains('cell')) {
      const i = Number(e.target.dataset.step);
      tr.steps[i] = (tr.steps[i] + 1) % 4;
      e.target.className = e.target.className.replace(/s\d/, `s${tr.steps[i]}`);
      if (tr.steps[i] === 1 && !playing) { ensureAudio(); triggerTrack(ctx, engine, track, ctx.currentTime, 0.72); }
      save();
    } else if (e.target.classList.contains('t-name')) {
      ensureAudio();
      triggerTrack(ctx, engine, track, ctx.currentTime, 0.85);
      e.target.classList.add('hit');
      setTimeout(() => e.target.classList.remove('hit'), 150);
    } else if (e.target.classList.contains('m')) {
      tr.mute = !tr.mute; applyMix(); renderGrid(); save();
    } else if (e.target.classList.contains('s')) {
      tr.solo = !tr.solo; applyMix(); renderGrid(); save();
    }
  });
  grid.addEventListener('contextmenu', (e) => {
    if (!e.target.classList.contains('cell')) return;
    e.preventDefault();
    const id = e.target.closest('.track').dataset.id;
    const i = Number(e.target.dataset.step);
    state.tracks[id].steps[i] = 0;
    e.target.className = e.target.className.replace(/s\d/, 's0');
    save();
  });
  grid.addEventListener('input', (e) => {
    if (!e.target.classList.contains('vol')) return;
    state.tracks[e.target.closest('.track').dataset.id].vol = Number(e.target.value);
    applyMix(); save();
  });
  grid.addEventListener('change', (e) => {
    if (!e.target.classList.contains('note')) return;
    state.note = Number(e.target.value);
    save();
    ensureAudio();
    triggerTrack(ctx, engine, TRACKS.find((t) => t.id === 'bass'), ctx.currentTime, 0.85);
  });

  $('#btn-export').onclick = async () => {
    const btn = $('#btn-export');
    btn.disabled = true;
    msg('書き出し中…');
    try { await exportWav(); msg('WAVファイルを書き出しました'); }
    catch (err) { msg(`書き出しに失敗しました: ${err.message}`); }
    finally { btn.disabled = false; }
  };

  $('#btn-share').onclick = async () => {
    const url = location.origin + location.pathname + encodeHash();
    history.replaceState(null, '', encodeHash());
    try { await navigator.clipboard.writeText(url); msg('URLをコピーしました。開くと同じビートが読み込まれます。'); }
    catch { msg(`URL: ${url}`); }
  };
}

load();
syncControls();
renderGrid();
bind();
