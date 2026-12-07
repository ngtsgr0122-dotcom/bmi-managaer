'use strict';

/* =========================================================
 * J-HIPHOP Playlist Maker
 * Spotify Web API + Authorization Code with PKCE (Client Secret 不要)
 * ========================================================= */

const API = 'https://api.spotify.com/v1';
const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SCOPES = 'playlist-modify-private playlist-modify-public user-read-private';
const REDIRECT_URI = location.origin + location.pathname;
const PAGE_SIZE = 10;          // 検索1回あたりの件数(開発モードの上限に合わせて小さめ)
const MAX_REQUESTS = 40;       // 1回の検索で叩くAPIの上限

const DEFAULT_GENRES = [
  { name: 'japanese hip hop', on: true },
  { name: 'j-rap', on: true },
  { name: 'japanese trap', on: false },
  { name: 'japanese old school hip hop', on: false },
  { name: 'japanese r&b', on: false },
];

const LS = {
  clientId: 'jhp_client_id',
  token: 'jhp_token',
  verifier: 'jhp_verifier',
  state: 'jhp_state',
  genres: 'jhp_genres',
};

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let genres = loadGenres();
let tracks = [];          // 検索結果
let selected = new Set(); // 選択中の track id

/* ---------------- 認証 (PKCE) ---------------- */

function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

async function codeChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getClientId() { return localStorage.getItem(LS.clientId) || ''; }

function getToken() {
  try { return JSON.parse(localStorage.getItem(LS.token)); } catch { return null; }
}

function saveToken(data) {
  const prev = getToken() || {};
  const tok = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || prev.refresh_token,
    expires_at: Date.now() + (data.expires_in - 60) * 1000,
  };
  localStorage.setItem(LS.token, JSON.stringify(tok));
  return tok;
}

async function login() {
  const clientId = getClientId();
  if (!clientId) { showSetup(true); return; }
  const verifier = randomString(64);
  const state = randomString(16);
  localStorage.setItem(LS.verifier, verifier);
  localStorage.setItem(LS.state, state);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: SCOPES,
    redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: await codeChallenge(verifier),
    state,
  });
  location.href = `${AUTH_URL}?${params}`;
}

async function handleCallback() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const error = params.get('error');
  if (!code && !error) return;
  history.replaceState(null, '', REDIRECT_URI);

  if (error) { setStatus('#search-status', `ログインがキャンセルされました (${error})`, 'err'); return; }
  if (params.get('state') !== localStorage.getItem(LS.state)) {
    setStatus('#search-status', 'ログイン情報が一致しません。もう一度ログインしてください。', 'err');
    return;
  }
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: getClientId(),
    code_verifier: localStorage.getItem(LS.verifier) || '',
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const data = await res.json();
  localStorage.removeItem(LS.verifier);
  localStorage.removeItem(LS.state);
  if (!res.ok) {
    setStatus('#search-status', `ログインに失敗しました: ${data.error_description || data.error}`, 'err');
    return;
  }
  saveToken(data);
}

async function refreshToken() {
  const tok = getToken();
  if (!tok?.refresh_token) throw new Error('再ログインが必要です');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tok.refresh_token,
    client_id: getClientId(),
  });
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const data = await res.json();
  if (!res.ok) { logout(); throw new Error('ログインの有効期限が切れました。もう一度ログインしてください。'); }
  return saveToken(data);
}

async function accessToken() {
  let tok = getToken();
  if (!tok) throw new Error('先にSpotifyでログインしてください');
  if (Date.now() >= tok.expires_at) tok = await refreshToken();
  return tok.access_token;
}

function logout() {
  localStorage.removeItem(LS.token);
  updateAuthUI();
}

/* ---------------- API ヘルパー ---------------- */

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, opts = {}, retried = false) {
  const token = await accessToken();
  const res = await fetch(path.startsWith('http') ? path : API + path, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (res.status === 429) {
    const wait = Number(res.headers.get('Retry-After') || 2);
    await sleep(Math.min(wait, 30) * 1000);
    return api(path, opts, retried);
  }
  if (res.status === 401 && !retried) {
    await refreshToken();
    return api(path, opts, true);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, data?.error?.message || `HTTP ${res.status}`);
  return data;
}

/* ---------------- 検索 ---------------- */

function buildQuery(genre, { yearFrom, yearTo, keyword }) {
  let q = `genre:"${genre}"`;
  if (yearFrom || yearTo) {
    const from = yearFrom || 1980;
    const to = yearTo || new Date().getFullYear();
    q += from === to ? ` year:${from}` : ` year:${from}-${to}`;
  }
  if (keyword) q += ` ${keyword}`;
  return q;
}

async function searchPage(q, offset) {
  const params = new URLSearchParams({ q, type: 'track', limit: PAGE_SIZE, offset, market: 'JP' });
  const data = await api(`/search?${params}`);
  return data.tracks || { items: [], total: 0 };
}

function shuffleArr(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function runSearch() {
  const activeGenres = genres.filter((g) => g.on).map((g) => g.name);
  if (!activeGenres.length) { setStatus('#search-status', 'ジャンルを1つ以上選んでください', 'err'); return; }

  const opts = {
    yearFrom: parseInt($('#year-from').value, 10) || null,
    yearTo: parseInt($('#year-to').value, 10) || null,
    keyword: $('#keyword').value.trim(),
  };
  const target = clamp(parseInt($('#target').value, 10) || 50, 10, 200);
  const maxPerArtist = clamp(parseInt($('#max-per-artist').value, 10) || 3, 1, 50);
  const shuffle = $('#shuffle').checked;

  const btn = $('#btn-search');
  btn.disabled = true;
  setStatus('#search-status', '検索中…');

  try {
    // 1. 各ジャンルの総件数を調べる(最初のページも取得)
    const sources = [];
    let requests = 0;
    const pool = [];
    for (const g of activeGenres) {
      const q = buildQuery(g, opts);
      const first = await searchPage(q, 0); requests++;
      pool.push(...first.items);
      // Spotify の検索は offset 1000 程度までしか取れない
      const total = Math.min(first.total || 0, 1000);
      sources.push({ q, total, used: new Set([0]) });
    }

    // 2. 目標数に届くまでページを取得
    const perArtist = new Map();
    const seen = new Set();
    const result = [];
    const accept = (t) => {
      if (!t || !t.id || seen.has(t.id)) return;
      const aid = t.artists?.[0]?.id || t.artists?.[0]?.name;
      const n = perArtist.get(aid) || 0;
      if (n >= maxPerArtist) return;
      seen.add(t.id);
      perArtist.set(aid, n + 1);
      result.push(t);
    };
    (shuffle ? shuffleArr(pool) : pool).forEach(accept);

    while (result.length < target && requests < MAX_REQUESTS) {
      const candidates = sources.filter((s) => s.total > s.used.size * PAGE_SIZE);
      if (!candidates.length) break;
      const src = candidates[Math.floor(Math.random() * candidates.length)];
      const pages = Math.ceil(src.total / PAGE_SIZE);
      let page;
      if (shuffle) {
        do { page = Math.floor(Math.random() * pages); } while (src.used.has(page));
      } else {
        page = 0; while (src.used.has(page)) page++;
      }
      src.used.add(page);
      setStatus('#search-status', `検索中… (${result.length}/${target}曲)`);
      const res = await searchPage(src.q, page * PAGE_SIZE); requests++;
      (shuffle ? shuffleArr(res.items) : res.items).forEach(accept);
    }

    tracks = (shuffle ? shuffleArr(result) : result).slice(0, target);
    selected = new Set(tracks.map((t) => t.id));
    renderTracks();

    if (!tracks.length) {
      setStatus('#search-status', '曲が見つかりませんでした。条件を緩めるか、別のジャンル名を試してください。', 'err');
    } else {
      const note = tracks.length < target ? '(条件に合う曲が少なかったため目標数に届きませんでした)' : '';
      setStatus('#search-status', `${tracks.length}曲見つかりました ${note}`, 'ok');
      if (!$('#pl-name').value) $('#pl-name').value = defaultPlaylistName();
    }
  } catch (e) {
    setStatus('#search-status', `エラー: ${esc(e.message)}`, 'err');
  } finally {
    btn.disabled = false;
  }
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

function defaultPlaylistName() {
  const d = new Date();
  return `J-HIPHOP Mix ${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/* ---------------- 表示 ---------------- */

function renderTracks() {
  const list = $('#track-list');
  list.innerHTML = tracks.map((t) => {
    const img = t.album?.images?.slice(-1)[0]?.url || t.album?.images?.[0]?.url;
    const artists = (t.artists || []).map((a) => a.name).join(', ');
    const year = (t.album?.release_date || '').slice(0, 4);
    const on = selected.has(t.id);
    return `<li data-id="${esc(t.id)}" class="${on ? '' : 'off'}">
      <input type="checkbox" class="sel" ${on ? 'checked' : ''} aria-label="選択">
      ${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : '<div class="noimg"></div>'}
      <div class="t-info">
        <div class="t-title">${esc(t.name)}</div>
        <div class="t-sub">${esc(artists)}${t.album?.name ? ' — ' + esc(t.album.name) : ''}</div>
      </div>
      <div class="t-meta">${esc(year)}${typeof t.popularity === 'number' ? `<br>人気 ${t.popularity}` : ''}</div>
      <button class="play" title="試聴">▶</button>
    </li>`;
  }).join('');
  updateCount();
  $('#results').hidden = !tracks.length;
  $('#create').hidden = !tracks.length;
}

function updateCount() {
  $('#result-count').textContent = `(${selected.size} / ${tracks.length}曲を選択中)`;
}

function play(id) {
  $('#player-frame').src = `https://open.spotify.com/embed/track/${encodeURIComponent(id)}?utm_source=generator&theme=0`;
  $('#player').hidden = false;
}

function setStatus(sel, msg, type = '') {
  const el = $(sel);
  el.className = `status ${type}`;
  el.innerHTML = msg;
}

/* ---------------- ジャンル ---------------- */

function loadGenres() {
  try {
    const g = JSON.parse(localStorage.getItem(LS.genres));
    if (Array.isArray(g) && g.length) return g;
  } catch { /* ignore */ }
  return DEFAULT_GENRES.map((g) => ({ ...g }));
}

function saveGenres() { localStorage.setItem(LS.genres, JSON.stringify(genres)); }

function renderGenres() {
  $('#genre-list').innerHTML = genres.map((g, i) => `
    <span class="chip ${g.on ? 'on' : ''}" data-i="${i}">
      ${esc(g.name)}<span class="x" data-del="${i}" title="削除">✕</span>
    </span>`).join('');
}

/* ---------------- プレイリスト作成 ---------------- */

async function createPlaylist() {
  const uris = tracks.filter((t) => selected.has(t.id)).map((t) => t.uri);
  if (!uris.length) { setStatus('#create-status', '曲を1つ以上選んでください', 'err'); return; }
  const name = $('#pl-name').value.trim() || defaultPlaylistName();
  const description = $('#pl-desc').value.trim() || 'J-HIPHOP Playlist Maker で作成';
  const isPublic = $('#pl-public').checked;

  const btn = $('#btn-create');
  btn.disabled = true;
  setStatus('#create-status', 'プレイリストを作成中…');
  try {
    const body = JSON.stringify({ name, description, public: isPublic });
    let playlist;
    try {
      playlist = await api('/me/playlists', { method: 'POST', body });
    } catch (e) {
      if (!(e instanceof ApiError) || ![403, 404, 405].includes(e.status)) throw e;
      // 旧エンドポイントで再試行
      const me = await api('/me');
      playlist = await api(`/users/${encodeURIComponent(me.id)}/playlists`, { method: 'POST', body });
    }

    for (let i = 0; i < uris.length; i += 100) {
      const chunk = JSON.stringify({ uris: uris.slice(i, i + 100) });
      try {
        await api(`/playlists/${playlist.id}/items`, { method: 'POST', body: chunk });
      } catch (e) {
        if (!(e instanceof ApiError) || ![403, 404, 405].includes(e.status)) throw e;
        await api(`/playlists/${playlist.id}/tracks`, { method: 'POST', body: chunk });
      }
      setStatus('#create-status', `曲を追加中… (${Math.min(i + 100, uris.length)}/${uris.length})`);
    }

    const url = playlist.external_urls?.spotify || `https://open.spotify.com/playlist/${playlist.id}`;
    setStatus('#create-status',
      `✅ 「${esc(name)}」を作成しました(${uris.length}曲) — <a href="${esc(url)}" target="_blank" rel="noopener">Spotifyで開く</a>`, 'ok');
  } catch (e) {
    setStatus('#create-status', `エラー: ${esc(e.message)}`, 'err');
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- UI ---------------- */

function showSetup(show) {
  $('#setup').hidden = !show;
  if (show) $('#client-id').value = getClientId();
}

async function updateAuthUI() {
  const loggedIn = !!getToken();
  $('#btn-login').hidden = loggedIn;
  $('#btn-logout').hidden = !loggedIn;
  $('#btn-search').disabled = !loggedIn;
  $('#user-name').textContent = '';
  if (!loggedIn) {
    setStatus('#search-status', 'まずは右上の「Spotifyでログイン」を押してください。');
    return;
  }
  try {
    const me = await api('/me');
    $('#user-name').textContent = `${me.display_name || me.id} さん`;
  } catch (e) {
    setStatus('#search-status', `エラー: ${esc(e.message)}`, 'err');
  }
}

function bindEvents() {
  $('#redirect-uri').textContent = REDIRECT_URI;
  $('#btn-copy-redirect').onclick = () => navigator.clipboard?.writeText(REDIRECT_URI);
  $('#btn-save-client').onclick = () => {
    const id = $('#client-id').value.trim();
    if (!/^[0-9a-zA-Z]{20,64}$/.test(id)) { alert('Client ID の形式が正しくないようです'); return; }
    localStorage.setItem(LS.clientId, id);
    showSetup(false);
  };
  $('#btn-reset-client').onclick = () => showSetup(true);
  $('#btn-login').onclick = login;
  $('#btn-logout').onclick = logout;
  $('#btn-search').onclick = runSearch;
  $('#btn-create').onclick = createPlaylist;

  $('#genre-list').onclick = (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      genres.splice(Number(del.dataset.del), 1);
    } else {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const g = genres[Number(chip.dataset.i)];
      g.on = !g.on;
    }
    saveGenres(); renderGenres();
  };
  const addGenre = () => {
    const name = $('#genre-custom').value.trim().toLowerCase();
    if (!name || genres.some((g) => g.name === name)) return;
    genres.push({ name, on: true });
    $('#genre-custom').value = '';
    saveGenres(); renderGenres();
  };
  $('#btn-add-genre').onclick = addGenre;
  $('#genre-custom').onkeydown = (e) => { if (e.key === 'Enter') addGenre(); };

  $('#track-list').onclick = (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    const id = li.dataset.id;
    if (e.target.closest('.play')) { play(id); return; }
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    li.classList.toggle('off', !selected.has(id));
    li.querySelector('.sel').checked = selected.has(id);
    updateCount();
  };
  $('#btn-check-all').onclick = () => { selected = new Set(tracks.map((t) => t.id)); renderTracks(); };
  $('#btn-uncheck-all').onclick = () => { selected.clear(); renderTracks(); };
  $('#btn-close-player').onclick = () => { $('#player').hidden = true; $('#player-frame').src = 'about:blank'; };
}

(async function init() {
  bindEvents();
  renderGenres();
  if (!getClientId()) showSetup(true);
  try { await handleCallback(); } catch (e) { setStatus('#search-status', `ログインエラー: ${esc(e.message)}`, 'err'); }
  await updateAuthUI();
})();
