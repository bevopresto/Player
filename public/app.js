import { Api, AuthError, NetworkError, loadSession, saveSession, clearSession, startLink, checkLink, trace } from './plex.js';
import { paletteFromImage, applyPalette } from './palette.js';
import { Output } from './output.js';
import { openEditor } from './editor.js';
import { initSearch } from './search.js';
import { initTracks } from './tracks.js';
import { initMovies } from './movies.js';
import { initTv } from './tv.js';
import { initHome } from './home.js';
import { createMiniPlayer } from './mini.js';
import { initSettings } from './settings.js';
import { getLayout } from './pagedgrid.js';

const $ = (s, r = document) => r.querySelector(s);
// Motion. This is your own app, so its movement (cover tilt, sliding pages, flying covers) is ON by default, even when
// Windows is set to "reduce motion" (which some PCs are, for example when used through a remote session).
// To follow Windows instead, open the player once with ?motion=system on the end of the address (and ?motion=full to undo).
const motionPref = (() => {
  try {
    const q = new URLSearchParams(location.search).get('motion');
    if (q === 'full' || q === 'system') localStorage.setItem('player.motion', q);
    return localStorage.getItem('player.motion') === 'system' ? 'system' : 'full';
  } catch { return 'full'; }
})();
document.documentElement.dataset.motion = motionPref;
const reduce = motionPref === 'system' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const el = {
  connect: $('#connect'), tracks: $('#tracks'), movies: $('#movies'), tv: $('#tv'), home: $('#home'), library: $('#library'), detail: $('#detail'), artist: $('#artist'),
  connectForm: $('#connectForm'), linkBox: $('#linkBox'), linkCode: $('#linkCode'), connectBtn: $('#connectBtn'),
  connectMsg: $('#connectMsg'), serverLine: $('#serverLine'), signOut: $('#signOut'),
  grid: $('#grid'), sizes: $('#sizes'), rail: $('#rail'), railThumb: $('#railThumb'), pgPrev: $('#pgPrev'), pgNext: $('#pgNext'), fmtToggle: $('#fmtToggle'), filtBtn: $('#filtBtn'), sortBtn: $('#sortBtn'), sortMenu: $('#sortMenu'), filtN: $('#filtN'), tray: $('#tray'), trayClear: $('#trayClear'), volBtn: $('#volBtn'), volPop: $('#volPop'), volMute: $('#volMute'), volBar: $('#volBar'), volFill: $('#volFill'), volVal: $('#volVal'), devList: $('#devList'), devPick: $('#devPick'), devNote: $('#devNote'), volOut: $('#volOut'), count: $('#count'), status: $('#libStatus'), filter: $('#filter'),
  discs: $('#discs'), detailCover: $('#detailCover'),
  player: $('#player'), audio: $('#audio'), toggle: $('#toggle'),
  pTitle: $('#pTitle'), pSub: $('#pSub'), fill: $('#fill'), tNow: $('#tNow'), tLeft: $('#tLeft'), bar: $('#bar'),
};

const ICON_PLAY = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
const ICON_PAUSE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="3.8" height="14" rx="1.2"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.2"/></svg>';
const ROW_CIRCLE = '<span class="rplay" aria-hidden="true">' +
  '<svg class="i-play" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>' +
  '<svg class="i-pause" viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="5" width="3.8" height="14" rx="1.2"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.2"/></svg></span>';

const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const fmtLong = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`; };
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- state ---------- */
let api = null;
let serverName = '';
let view = 'connect';
let albums = [];
const cards = new Map(); // album id -> { el (null unless on screen), album, pal, state }
let libScroll = 0;
let openId = null;
let opening = false;
let detailAlbum = null;
let detailTracks = [];
let repeatMode = 'off';          // 'off', 'all' (the whole queue) or 'one' (this track)
try { const r = localStorage.getItem('player.repeat'); if (r === 'all' || r === 'one') repeatMode = r; } catch { /* private window */ }
let libMode = 'albums';          // what the grid shows: 'albums' or 'artists'
const artistCards = new Map();   // 'ar:<key>' -> a card shaped like an album card, standing for one artist
let gc = cards;                  // the cards behind the grid right now
let detailFrom = null;           // 'artist' when the open album was reached from an artist page
let openArtistKey = null;
let artScroll = 0;
let queue = [];
let queueAlbum = null;
let cur = -1;
let playing = false;


/* ---------- tracks page ---------- */
const tracks = initTracks({
  root: el.tracks,
  esc, fmt,
  get reduce() { return reduce; },
  cover: (t) => { const c = cards.get(String(t.albumId)); const id = (c && c.album.coverArt) || t.coverArt; return id && api ? api.coverUrl(id, 96) : ''; },
  qual: (t) => trackQual(t, false),
  current: () => ({ id: cur >= 0 && queue[cur] ? queue[cur].id : null, playing }),
  toggle: () => togglePlay(),
  play: (list, i) => playMixed(list, i),
  playTo: (x, y, list, i) => openPlayTo({ x, y }, () => playMixed(list, i)),
  openAlbum: (id) => openAlbum(id),
  expected: () => albums.reduce((n, a) => n + (a.songCount || 0), 0),
  fetchAll: (progress) => api.allTracks(albums.reduce((n, a) => n + (a.songCount || 0), 0), albums.filter((a) => a.songCount > 0).map((a) => a.id), progress),
  playerTop: () => (document.body.classList.contains('has-player') && !el.player.hidden ? window.innerHeight - 16 - el.player.offsetHeight : 0),
});

/* ---------- movies page ---------- */
const movies = initMovies({
  root: el.movies,
  esc,
  getApi: () => api,
  // A film needs the sound device to itself, so music stops first (the helper also lets go of the exclusive-mode engine).
  onBeforePlay: () => stopPlayback(),
  onEdited: () => home.reset(), // Home re-reads its rows the next time you open it
  onPerson: (p) => searchUi && searchUi.openPerson(p),
});

/* ---------- TV page ---------- */
const tv = initTv({
  root: el.tv,
  esc,
  getApi: () => api,
  onBeforePlay: () => stopPlayback(),
  onEdited: () => home.reset(),
  onPerson: (p) => searchUi && searchUi.openPerson(p),
  musicBusy: () => { try { return !audio.paused && !audio.ended; } catch { return false; } },
});

/* ---------- home page ---------- */
const home = initHome({
  root: el.home,
  esc,
  getApi: () => api,
  getAlbums: () => albums,
  onOpenFilm: (id) => {
    openId = null; openArtistKey = null; detailFrom = null;
    setView('movies');
    layoutPlayer();
    window.scrollTo(0, 0);
    movies.openFilm(id, () => goHome());
  },
  onOpenShow: (id, episodeId) => {
    openId = null; openArtistKey = null; detailFrom = null;
    setView('tv');
    layoutPlayer();
    window.scrollTo(0, 0);
    tv.openShow(id, episodeId, () => goHome());
  },
  onOpenAlbum: (id) => { leaveToLibrary(); openAlbum(id); },
  onMarked: (it) => { if (it.kind === 'episode') tv.reset(); },
  onSee: (where) => { const b = document.querySelector(`.nav button[data-nav="${where}"]`); if (b) b.click(); },
});
// Opens a film or show page from anywhere (Home, search); Back returns Home.
function openFilmPage(id) {
  openId = null; openArtistKey = null; detailFrom = null;
  setView('movies'); layoutPlayer(); window.scrollTo(0, 0);
  movies.openFilm(id, () => goHome());
}
function openShowPage(id) {
  openId = null; openArtistKey = null; detailFrom = null;
  setView('tv'); layoutPlayer(); window.scrollTo(0, 0);
  tv.openShow(id, undefined, () => goHome());
}
function goHome() {
  openId = null; openArtistKey = null; detailFrom = null;
  setView('home');
  layoutPlayer();
  window.scrollTo(0, 0);
  home.show();
}

// Highlights the current page in the top bar. Albums, Artists, Tracks and Playlists live under "Music".
const MUSIC_PAGES = ['albums', 'artists', 'tracks', 'playlists'];
let lastMusic = 'albums';
function markNav(here) {
  if (MUSIC_PAGES.includes(here)) lastMusic = here;
  const top = MUSIC_PAGES.includes(here) ? 'music' : here;
  document.querySelectorAll('.nav button[data-nav]').forEach((b) => {
    const on = b.dataset.nav === here || b.dataset.nav === top;
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}
function setView(name) {
  if (view === 'movies' && name !== 'movies') movies.hide();
  if (view === 'tv' && name !== 'tv') tv.hide();
  if (view === 'home' && name !== 'home') home.hide();
  view = name;
  document.body.dataset.view = name;
  el.connect.hidden = name !== 'connect';
  el.library.hidden = name !== 'library';
  el.detail.hidden = name !== 'detail';
  el.artist.hidden = name !== 'artist';
  el.tracks.hidden = name !== 'tracks';
  el.movies.hidden = name !== 'movies';
  el.tv.hidden = name !== 'tv';
  el.home.hidden = name !== 'home';
  const here = name === 'artist' ? 'artists' : name === 'tracks' ? 'tracks' : name === 'movies' ? 'movies' : name === 'tv' ? 'tv' : name === 'home' ? 'home' : libMode;
  markNav(here);
  document.querySelector('.subnav').hidden = !['library', 'detail', 'artist', 'tracks'].includes(name);
  if (name !== 'library' && typeof trayOpen !== 'undefined' && trayOpen) closeTray();
}

/* ---------- connect ---------- */
function showConnect(message = '') {
  setView('connect');
  el.signOut.hidden = true; $('#searchBtn').hidden = true;
  el.serverLine.textContent = serverName ? `Your music server: ${serverName}` : '';
  el.connectMsg.textContent = message;
  el.connectMsg.className = 'form-msg' + (message ? ' err' : '');
  stopLink();
  el.connectBtn.focus({ preventScroll: true });
}

// Signing in works like a TV: Plex gives a short code, you type it at plex.tv/link, and this page notices.
let linkRun = 0; // bumped to cancel a sign-in that is waiting
function stopLink() { linkRun++; el.linkBox.hidden = true; el.connectBtn.disabled = false; }

el.connectForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const run = ++linkRun;
  el.connectBtn.disabled = true;
  el.connectMsg.className = 'form-msg';
  el.connectMsg.textContent = 'Asking Plex for a code…';
  try {
    const pin = await startLink();
    if (run !== linkRun) return;
    el.linkCode.textContent = pin.code;
    el.linkBox.hidden = false;
    el.connectMsg.textContent = 'Waiting for you to enter the code…';
    const started = Date.now();
    for (;;) {
      await wait(2000);
      if (run !== linkRun) return;
      let ok = false;
      try { ok = await checkLink(pin); } catch (err) { if (err.expired) throw err; /* a hiccup: try again */ }
      if (ok) break;
      if (Date.now() - started > 14 * 60 * 1000) throw new Error('That code ran out of time. Please start again.');
    }
    if (run !== linkRun) return;
    const session = { plex: true };
    saveSession(session);
    api = new Api(session);
    el.linkBox.hidden = true;
    el.connectMsg.textContent = '';
    enterLibrary();
  } catch (err) {
    if (run !== linkRun) return;
    el.linkBox.hidden = true;
    el.connectMsg.className = 'form-msg err';
    el.connectMsg.textContent = err instanceof NetworkError
      ? `Can't reach Plex at ${serverName || 'your server'}. Check that the server PC is on and Plex is running.`
      : err.message;
  } finally {
    if (run === linkRun) el.connectBtn.disabled = false;
  }
});

el.signOut.addEventListener('click', () => {
  stopPlayback();
  clearSession();
  api = null; albums = []; openId = null;
  resetLibrary(); tracks.reset(); movies.reset(); tv.reset(); home.reset();
  showConnect();
});

/* ---------- library: pages of albums ---------- */
// Only one page of albums is ever on the screen (plus its neighbour while sliding), however big the library is.
const SIZES = {
  s: { min: 128, cap: 54, gx: 18, gy: 18 },
  m: { min: 178, cap: 92, gx: 24, gy: 22 },
  l: { min: 250, cap: 92, gx: 30, gy: 28 },
};
const RAIL_H = 62;     // the jump strip under the albums
const RESERVE = 100;   // room kept free under it for the mini player, so nothing shifts when it appears
let size = (() => { try { const v = localStorage.getItem('player.size'); return SIZES[v] ? v : 'm'; } catch { return 'm'; } })();
let shown = [];        // cards matching the filter, in order
let L = { cols: 1, rows: 1, per: 1 };
let page = 0;
let pageEl = null;     // the page on screen
let sliding = false;
let pendingPage = null;
let slidingTo = 0;
let slideToken = 0;
let layoutDirty = false;
const warm = [];       // images fetched ahead so the next page arrives ready

const pageCount = () => Math.max(1, Math.ceil(shown.length / L.per));
const musicScroll = () => getLayout('music') === 'scroll';

// In "Scroll" mode the covers load as albums come near the screen and are let go when far away, so memory stays small.
let coverWatch = null;
function watchCovers() {
  if (coverWatch) coverWatch.disconnect();
  coverWatch = new IntersectionObserver((entries) => {
    const near = [];
    for (const en of entries) {
      const c = cards.get(en.target.dataset.id) || artistCards.get(en.target.dataset.id);
      if (!c) continue;
      if (en.isIntersecting) { loadCard(c); near.push(c); } else unloadCard(c);
    }
    if (near.length) paintFormats(near);
  }, { rootMargin: '1200px 0px' });
  if (pageEl) pageEl.querySelectorAll('.album').forEach((n) => coverWatch.observe(n));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- format pills ---------- */
// Navidrome's album list doesn't say what format an album is in, so when the switch is on we ask for the tracks of
// the albums on this page (and the neighbouring ones) and remember what comes back.
let showFormat = (() => { try { return localStorage.getItem('player.fmt') === '1'; } catch { return false; } })();
const fmtCache = new Map(); // album id -> { label, hires } (or null when there is nothing to show)
const fmtWait = new Map();  // album id -> request in flight
const fmtQueue = [];
let fmtActive = 0;

function pumpFormat() {
  while (fmtActive < 4 && fmtQueue.length) {
    const job = fmtQueue.shift();
    fmtActive++;
    job().finally(() => { fmtActive--; pumpFormat(); });
  }
}

// What each album is, for the filters: its quality tiers and file types.
const LOSSLESS_TYPES = new Set(['flac', 'alac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'dsf', 'dff', 'tta']);
function songType(s) {
  const sfx = String(s.suffix || '').toLowerCase();
  const lossless = !!s.bitDepth || LOSSLESS_TYPES.has(sfx);
  if (['m4a', 'mp4', 'aac', 'alac'].includes(sfx)) return lossless ? 'ALAC' : 'AAC';
  const names = { flac: 'FLAC', mp3: 'MP3', ogg: 'Ogg', oga: 'Ogg', opus: 'Opus', wav: 'WAV', aif: 'AIFF', aiff: 'AIFF', ape: 'APE', wv: 'WavPack', dsf: 'DSD', dff: 'DSD', wma: 'WMA' };
  return names[sfx] || (sfx ? sfx.toUpperCase() : 'Other');
}
function songTier(s) {
  const sfx = String(s.suffix || '').toLowerCase();
  const lossless = !!s.bitDepth || LOSSLESS_TYPES.has(sfx);
  if (!lossless) return 'lossy';
  return s.bitDepth > 16 || s.samplingRate > 48000 || sfx === 'dsf' || sfx === 'dff' ? 'hires' : 'cd';
}
function formatFacets(songs) {
  return { tiers: [...new Set(songs.map(songTier))], types: [...new Set(songs.map(songType))] };
}

function loadFormat(c, background = false) {
  const id = String(c.album.id);
  if (fmtCache.has(id)) return Promise.resolve(fmtCache.get(id));
  if (fmtWait.has(id)) return fmtWait.get(id);
  const p = new Promise((resolve) => {
    const job = async () => {
      let info = null;
      try {
        const data = await api.album(id);
        const songs = (data && data.song) || [];
        if (songs.length) info = Object.assign({ label: formatLabel(songs), detail: formatBreakdown(songs), hires: songs.some((s) => s.bitDepth > 16 || s.samplingRate > 48000), n: songs.length }, formatFacets(songs));
        fmtCache.set(id, info);
        fmtTick();
      } catch { /* leave it uncached so a later page view can try again */ }
      fmtWait.delete(id);
      resolve(info);
    };
    if (background) fmtQueue.push(job); else fmtQueue.unshift(job); // what you're looking at goes first
    pumpFormat();
  });
  fmtWait.set(id, p);
  return p;
}

function applyFormat(c, info, animate = true) {
  const pill = c.el && c.el.querySelector('.fmt');
  if (!pill) return;
  pill.textContent = info ? info.label : '';
  pill.title = info && info.detail && info.detail.includes(', ') ? info.detail : '';
  pill.classList.toggle('hires', !!(info && info.hires));
  if (!info) { pill.classList.remove('ready'); return; }
  if (animate) requestAnimationFrame(() => pill.classList.add('ready')); else pill.classList.add('ready');
}

function paintFormats(list, background = false) {
  if (!showFormat || !api || libMode !== 'albums') return;
  for (const c of list) loadFormat(c, background).then((info) => applyFormat(c, info));
}

function setFormatSwitch(on, save = true) {
  showFormat = on;
  el.fmtToggle.setAttribute('aria-pressed', String(on));
  el.grid.dataset.fmt = on ? 'on' : 'off';
  if (save) { try { localStorage.setItem('player.fmt', on ? '1' : '0'); } catch {} }
  if (on && pageEl) { paintFormats(pageCards(page)); paintFormats(pageCards(page + 1), true); paintFormats(pageCards(page - 1), true); }
}
el.fmtToggle.addEventListener('click', () => setFormatSwitch(!showFormat));

async function enterLibrary() {
  setView('library');
  el.signOut.hidden = false;
  const toHome = true; // Home is the landing page; the album library loads quietly behind it
  startSearch();
  el.status.textContent = 'Loading albums…';
  el.count.textContent = ''; $('#total').textContent = '';
  if (toHome) goHome();
  try {
    albums = await api.allAlbums((n) => { el.status.textContent = `Loading albums… ${n.toLocaleString()}`; });
  } catch (err) {
    if (view === 'home') setView('library'); // show the error where the message lives
    return libraryFailed(err);
  }
  el.status.textContent = albums.length ? '' : 'No albums found. Check that Plex has a music library and has finished scanning it.';
  trace(`loaded ${albums.length} albums`);
  buildPools();
  home.refreshMusic();
  const stayHome = view === 'home';
  try {
    if (stayHome) setView('library'); // draw the album pages, then straight back (no flash: it all happens in one go)
    startLibrary();
    if (stayHome) setView('home');
  } catch (err) {
    // never leave a blank page: say what went wrong, and leave a note in plex-trace.txt
    trace(`could not draw the library: ${err && err.stack ? err.stack : err}`);
    el.status.textContent = `Couldn't draw the library: ${err && err.message ? err.message : err}`;
  }
}

function libraryFailed(err) {
  if (err instanceof AuthError) {
    clearSession(); api = null;
    return showConnect('Your sign-in is no longer valid. Please sign in again.');
  }
  const why = err instanceof NetworkError
    ? `Can't reach Plex at ${serverName || 'your server'}. Check that the server PC is on and Plex is running.`
    : err.message;
  el.status.innerHTML = `${esc(why)} <button class="linkbtn" id="retry" type="button">Try again</button>`;
  $('#retry').addEventListener('click', enterLibrary);
}

// The formats are remembered between visits, so the library is only read once.
const FMT_KEY = 'player.fmtIndex3'; // v3 (labels ignore file type when quality matches); v2: album formats now read with each track's real bit depth and sample rate
let fmtSaveTimer = 0;
function saveFmtSoon() {
  clearTimeout(fmtSaveTimer);
  fmtSaveTimer = setTimeout(() => {
    const out = {};
    for (const [id, info] of fmtCache) if (info) out[id] = info;
    try { localStorage.setItem(FMT_KEY, JSON.stringify(out)); } catch { /* storage full or blocked: it will just be read again next time */ }
  }, 900);
}
function restoreFmt() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(FMT_KEY) || '{}') || {}; } catch { saved = {}; }
  for (const [id, info] of Object.entries(saved)) {
    const c = cards.get(id);
    // only trust it if the album still has the same number of tracks
    if (c && info && info.tiers && info.n === c.album.songCount) fmtCache.set(id, info);
  }
}

function resetLibrary() {
  slideToken++; sliding = false; pendingPage = null;
  el.grid.classList.remove('sliding');
  el.grid.replaceChildren();
  cards.clear(); artistCards.clear(); shown = []; pageEl = null; page = 0;
  fmtCache.clear(); fmtWait.clear(); fmtQueue.length = 0;
  scanStarted = false;
}

function startLibrary() {
  cards.clear();
  // Navidrome can briefly list an album with no tracks while it rescans; there is nothing to play, so leave it out.
  for (const album of albums) if (album.songCount !== 0) cards.set(String(album.id), { el: null, album, pal: undefined, state: 'idle', img: null, wait: null });
  restoreFmt();
  buildGenres();
  buildArtists();
  gc = libMode === 'artists' ? artistCards : cards;
  shown = sortCards([...gc.values()]);
  scanTotal = cards.size;
  el.sizes.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.size === size)));
  setFormatSwitch(showFormat, false);
  relayout(0);
}

const filters = { quality: new Set(), types: new Set(), genres: new Set() };
const filterCount = () => filters.quality.size + filters.types.size + filters.genres.size;
const formatFilterOn = () => filters.quality.size + filters.types.size > 0;

function genresOf(album) {
  let names = [];
  if (Array.isArray(album.genres) && album.genres.length) names = album.genres.map((g) => (g && g.name) || '');
  else if (album.genre) names = String(album.genre).split(/\s*(?:•|;)\s*/);
  names = names.map((n) => n.trim()).filter(Boolean);
  return names.length ? [...new Set(names.map((n) => n.toLowerCase()))] : [''];
}

// Which music library the grids show: '' = all of them, otherwise that library's number in Plex.
let musicLib = '';
try { musicLib = localStorage.getItem('player.musicLib') || ''; } catch { /* private window */ }
function matches(c, q) {
  if (libMode === 'artists') return (!musicLib || c.artist.albums.some((a) => a.libKey === musicLib)) && (!q || String(c.album.name).toLowerCase().includes(q));
  if (musicLib && c.album.libKey !== musicLib) return false;
  if (q && !`${c.album.name || ''} ${c.album.artist || ''}`.toLowerCase().includes(q)) return false;
  if (filters.genres.size && !genresOf(c.album).some((g) => filters.genres.has(g))) return false;
  if (formatFilterOn()) {
    const info = fmtCache.get(String(c.album.id)); // albums not read yet can't match
    if (!info) return false;
    if (filters.quality.size && !info.tiers.some((t) => filters.quality.has(t))) return false;
    if (filters.types.size && !info.types.some((t) => filters.types.has(t))) return false;
  }
  return true;
}
/* ---------- sorting ---------- */
const SORTS = { artist: 'Artist', title: 'Title', recent: 'Recent', released: 'Released' };
let sortMode = 'artist';
try { const s = localStorage.getItem('player.sort'); if (SORTS[s]) sortMode = s; } catch { /* private window */ }
const coll = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const sortKey = (s) => String(s || '').replace(/^the\s+/i, '').trim();
const releasedOf = (c) => { if (c.rs === undefined) c.rs = Date.parse(c.album.released || '') || (c.album.year ? Date.UTC(c.album.year, 0, 1) : 0); return c.rs; };
const createdOf = (c) => { if (c.ts === undefined) c.ts = Date.parse(c.album.created || '') || 0; return c.ts; };
function sortCards(list) {
  if (libMode === 'artists') return list;
  const byArtist = (a, b) => coll.compare(sortKey(a.album.artist), sortKey(b.album.artist)) || coll.compare(sortKey(a.album.name), sortKey(b.album.name));
  const out = list.slice();
  if (sortMode === 'title') out.sort((a, b) => coll.compare(sortKey(a.album.name), sortKey(b.album.name)) || coll.compare(sortKey(a.album.artist), sortKey(b.album.artist)));
  else if (sortMode === 'released') out.sort((a, b) => (releasedOf(a) || Infinity) - (releasedOf(b) || Infinity) || byArtist(a, b));   // oldest first; no date goes last
  else if (sortMode === 'recent') out.sort((a, b) => createdOf(b) - createdOf(a) || byArtist(a, b));
  else out.sort(byArtist);
  return out;
}
const computeShown = () => { const q = el.filter.value.trim().toLowerCase(); return sortCards([...gc.values()].filter((c) => matches(c, q))); };

function paintSort() {
  el.sortMenu.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.sort === sortMode)));
  $('#sortCur').textContent = SORTS[sortMode];
}
function closeSort() { el.sortMenu.classList.remove('open'); el.sortMenu.setAttribute('aria-hidden', 'true'); el.sortBtn.setAttribute('aria-expanded', 'false'); }
function openSort() {
  if (typeof trayOpen !== 'undefined' && trayOpen) closeTray();
  // sit the menu under the Sort button
  el.sortMenu.style.left = el.sortBtn.offsetLeft + 'px';
  // keep it on screen: if it would run past the window edge, slide it left
  const over = el.sortBtn.getBoundingClientRect().left + el.sortMenu.offsetWidth - (document.documentElement.clientWidth - 16);
  if (over > 0) el.sortMenu.style.left = Math.max(0, el.sortBtn.offsetLeft - over) + 'px';
  el.sortMenu.classList.add('open'); el.sortMenu.setAttribute('aria-hidden', 'false'); el.sortBtn.setAttribute('aria-expanded', 'true');
}
el.sortBtn.addEventListener('click', () => (el.sortMenu.classList.contains('open') ? closeSort() : openSort()));
document.addEventListener('pointerdown', (e) => { if (el.sortMenu.classList.contains('open') && !e.target.closest('#sortMenu, #sortBtn')) closeSort(); });
el.sortMenu.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sort]');
  if (!b) return;
  closeSort();
  if (b.dataset.sort === sortMode) return;
  sortMode = b.dataset.sort;
  try { localStorage.setItem('player.sort', sortMode); } catch { /* fine */ }
  paintSort();
  shown = computeShown();
  relayout(0, { fade: true });
});
paintSort();

/* ---------- the Library menu: All music, or one of the music libraries in Plex ---------- */
const poolBtn = $('#poolBtn'), poolMenu = $('#poolMenu');
let pools = [];
function closePool() { poolMenu.classList.remove('open'); poolMenu.setAttribute('aria-hidden', 'true'); poolBtn.setAttribute('aria-expanded', 'false'); }
function paintPool() {
  const cur = pools.find((p) => p.key === musicLib);
  $('#poolCur').textContent = cur ? cur.title : 'All';
  poolMenu.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.lib === musicLib)));
}
async function buildPools() {
  let secs = [];
  try { secs = await api.sections(); } catch { secs = []; }
  const n = new Map();
  for (const a of albums) n.set(a.libKey, (n.get(a.libKey) || 0) + 1);
  pools = secs.map((s) => ({ key: String(s.key), title: s.title || 'Music', n: n.get(String(s.key)) || 0 }));
  if (musicLib && !pools.some((p) => p.key === musicLib)) { musicLib = ''; applyFilter(); }
  poolBtn.hidden = pools.length < 2;      // one library: nothing to choose
  const row = (key, title, count) => `<button type="button" role="menuitemradio" data-lib="${esc(key)}"><span>${esc(title)}</span><span class="pool-n">${count.toLocaleString()}</span></button>`;
  poolMenu.innerHTML = row('', 'All music', albums.length) + pools.map((p) => row(p.key, p.title, p.n)).join('');
  paintPool();
}
poolBtn.addEventListener('click', () => {
  if (poolMenu.classList.contains('open')) return closePool();
  closeSort();
  if (typeof trayOpen !== 'undefined' && trayOpen) closeTray();
  poolMenu.style.left = poolBtn.offsetLeft + 'px';
  const over = poolBtn.getBoundingClientRect().left + poolMenu.offsetWidth - (document.documentElement.clientWidth - 16);
  if (over > 0) poolMenu.style.left = Math.max(0, poolBtn.offsetLeft - over) + 'px';
  poolMenu.classList.add('open'); poolMenu.setAttribute('aria-hidden', 'false'); poolBtn.setAttribute('aria-expanded', 'true');
});
document.addEventListener('pointerdown', (e) => { if (poolMenu.classList.contains('open') && !e.target.closest('#poolMenu, #poolBtn')) closePool(); });
poolMenu.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-lib]');
  if (!b) return;
  closePool();
  if (b.dataset.lib === musicLib) return;
  musicLib = b.dataset.lib;
  try { localStorage.setItem('player.musicLib', musicLib); } catch { /* fine */ }
  paintPool();
  applyFilter();
});

function applyFilter() {
  shown = computeShown();
  const active = el.filter.value.trim() || filterCount();
  const waiting = formatFilterOn() && fmtCache.size < scanTotal;
  el.status.textContent = gc.size && active && !shown.length && !waiting ? (libMode === 'artists' ? 'No artists match.' : 'No albums match those filters.') : '';
  el.filtBtn.classList.toggle('on', filterCount() > 0);
  el.filtN.hidden = !filterCount();
  el.filtN.textContent = filterCount();
  el.trayClear.disabled = !filterCount();
  relayout(0);
}
el.filter.addEventListener('input', applyFilter);

/* ---------- filter tray ---------- */
let scanStarted = false, scanTotal = 0, trayOpen = false, genreIndex = new Map(), fmtTickTimer = 0;
const TIERS = [['hires', 'Hi-Res'], ['cd', 'CD quality'], ['lossy', 'Lossy']];

function buildGenres() {
  genreIndex = new Map();
  for (const c of cards.values()) for (const g of genresOf(c.album)) {
    const e = genreIndex.get(g) || { n: 0, names: new Map() };
    e.n++;
    const raw = (Array.isArray(c.album.genres) && c.album.genres.find((x) => x && String(x.name || '').toLowerCase().trim() === g)) || null;
    const shownName = raw ? raw.name.trim() : (String(c.album.genre || '').split(/\s*(?:•|;)\s*/).find((x) => x.trim().toLowerCase() === g) || g);
    e.names.set(shownName, (e.names.get(shownName) || 0) + 1);
    genreIndex.set(g, e);
  }
  filters.genres.forEach((g) => { if (!genreIndex.has(g)) filters.genres.delete(g); });
}
const genreName = (g, e) => (g === '' ? 'No genre' : [...e.names.entries()].sort((a, b) => b[1] - a[1])[0][0]);

function chip(label, count, on, key) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'fchip'; b.dataset.key = key;
  b.setAttribute('aria-pressed', String(on));
  b.innerHTML = `<span>${esc(label)}</span>${count == null ? '' : `<small>${count.toLocaleString()}</small>`}`;
  return b;
}

function renderGenres() {
  const q = $('#genreSearch').value.trim().toLowerCase();
  const rows = [...genreIndex.entries()]
    .map(([g, e]) => ({ g, name: genreName(g, e), n: e.n }))
    .filter((r) => !q || r.name.toLowerCase().includes(q))
    .sort((a, b) => (filters.genres.has(b.g) - filters.genres.has(a.g)) || b.n - a.n || a.name.localeCompare(b.name));
  const box = $('#chipsGenre');
  box.replaceChildren(...(rows.length ? rows.map((r) => chip(r.name, r.n, filters.genres.has(r.g), r.g)) : [Object.assign(document.createElement('p'), { className: 'fchips-empty', textContent: q ? 'No genre by that name.' : 'No genres found.' })]));
}

function renderFormats() {
  const tierCount = new Map(), typeCount = new Map();
  for (const info of fmtCache.values()) if (info) {
    info.tiers.forEach((t) => tierCount.set(t, (tierCount.get(t) || 0) + 1));
    info.types.forEach((t) => typeCount.set(t, (typeCount.get(t) || 0) + 1));
  }
  const read = fmtCache.size >= scanTotal;
  $('#chipsQuality').replaceChildren(...TIERS.map(([k, label]) => chip(label, tierCount.get(k) || 0, filters.quality.has(k), k)));
  const types = [...new Set([...typeCount.keys(), ...filters.types])].sort((a, b) => (typeCount.get(b) || 0) - (typeCount.get(a) || 0));
  $('#chipsTypes').replaceChildren(...(types.length ? types.map((t) => chip(t, typeCount.get(t) || 0, filters.types.has(t), t)) : [Object.assign(document.createElement('p'), { className: 'fchips-empty', textContent: 'Reading your library…' })]));
  $('#scanFill').style.width = (scanTotal ? (fmtCache.size / scanTotal) * 100 : 0) + '%';
  $('#scan').classList.toggle('done', read);
  $('#scanNote').textContent = read ? '' : `Reading file formats… ${fmtCache.size.toLocaleString()} of ${scanTotal.toLocaleString()} albums. This happens once and is remembered.`;
}

// Reads the formats of every album in the background (the list from Navidrome doesn't include them).
function startScan() {
  if (scanStarted || !api) return;
  scanStarted = true;
  for (const c of cards.values()) if (!fmtCache.has(String(c.album.id))) loadFormat(c, true);
  fmtTick();
}

function fmtTick() {
  if (fmtTickTimer) return;
  fmtTickTimer = setTimeout(() => {
    fmtTickTimer = 0;
    saveFmtSoon();
    if (trayOpen) renderFormats();
    if (formatFilterOn()) {
      const done = fmtCache.size >= scanTotal;
      const next = computeShown();
      if (next.length !== shown.length && (page === 0 || done)) applyFilter();
      else if (done) applyFilter();
    }
  }, 400);
}

function openTray() {
  if (el.sortMenu.classList.contains('open')) closeSort();
  trayOpen = true;
  el.tray.classList.add('open'); el.tray.setAttribute('aria-hidden', 'false');
  el.filtBtn.setAttribute('aria-expanded', 'true');
  renderFormats(); renderGenres();
  startScan();
}
function closeTray() {
  trayOpen = false;
  el.tray.classList.remove('open'); el.tray.setAttribute('aria-hidden', 'true');
  el.filtBtn.setAttribute('aria-expanded', 'false');
}
el.filtBtn.addEventListener('click', () => (trayOpen ? closeTray() : openTray()));
document.addEventListener('pointerdown', (e) => { if (trayOpen && !e.target.closest('#tray, #filtBtn')) closeTray(); });

function toggleIn(set, key, btn) {
  set.has(key) ? set.delete(key) : set.add(key);
  btn.setAttribute('aria-pressed', String(set.has(key)));
  applyFilter();
}
$('#chipsQuality').addEventListener('click', (e) => { const b = e.target.closest('.fchip'); if (b) { toggleIn(filters.quality, b.dataset.key, b); startScan(); } });
$('#chipsTypes').addEventListener('click', (e) => { const b = e.target.closest('.fchip'); if (b) { toggleIn(filters.types, b.dataset.key, b); startScan(); } });
$('#chipsGenre').addEventListener('click', (e) => { const b = e.target.closest('.fchip'); if (b) { toggleIn(filters.genres, b.dataset.key, b); } });
$('#genreSearch').addEventListener('input', renderGenres);
el.trayClear.addEventListener('click', () => {
  filters.quality.clear(); filters.types.clear(); filters.genres.clear();
  renderFormats(); renderGenres(); applyFilter();
});

// Works out how many albums fit the window at the chosen size: as many rows as keep the covers close to
// the size asked for, then as many columns as the width needs.
function measure() {
  const lib = el.library.getBoundingClientRect(), pr = el.grid.getBoundingClientRect();
  const w = lib.width;
  if (w <= 0) return false;
  const s = SIZES[size];
  if (musicScroll()) {
    // Settings → Browsing → Music: "Scroll" — every album in one tall grid, scrolled up and down
    const cols = Math.max(1, Math.floor((w + s.gx) / (s.min + s.gx)));
    const cw = (w - (cols - 1) * s.gx) / cols, ch = cw + s.cap;
    const rows = Math.max(1, Math.ceil(shown.length / cols));
    L = { cols, rows, per: Math.max(1, shown.length), w, gx: s.gx, cw, ch, gy: s.gy };
    const st = el.grid.style;
    st.setProperty('--cols', cols); st.setProperty('--ch', ch.toFixed(1) + 'px'); st.setProperty('--cw', cw.toFixed(1) + 'px');
    st.setProperty('--gx', s.gx + 'px'); st.setProperty('--gy', s.gy + 'px');
    st.setProperty('--padl', (lib.left - pr.left).toFixed(1) + 'px'); st.setProperty('--w', w.toFixed(1) + 'px');
    st.height = (rows * ch + (rows - 1) * s.gy).toFixed(1) + 'px';
    el.grid.dataset.size = size;
    return true;
  }
  const top = pr.top + window.scrollY;
  const avail = window.innerHeight - top - RAIL_H - RESERVE;
  let rows = 1;
  for (let r = 12; r > 1; r--) {
    if ((avail - (r - 1) * s.gy) / r - s.cap >= s.min * 0.85) { rows = r; break; }
  }
  const cwCap = Math.max(90, (avail - (rows - 1) * s.gy) / rows - s.cap);
  const cw0 = Math.min(cwCap, s.min);
  const cols = Math.max(1, Math.ceil((w + s.gx) / (cw0 + s.gx)));
  const cw = Math.min(cwCap, (w - (cols - 1) * s.gx) / cols);
  const ch = cw + s.cap;
  L = { cols, rows, per: cols * rows, w, gx: s.gx, cw };
  const st = el.grid.style;
  st.setProperty('--cols', cols); st.setProperty('--ch', ch.toFixed(1) + 'px'); st.setProperty('--cw', cw.toFixed(1) + 'px');
  st.setProperty('--gx', s.gx + 'px'); st.setProperty('--gy', s.gy + 'px');
  st.setProperty('--padl', (lib.left - pr.left).toFixed(1) + 'px'); st.setProperty('--w', w.toFixed(1) + 'px');
  st.height = (rows * ch + (rows - 1) * s.gy).toFixed(1) + 'px';
  el.grid.dataset.size = size;
  return true;
}

function cardEl(c) {
  const album = c.album;
  const art = document.createElement('article');
  art.className = 'album';
  art.dataset.id = album.id;
  art.innerHTML =
    `<button class="open" type="button" aria-label="Open ${esc(album.name)}">` +
      '<span class="stage"><span class="glow"></span>' +
      `<span class="cover" role="img" aria-label="${album.isArtist ? 'Artist' : 'Cover'}: ${esc(album.name)}"><i class="fmt"></i></span></span>` +
      `<span class="caption"><b>${esc(album.name)}</b><span class="sub${album.isArtist ? '' : ' alink'}">${esc(album.artist)}</span></span>` +
    '</button>' +
    (album.isArtist ? '' : `<button class="chip" type="button" aria-label="Play ${esc(album.name)}">` +
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>' +
    '</button>');
  if (c.pal !== undefined) applyPalette(art, c.pal);
  c.el = art;
  if (fmtCache.has(String(album.id))) applyFormat(c, fmtCache.get(String(album.id)), false);
  return art;
}

const pageCards = (p) => shown.slice(p * L.per, (p + 1) * L.per);

// A lightweight, non-interactive copy of a card, used for the glimpse at the edges.
function peekCard(c) {
  const art = document.createElement('article');
  art.className = 'pk';
  art.innerHTML = '<span class="stage"><span class="glow"></span><span class="cover"></span></span>' +
    `<span class="caption"><b>${esc(c.album.name)}</b><span class="sub">${esc(c.album.artist)}</span></span>`;
  if (c.album.coverArt && api) art.style.setProperty('--cover', `url("${api.coverUrl(c.album.coverArt, 400)}")`);
  return art;
}

function peekGroup(indices, left) {
  const g = document.createElement('div');
  g.className = 'peek';
  g.setAttribute('aria-hidden', 'true');
  g.style.left = left + 'px';
  for (const i of indices) if (shown[i]) g.appendChild(peekCard(shown[i]));
  return g;
}

function buildPage(p) {
  const pg = document.createElement('div');
  pg.className = 'pg';
  for (const c of pageCards(p)) pg.appendChild(cardEl(c));
  // the last column of the page before and the first column of the page after sit just outside this one
  // and travel with it, so while sliding everything moves as one strip
  if (p > 0) {
    const start = (p - 1) * L.per, col = [];
    for (let r = 0; r < L.rows; r++) col.push(start + r * L.cols + (L.cols - 1));
    pg.appendChild(peekGroup(col, -(L.cw + L.gx)));
  }
  if ((p + 1) * L.per < shown.length) {
    const start = (p + 1) * L.per, col = [];
    for (let r = 0; r < L.rows; r++) col.push(start + r * L.cols);
    pg.appendChild(peekGroup(col, L.w + L.gx));
  }
  return pg;
}

function dropPage(pg) {
  if (!pg) return;
  for (const n of pg.querySelectorAll('.album')) {
    // look in both maps: after switching Albums/Artists, the old page's cards belong to the other one
    const c = cards.get(n.dataset.id) || artistCards.get(n.dataset.id);
    if (c) { unloadCard(c); c.el = null; }
  }
  pg.remove();
}

// Covers load as a page appears and are released when it leaves, so memory stays small.
function loadCard(c) {
  if (!c || !api || !c.album.coverArt) return Promise.resolve();
  if (c.state === 'ready') {
    // already loaded earlier: make sure a freshly built card actually shows it
    if (c.el && !c.el.style.getPropertyValue('--cover')) c.el.style.setProperty('--cover', `url("${api.coverUrl(c.album.coverArt, 400)}")`);
    return Promise.resolve();
  }
  if (c.state === 'loading' && c.wait) return c.wait;
  const url = api.coverUrl(c.album.coverArt, 400);
  const img = new Image();
  c.state = 'loading'; c.img = img;
  c.wait = new Promise((resolve) => {
    img.src = url;
    // decode() does the heavy picture work off the main thread, so the page lands without a hitch.
    (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => {
      if (c.img === img && c.state === 'loading') {
        c.img = null;
        if (img.naturalWidth) {
          c.state = 'ready';
          if (c.el) c.el.style.setProperty('--cover', `url("${url}")`);
          if (c.pal === undefined) c.pal = paletteFromImage(img);
          if (c.el) applyPalette(c.el, c.pal);
        } else { c.state = 'idle'; }
      }
      resolve();
    });
  });
  return c.wait;
}

function unloadCard(c) {
  if (c.state === 'loading' && c.img) c.img.src = '';
  c.img = null; c.state = 'idle'; c.wait = null;
  if (c.el) c.el.style.removeProperty('--cover');
}

function prefetch(p) {
  if (!api || p < 0 || p >= pageCount()) return;
  paintFormats(pageCards(p), true);
  for (const c of pageCards(p)) {
    if (!c.album.coverArt) continue;
    const im = new Image();
    im.src = api.coverUrl(c.album.coverArt, 400);
    warm.push(im);
  }
  if (warm.length > 150) warm.splice(0, warm.length - 150);
}

// Rebuilds the page on screen, keeping the album at `anchor` (an index in `shown`) in view.
function relayout(anchor = 0, { fade = false } = {}) {
  slideToken++; sliding = false; pendingPage = null;
  el.grid.classList.remove('sliding');
  for (const a of el.grid.getAnimations({ subtree: true })) a.cancel();
  dropPage(pageEl);
  for (const n of [...el.grid.children]) dropPage(n);
  pageEl = null;
  if (!measure()) { layoutDirty = true; return; }
  layoutDirty = false;
  page = Math.min(pageCount() - 1, Math.max(0, Math.floor(anchor / L.per)));
  pageEl = buildPage(page);
  el.grid.appendChild(pageEl);
  if (musicScroll()) watchCovers(); else { pageCards(page).forEach(loadCard); paintFormats(pageCards(page)); }
  el.grid.classList.toggle('scrolling-grid', musicScroll());
  if (fade && !reduce) pageEl.animate([{ opacity: 0, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
  el.rail.parentElement.hidden = !shown.length || musicScroll(); // show the strip before measuring it
  paintMusicAZ();
  buildRail();
  paintPager();
  setTimeout(() => { prefetch(page + 1); prefetch(page - 1); }, 250);
}

async function goTo(target, { instant = false, from = null } = {}) {
  if (view !== 'library' || opening || !pageEl || musicScroll()) return;
  target = Math.max(0, Math.min(pageCount() - 1, target));
  if (sliding) { pendingPage = target; return; }
  if (target === page) return;
  const dir = target > page ? 1 : -1;
  const old = pageEl, next = buildPage(target);
  const nextCards = pageCards(target);

  if (instant || reduce) {
    el.grid.appendChild(next);
    nextCards.forEach(loadCard);
    paintFormats(nextCards);
    dropPage(old); pageEl = next; page = target;
    paintPager();
    setTimeout(() => { prefetch(page + 1); prefetch(page - 1); }, 250);
    return;
  }

  const token = ++slideToken;
  sliding = true; slidingTo = target;
  el.grid.classList.add('sliding');
  next.style.opacity = '0';
  el.grid.appendChild(next);
  paintFormats(nextCards);
  await Promise.race([Promise.all(nextCards.map(loadCard)), wait(500)]); // arrive with the covers already in place
  if (token !== slideToken) return;

  const dist = L.w + L.gx, dur = 640, easing = 'cubic-bezier(.22,.8,.2,1)'; // exactly one page plus one gap, so the albums stay evenly spaced
  next.style.opacity = '';
  const anims = [
    old.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-dir * dist}px)` }], { duration: dur, easing, fill: 'forwards' }),
    next.animate([{ transform: `translateX(${dir * dist}px)` }, { transform: 'translateX(0)' }], { duration: dur, easing, fill: 'backwards' }),
  ];
  // the columns trail the leading edge a little and catch up, so the strip flows like a wave
  nextCards.forEach((c, i) => {
    const j = dir > 0 ? i % L.cols : L.cols - 1 - (i % L.cols);
    if (!j) return;
    c.el.animate([{ transform: `translateX(${dir * j * 14}px)` }, { transform: 'none' }], { duration: dur, easing, fill: 'backwards' });
  });
  paintPager(target);
  await Promise.all(anims.map((a) => a.finished.catch(() => {})));
  if (token !== slideToken) return;

  dropPage(old);
  pageEl = next; page = target; sliding = false;
  el.grid.classList.remove('sliding');
  paintPager();
  const q = pendingPage; pendingPage = null;
  if (q != null && q !== page) return goTo(q);
  setTimeout(() => { prefetch(page + 1); prefetch(page - 1); }, 200);
}

const stepBy = (d) => goTo((pendingPage != null ? pendingPage : sliding ? slidingTo : page) + d);

/* the strip under the albums: letters to jump to, and where you are */
let railW = 0;
const thumbW = () => Math.max(10, railW / pageCount());
const railX = (p) => { const n = pageCount(); const tw = thumbW(); return (n > 1 ? p / (n - 1) : 0) * (railW - tw) + tw / 2; };
const initialOf = (a, byTitle = false) => {
  const ch = (a.isArtist ? a.name : (byTitle ? (a.name || a.artist || '') : (a.artist || a.name || ''))).replace(/^the\s+/i, '').trim().normalize('NFD').charAt(0).toUpperCase();
  return /[A-Z]/.test(ch) ? ch : '#';
};
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// What the strip along the bottom shows: letters when sorted by artist or title, months when sorted by date added.
function railLabel(c) {
  if (libMode !== 'artists' && sortMode === 'recent') {
    const t = createdOf(c);
    if (!t) return '—';
    const d = new Date(t), thisYear = new Date().getFullYear();
    return d.getFullYear() === thisYear ? MONTHS[d.getMonth()] : `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
  }
  if (libMode !== 'artists' && sortMode === 'released') return c.album.year ? String(c.album.year) : '—';
  return initialOf(c.album, libMode !== 'artists' && sortMode === 'title');
}

function buildRail() {
  el.rail.querySelectorAll('.rl').forEach((n) => n.remove());
  railW = el.rail.clientWidth;
  if (!railW || !shown.length) return;
  const seen = new Set(); let lastX = -99;
  shown.forEach((c, i) => {
    const ch = railLabel(c);
    if (seen.has(ch)) return;
    seen.add(ch);
    const p = Math.floor(i / L.per), x = railX(p);
    if (x - lastX < (ch.length > 1 ? 40 : 22)) return; // too close to the one before; skip it
    lastX = x;
    const s = document.createElement('span');
    s.className = 'rl'; s.dataset.page = p; s.textContent = ch; s.style.left = x + 'px';
    el.rail.appendChild(s);
  });
}

function paintPager(showing = page) {
  const n = pageCount(), total = shown.length;
  const a = showing * L.per + 1, b = Math.min(total, (showing + 1) * L.per);
  $('#total').textContent = !gc.size ? '' : shown.length.toLocaleString();
  el.count.textContent = !gc.size ? '' : !total ? '0 albums' : musicScroll() ? '' : `${a.toLocaleString()}–${b.toLocaleString()} of ${total.toLocaleString()}`;
  el.pgPrev.disabled = showing <= 0;
  el.pgNext.disabled = showing >= n - 1;
  const tw = thumbW();
  el.railThumb.style.width = tw + 'px';
  el.railThumb.style.left = (railX(showing) - tw / 2) + 'px';
  let on = null;
  for (const s of el.rail.querySelectorAll('.rl')) if (Number(s.dataset.page) <= showing) on = s;
  el.rail.querySelectorAll('.rl').forEach((s) => s.classList.toggle('on', s === on));
}

el.pgPrev.addEventListener('click', () => stepBy(-1));
el.pgNext.addEventListener('click', () => stepBy(1));

let scrubbing = false;
function railPage(e) {
  const r = el.rail.getBoundingClientRect(), tw = thumbW(), n = pageCount();
  const f = Math.min(1, Math.max(0, (e.clientX - r.left - tw / 2) / Math.max(1, r.width - tw)));
  return Math.round(f * (n - 1));
}
el.rail.addEventListener('pointerdown', (e) => {
  const letter = e.target.closest('.rl');
  if (letter) { goTo(Number(letter.dataset.page)); return; }
  scrubbing = true;
  el.rail.setPointerCapture(e.pointerId);
  goTo(railPage(e), { instant: true });
});
el.rail.addEventListener('pointermove', (e) => { if (scrubbing && !sliding) goTo(railPage(e), { instant: true }); });
const endScrub = () => { scrubbing = false; };
el.rail.addEventListener('pointerup', endScrub);
el.rail.addEventListener('pointercancel', endScrub);
// Mouse hover: the nearest letter lights up in the accent colour and a soft glow follows the pointer along the line.
let hotLetter = null;
function hotAt(e) {
  if (e.pointerType !== 'mouse') return;
  const r = el.rail.getBoundingClientRect(), x = e.clientX - r.left;
  el.rail.style.setProperty('--hx', x + 'px');
  let best = null, bd = 28;
  el.rail.querySelectorAll('.rl').forEach((n) => { const d = Math.abs(n.offsetLeft - x); if (d < bd) { bd = d; best = n; } });
  if (best !== hotLetter) { if (hotLetter) hotLetter.classList.remove('hot'); if (best) best.classList.add('hot'); hotLetter = best; }
}
el.rail.addEventListener('pointermove', hotAt);
el.rail.addEventListener('pointerleave', () => { if (hotLetter) hotLetter.classList.remove('hot'); hotLetter = null; el.rail.style.removeProperty('--hx'); });

/* size: small / medium / large */
el.sizes.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-size]');
  if (!b || b.dataset.size === size) return;
  size = b.dataset.size;
  try { localStorage.setItem('player.size', size); } catch {}
  el.sizes.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  relayout(page * L.per, { fade: true });
});

/* moving between pages: wheel, trackpad, touch, keys */
let wheelAcc = 0, wheelLock = false, wheelTimer = 0;
el.library.addEventListener('wheel', (e) => {
  if (view !== 'library' || e.ctrlKey || e.target.closest('input, .tray') || musicScroll()) return; // the filter tray scrolls itself; in Scroll mode the page scrolls normally
  const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
  // Over the albums and the strip, the wheel always moves through the albums. Elsewhere a tall page can still scroll.
  if (!horiz && !e.target.closest('.pager, .railrow') && document.documentElement.scrollHeight > window.innerHeight + 4) return;
  e.preventDefault();
  const d = horiz ? e.deltaX : e.deltaY;
  if (e.deltaMode === 1 || Math.abs(d) >= 100) { stepBy(d > 0 ? 1 : -1); return; } // a mouse wheel notch is one page
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelLock = false; wheelAcc = 0; }, 150); // a trackpad swipe is one page, however long it coasts
  if (wheelLock) return;
  wheelAcc += d;
  if (Math.abs(wheelAcc) >= 40) { wheelLock = true; stepBy(wheelAcc > 0 ? 1 : -1); }
}, { passive: false });

let touch = null, swiped = false;
el.grid.addEventListener('pointerdown', (e) => { touch = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY }; swiped = false; });
el.grid.addEventListener('pointerup', (e) => {
  if (!touch) return;
  const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) { swiped = true; stepBy(dx < 0 ? 1 : -1); }
});
el.grid.addEventListener('click', (e) => { if (swiped) { e.stopPropagation(); e.preventDefault(); swiped = false; } }, true);

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (view !== 'library') { layoutDirty = true; return; }
    if (shown.length || gc.size) relayout(page * L.per);
  }, 140);
});

el.grid.addEventListener('click', (e) => {
  const card = e.target.closest('.album');
  if (!card) return;
  if (libMode === 'artists') { if (e.target.closest('.open')) openArtist(card.dataset.id.slice(3), card); return; }
  if (e.target.closest('.chip')) playFromCard(card.dataset.id);
  else if (e.target.closest('.caption .sub')) { const c = cards.get(card.dataset.id); if (c) openArtistForName(c.album.artist, c.album.artistId); }
  else if (e.target.closest('.open')) openAlbum(card.dataset.id);
});

/* ---------- album page ---------- */
function preload(url, timeout = 2500) {
  return new Promise((resolve) => {
    const img = new Image();
    const t = setTimeout(() => resolve(null), timeout);
    img.onload = () => { clearTimeout(t); resolve(img); };
    img.onerror = () => { clearTimeout(t); resolve(null); };
    img.src = url;
  });
}

function sortSongs(songs) {
  return [...(songs || [])].sort((a, b) => (a.discNumber || 1) - (b.discNumber || 1) || (a.track || 0) - (b.track || 0));
}

function eyebrow(a) {
  if (a.isCompilation || /^various artists$/i.test(a.artist || '')) return 'Compilation';
  const type = a.releaseTypes && a.releaseTypes[0];
  return type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Album';
}

// One short name per track: "FLAC 24/96" when Plex gave the details, else the file type and bit rate, else just the type.
function songFormat(s) {
  const sfx = (s.suffix || '').toUpperCase();
  if (s.bitDepth && s.samplingRate) { const q = `${s.bitDepth}/${+(s.samplingRate / 1000).toFixed(1)}`; return { text: `${sfx} ${q}`, q, known: true }; }
  if (s.bitRate) return { text: `${sfx} ${s.bitRate}`, q: `${sfx} ${s.bitRate}`, known: false };
  return { text: sfx || '—', q: sfx || '—', known: false };
}
// Tracks Plex gave no bit depth / sample rate for are left out of the "Mixed" decision when other tracks do have them,
// so one unreadable track doesn't turn a whole hi-res album into "Mixed".
function formatLabel(songs) {
  const all = songs.map(songFormat);
  const known = all.filter((f) => f.known);
  const use = known.length ? known : all;
  const labels = new Set(use.map((f) => f.text));
  if (labels.size === 1) return [...labels][0];
  // Same bit depth and sample rate, only the file type differs (say FLAC and ALAC copies): the quality is one thing.
  const quals = new Set(use.map((f) => f.q));
  if (known.length && quals.size === 1) return [...quals][0];
  return 'Mixed';
}
// For the tooltip on a "Mixed" tag: which formats there are, and how many tracks of each.
function formatBreakdown(songs) {
  const counts = new Map();
  for (const f of songs.map(songFormat)) counts.set(f.text, (counts.get(f.text) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n}× ${t}`).join(', ');
}

// "About" text under the album cover: Plex's summary for the album, shown only when there is one
function fillAbout(text) {
  const box = $('#dAbout'), t = $('#dAboutText'), more = $('#dAboutMore');
  box.classList.remove('open', 'scrolls', 'at-top', 'at-end'); t.scrollTop = 0;
  text = String(text || '').trim();
  if (!text) { box.hidden = true; t.textContent = ''; return; }
  const paras = bioParagraphs(text);
  t.replaceChildren(...paras.map((p) => { const n = document.createElement('p'); n.textContent = p; return n; }));
  box.hidden = false; box.classList.add('in'); more.textContent = 'Read more'; more.hidden = false;
  requestAnimationFrame(() => {
    const first = t.firstElementChild;
    more.hidden = !(paras.length > 1 || (first && first.scrollHeight > first.clientHeight + 2));
  });
}
$('#dAboutMore').addEventListener('click', () => {
  const box = $('#dAbout'), open = box.classList.toggle('open');
  $('#dAboutMore').textContent = open ? 'Show less' : 'Read more';
  $('#dAboutText').scrollTop = 0;
});

function fillDetail(card, album, url, img) {
  detailAlbum = album;
  detailTracks = sortSongs(album.song);
  $('#folderNote').hidden = true;

  el.detail.style.setProperty('--cover', url ? `url("${url}")` : 'none');
  if (card.pal === undefined && img) card.pal = paletteFromImage(img);
  applyPalette(el.detail, card.pal || null);
  el.detailCover.setAttribute('aria-label', `Cover: ${album.name}`);

  fillAbout(album.summary);
  $('#dEyebrow').textContent = eyebrow(album);
  $('#dTitle').textContent = album.name;
  $('#dArtist').innerHTML = album.artist ? `<button type="button" class="alink" data-artist="${esc(album.artist)}" data-aid="${esc(album.artistId || '')}">${esc(album.artist)}</button>` : '';
  $('#dYear').textContent = album.year || (album.originalReleaseDate && album.originalReleaseDate.year) || '—';
  $('#dGenre').textContent = album.genre || (album.genres && album.genres[0] && album.genres[0].name) || '—';
  { const fl = detailTracks.length ? formatLabel(detailTracks) : '—'; $('#dFormat').textContent = fl; const bd = detailTracks.length ? formatBreakdown(detailTracks) : ''; $('#dFormat').title = bd.includes(', ') ? bd : ''; }
  $('#dLen').textContent = album.duration ? fmtLong(album.duration) : '—';

  if (!detailTracks.length) { el.discs.innerHTML = '<p class="status" data-rise>No tracks found for this album.</p>'; return; }

  const discTitles = new Map((album.discTitles || []).map((d) => [d.disc, d.title]));
  const discs = new Map();
  detailTracks.forEach((t, i) => {
    const d = t.discNumber || 1;
    if (!discs.has(d)) discs.set(d, []);
    discs.get(d).push({ t, i });
  });
  const multi = discs.size > 1;
  let html = '';
  for (const [n, items] of discs) {
    const secs = items.reduce((sum, x) => sum + (x.t.duration || 0), 0);
    const label = multi ? `Disc ${n}${discTitles.get(n) ? ' · ' + esc(discTitles.get(n)) : ''}` : 'Tracks';
    html += `<div class="disc-head" data-rise><span>${label}</span><span>${items.length} track${items.length === 1 ? '' : 's'} · ${fmt(secs)}</span></div><ol class="tracks">`;
    items.forEach(({ t, i }, k) => {
      const showArtist = t.artist && t.artist !== album.artist;
      html += `<li data-rise><button class="row lit${showArtist ? '' : ' solo'}" type="button" data-i="${i}">` +
        `<span class="num"><span class="n">${t.track || k + 1}</span>${ROW_CIRCLE}<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span>` +
        `<span class="t"><b>${esc(t.title)}</b>${showArtist ? `<span class="alink" data-artist="${esc(t.artist)}" data-aid="${esc(t.artistId || '')}">${esc(t.artist)}</span>` : ''}</span>` +
        `<span class="dur">${fmt(t.duration)}</span></button></li>`;
    });
    html += '</ol>';
  }
  el.discs.innerHTML = html;
  updateRows();
}

async function openAlbum(id, opts = {}) {
  if (opening || (view !== 'library' && view !== 'detail' && view !== 'artist' && view !== 'tracks')) return;
  const card = cards.get(String(id));
  if (!card) return;
  const fromDetail = view === 'detail'; // opened from search while another album is showing
  const fromArtist = view === 'artist';
  const fromTracks = view === 'tracks';
  if (fromArtist) { detailFrom = 'artist'; artScroll = window.scrollY; } else if (fromTracks) detailFrom = 'tracks'; else detailFrom = null;
  opening = true;
  try {
    const url = card.album.coverArt ? api.coverUrl(card.album.coverArt, 1000) : null;
    const [data, img] = await Promise.all([api.album(id), url ? preload(url) : null]);

    const coverEl = fromArtist ? $(`#artAlbums .a-alb[data-id="${CSS.escape(String(id))}"] .cover`) : !fromDetail && !fromTracks && card.el && card.el.querySelector('.cover');
    const from = coverEl ? coverEl.getBoundingClientRect() : null;
    if (!fromDetail && !fromArtist && !fromTracks) libScroll = window.scrollY;
    openId = String(id);

    fillDetail(card, data, url, img);
    $('#backLabel').textContent = fromTracks ? 'Tracks' : fromArtist ? (findArtist(card.album.artist, card.album.artistId) || { name: 'Artists' }).name : 'Albums'; // names where Back leads
    setView('detail');
    layoutPlayer();
    window.scrollTo(0, 0);
    const to = el.detailCover.getBoundingClientRect();
    settle(el.detail, from && from.width ? fly(el.detailCover, from, to, 780) : null);
    rise([...el.detail.querySelectorAll('[data-rise]')], 220, 40);
    $('#backBtn').focus({ preventScroll: true });
    if (opts.play) {
      const i = detailTracks.findIndex((t) => String(t.id) === String(opts.play));
      if (i >= 0) startQueue(detailAlbum, detailTracks, i);
    }
  } catch (err) {
    libraryFailed(err);
  } finally {
    opening = false;
  }
}

/* ---------- search (its own feature: albums, artists and tracks) ---------- */
let searchStarted = false;
let searchUi = null;   // the search window (also shows an actor's films and shows)
// After choosing an artist (or "See all") in search, the Albums page is narrowed. A pink "All albums" pill leads back.
let scope = null; // { text, page }
function paintScope() {
  if (scope && el.filter.value !== scope.text) scope = null; // typed over it: it's an ordinary filter now
  const on = !!scope;
  $('#scope').hidden = !on;
  $('#scopeText').textContent = on ? scope.label : '';
}
function clearScope(restore = true) {
  if (!scope) return;
  const back = scope.page;
  scope = null; paintScope();
  el.filter.value = '';
  applyFilter();
  if (restore && back > 0) goTo(Math.min(back, pageCount() - 1), { instant: true });
}
function showAlbumsFor(text, label) {
  if (view === 'tracks') { leaveToLibrary(); if (libMode !== 'albums') setLibMode('albums'); }
  if (view === 'detail') closeAlbum();
  if (view !== 'library') return;
  scope = { text, label, page: scope ? scope.page : page };
  el.filter.value = text;
  applyFilter();
  paintScope();
  window.scrollTo(0, 0);
}
$('#scopeBack').addEventListener('click', () => { clearScope(); });
el.filter.addEventListener('input', paintScope);

function startSearch() {
  $('#searchBtn').hidden = false;
  if (searchStarted) return;
  searchStarted = true;
  searchUi = initSearch({
    api: { coverUrl: (...a) => api.coverUrl(...a), searchTracks: (...a) => api.searchTracks(...a), posterUrl: (...a) => api.posterUrl(...a), withActor: (...a) => api.withActor(...a), searchPeople: (...a) => api.searchPeople(...a) },
    getCards: () => cards,
    getVideo: async () => {
      const films = await api.allMovies().catch(() => []);
      const shows = [];
      for (const sec of await api.showSections().catch(() => [])) shows.push(...await api.allShows(sec).catch(() => []));
      return { films, shows };
    },
    onFilm: (id) => openFilmPage(id),
    onShow: (id) => openShowPage(id),
    onAlbum: (id) => { if (['home', 'movies', 'tv'].includes(view)) leaveToLibrary(); openAlbum(id); },
    onArtist: (name) => openArtistForName(name),
    onAllAlbums: (q) => showAlbumsFor(q, `Matching “${q}”`),
    onTrack: (song) => { if (song.albumId && cards.has(String(song.albumId))) openAlbum(song.albumId, { play: song.id }); },
  });
}

function closeAlbum() {
  if (view !== 'detail') return;
  const from = el.detailCover.getBoundingClientRect();
  if (detailFrom === 'artist' && openArtistKey) { // back to the artist page it was opened from
    const id = openId;
    openId = null; detailFrom = null;
    setView('artist');
    layoutPlayer();
    window.scrollTo(0, artScroll);
    const cov = $(`#artAlbums .a-alb[data-id="${CSS.escape(String(id))}"] .cover`);
    const to = cov && cov.getBoundingClientRect();
    settle(el.artist, cov && to.width ? fly(cov, from, to, 700) : null);
    rise([$('#artBack')], 150, 60);
    return;
  }
  if (detailFrom === 'tracks') { // back to the Tracks page, on the same page of tracks
    openId = null; detailFrom = null;
    setView('tracks');
    layoutPlayer();
    window.scrollTo(0, 0);
    tracks.show({ keep: true });
    settle(el.tracks, null);
    return;
  }
  const card = cards.get(openId);
  openId = null;
  setView('library');
  layoutPlayer();
  window.scrollTo(0, libScroll);
  // If the window changed size while the album was open, or its page was let go, bring its page back first.
  if (layoutDirty || !card || !card.el || !card.el.isConnected) relayout(Math.max(0, card ? shown.indexOf(card) : 0));
  const coverEl = card && card.el && card.el.querySelector('.cover');
  const to = coverEl ? coverEl.getBoundingClientRect() : null;
  const canFly = to && to.width > 0;
  settle(el.library, canFly ? fly(coverEl, from, to, 700) : null, () => {
    if (card && card.el) card.el.querySelector('.open').focus({ preventScroll: true });
  });
  rise([$('.lib-head', el.library), card && card.el && card.el.querySelector('.caption')].filter(Boolean), 200, 70);
}

$('#backBtn').addEventListener('click', closeAlbum);

el.discs.addEventListener('click', (e) => {
  const al = e.target.closest('.alink');
  if (al) { e.stopPropagation(); return openArtistForName(al.dataset.artist, al.dataset.aid); }
  const row = e.target.closest('.row');
  if (!row) return;
  const i = +row.dataset.i;
  if (queueAlbum && detailAlbum && String(queueAlbum.id) === String(detailAlbum.id) && queue[cur] && detailTracks[i] && String(queue[cur].id) === String(detailTracks[i].id)) togglePlay();
  else startQueue(detailAlbum, detailTracks, i);
});
// Opens the album's folder on this computer. If this computer can't see the folder under the same name Navidrome uses,
// the note says exactly what Navidrome reported, so the folder mapping in config.json can be filled in.
$('#openFolder').addEventListener('click', async () => {
  const note = $('#folderNote');
  const paths = detailTracks.map((t) => t.path).filter(Boolean);
  note.hidden = false; note.textContent = 'Opening…';
  let r;
  try {
    r = await (await fetch('/local/open-folder', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify({ paths, artist: detailAlbum && detailAlbum.artist, album: detailAlbum && detailAlbum.name }) })).json();
  } catch { r = { ok: false, error: "Couldn't reach the Player helper." }; }
  if (r.ok) { note.hidden = true; return; }
  note.textContent = '';
  note.append(r.error || "Couldn't open the folder.");
  if (r.wanted) {
    const d = document.createElement('div');
    d.style.marginTop = '.6rem';
    d.textContent = r.loaded
      ? `Player looked for a folder with that name inside the ${r.loaded} music folder${r.loaded === 1 ? '' : 's'} listed in config.json: ${(r.looked || []).join('  |  ')}`
      : 'config.json has no "musicFolders" list yet. Add the folders where your music lives, as this computer sees them, for example "musicFolders": [{ "navidrome": "", "here": "D:/Music/My Music" }].';
    note.append(d);
  }
});
$('#playAll').addEventListener('click', () => { if (detailTracks.length) startQueue(detailAlbum, detailTracks, 0); });
/* Play to…: pick where something should play, and it starts there */
const ptMenu = $('#playToMenu'), ptBtn = $('#playTo');
document.body.append(ptMenu);   // lives on the page itself so it can open anywhere (button or right-click)
let ptAction = null, ptShuffle = false, ptShowMode = false, ptAnchor = null;
function closePlayTo() { ptMenu.hidden = true; ptBtn.setAttribute('aria-expanded', 'false'); ptAction = null; }
function placePlayTo() {
  const w = ptMenu.offsetWidth, h = ptMenu.offsetHeight;
  let x, y;
  if (ptAnchor.el) { const r = ptAnchor.el.getBoundingClientRect(); x = r.left; y = r.bottom + 8; if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 8); }
  else { x = ptAnchor.x; y = ptAnchor.y; if (y + h > innerHeight - 8) y = Math.max(8, innerHeight - h - 8); }
  ptMenu.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
  ptMenu.style.top = y + 'px';
}
function renderPlayTo() {
  const rows = [{ id: '', label: 'This computer', sub: '', on: !castTarget }].concat(castDevices.filter((d) => !d.secondary).map((d) => ({
    id: d.id, label: d.name, sub: d.offline ? 'not answering' : d.kind === 'airplay' ? (d.pairing === 'Mandatory' && !d.paired ? 'needs pairing' : 'AirPlay') : d.model, on: !!castTarget && castTarget.id === d.id, off: d.offline,
  })));
  const head = document.createElement('p'); head.className = 'pt-head'; head.textContent = 'Play on';
  const nodes = [head];
  if (ptShowMode) {
    const m = document.createElement('div'); m.className = 'pt-mode';
    m.innerHTML = `<button type="button" data-mode="play" aria-pressed="${!ptShuffle}">In order</button><button type="button" data-mode="shuffle" aria-pressed="${ptShuffle}">Shuffle</button>`;
    nodes.push(m);
  }
  rows.forEach((r) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dev' + (r.off ? ' off' : ''); b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', String(r.on)); b.dataset.id = r.id;
    b.innerHTML = `<i></i><span>${esc(r.label)}${r.sub ? ` <em>${esc(r.sub)}</em>` : ''}</span>`;
    nodes.push(b);
  });
  if (castLoading) { const n = document.createElement('p'); n.className = 'pt-note'; n.textContent = 'Looking for more players…'; nodes.push(n); }
  ptMenu.replaceChildren(...nodes);
  placePlayTo();
}
// action(): starts the music once the speaker is chosen. opts: { el } or { x, y } for where to open, mode: show the In order / Shuffle switch.
async function openPlayTo(opts, action) {
  ptAction = action; ptAnchor = opts; ptShowMode = !!opts.mode; if (opts.mode) ptShuffle = false;
  ptMenu.hidden = false; ptBtn.setAttribute('aria-expanded', String(opts.el === ptBtn));
  renderPlayTo();
  await loadCast(false);
  if (!ptMenu.hidden && ptAction === action) renderPlayTo();
}
ptBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!ptMenu.hidden) { closePlayTo(); return; }
  openPlayTo({ el: ptBtn, mode: true }, () => { if (!detailTracks.length) return; if (ptShuffle) shuffleAlbum(); else startQueue(detailAlbum, detailTracks, 0); });
});
ptMenu.addEventListener('click', async (e) => {
  e.stopPropagation();
  const m = e.target.closest('[data-mode]');
  if (m) { ptShuffle = m.dataset.mode === 'shuffle'; renderPlayTo(); return; }
  const b = e.target.closest('.dev'); if (!b || b.classList.contains('off')) return;
  const id = b.dataset.id, action = ptAction;
  closePlayTo();
  if (!action) return;
  await chooseCast(id);
  const ok = id ? !!castTarget && castTarget.id === id : !castTarget;
  if (ok) action();
  else openVol();   // pairing or an error: the speaker panel shows what's needed
});
document.addEventListener('click', (e) => { if (!ptMenu.hidden && !e.target.closest('#playToMenu')) closePlayTo(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ptMenu.hidden) closePlayTo(); });
addEventListener('resize', () => { if (!ptMenu.hidden) closePlayTo(); });
// right-click a track on an album page: play from that track on a chosen speaker
el.discs.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.row'); if (!row) return;
  e.preventDefault();
  const i = +row.dataset.i;
  openPlayTo({ x: e.clientX, y: e.clientY }, () => { if (detailTracks[i]) startQueue(detailAlbum, detailTracks, i); });
});
function shuffleAlbum() {
  if (!detailTracks.length) return;
  let i;
  do { i = Math.floor(Math.random() * detailTracks.length); } while (detailTracks.length > 1 && queueAlbum && String(queueAlbum.id) === String(detailAlbum.id) && i === cur);
  startQueue(detailAlbum, detailTracks, i);
}
$('#shuffle').addEventListener('click', shuffleAlbum);

/* Edit: change an album's title, year and summary, or pick another cover (it is written to Plex itself) */
let albumEditor = null;
$('#editAlbum').addEventListener('click', () => {
  if (albumEditor || !detailAlbum) return;
  const id = String(detailAlbum.id);
  const nowAlbum = () => (cards.get(id) || {}).album || detailAlbum;
  albumEditor = openEditor({
    root: document.body, esc, api, type: 9, noun: 'album', music: true,
    getItem: () => { const x = nowAlbum(); return { id, title: x.name, artist: x.artist || '', year: x.year || '', summary: x.summary || '', libKey: x.libKey || detailAlbum.libKey || '' }; },
    refresh: async () => { await api.refreshAlbum(id); },
    onClose: async (changed) => {
      albumEditor = null;
      if (!changed || openId !== id) return;
      try {
        const card = cards.get(id), x = nowAlbum();
        if (card && card.el) {
          const b = card.el.querySelector('.caption b'); if (b) b.textContent = x.name;
          const o = card.el.querySelector('.open'); if (o) o.setAttribute('aria-label', `Open ${x.name}`);
          if (x.coverArt) card.el.style.setProperty('--cover', `url("${api.coverUrl(x.coverArt, 400)}")`);
        }
        const [data, img] = await Promise.all([api.album(id), x.coverArt ? preload(api.coverUrl(x.coverArt, 1000)) : null]);
        if (card && img) card.pal = paletteFromImage(img);
        if (openId !== id) return;
        fillDetail(card || { pal: null }, data, x.coverArt ? api.coverUrl(x.coverArt, 1000) : null, img);
        updateUI();
      } catch { /* the page keeps showing what it had; the change itself is already saved in Plex */ }
    },
  });
});

async function playFromCard(id) {
  if (queueAlbum && String(queueAlbum.id) === String(id)) return togglePlay();
  try {
    const data = await api.album(id);
    const songs = sortSongs(data.song);
    if (songs.length) startQueue(data, songs, 0);
  } catch (err) {
    libraryFailed(err);
  }
}

/* ---------- playback ---------- */
const audio = new Output(el.audio);
// 'browser', 'exclusive' (mpv, takes over the device) or 'shared' (mpv through the Windows mixer)
let engineMode = 'browser';
try { engineMode = localStorage.getItem('player.engine') || 'browser'; } catch { /* private window */ }
if (!['browser', 'exclusive', 'shared'].includes(engineMode)) engineMode = 'browser';
let engineOk = false; // true once the engine is actually running

// A queue made from the Tracks page: each track can belong to a different album, so the album shown by the player
// follows the track that is playing.
let queueMixed = false;
function albumOfTrack(t) {
  const card = cards.get(String(t.albumId));
  return card ? card.album : { id: t.albumId, name: t.album, artist: t.artist, coverArt: t.coverArt };
}
function syncQueueAlbum() {
  if (!queueMixed || cur < 0 || !queue[cur]) return;
  const t = queue[cur];
  const album = albumOfTrack(t);
  const changed = !queueAlbum || String(queueAlbum.id) !== String(album.id);
  queueAlbum = album;
  if (!changed) return;
  const card = cards.get(String(album.id));
  applyPalette(el.player, (card && card.pal) || null);
  el.player.style.setProperty('--cover', album.coverArt ? `url("${api.coverUrl(album.coverArt, 150)}")` : 'none');
}
function playMixed(list, index) {
  queueMixed = true;
  queue = list;
  queueAlbum = null;
  cur = index;
  syncQueueAlbum();
  playAt(index);
}
function startQueue(album, tracks, index) {
  const card = cards.get(String(album.id));
  queueMixed = false;
  queueAlbum = album;
  queue = tracks;
  applyPalette(el.player, (card && card.pal) || null);
  el.player.style.setProperty('--cover', album.coverArt ? `url("${api.coverUrl(album.coverArt, 150)}")` : 'none');
  playAt(index);
}

let converted = false; // true once this track has fallen back to a converted copy
let playError = '';    // shown under the title when a track can't be played
function playAt(i) {
  cur = i;
  syncQueueAlbum();
  converted = false;
  playError = '';
  const t = queue[i];
  audio.trackRate = t.samplingRate || 0;
  audio.trackDur = t.duration || 0;
  audio.trackMeta = { id: t.id, title: t.title || '', artist: t.artist || '', album: t.album || '' };
  audio._tid = String(t.id);
  audio.src = api.streamUrl(t.id);
  audio.play().catch(() => {});
  armNext();
  showPlayer();
  updateUI();
  setMediaSession(t);
}

// With the engine, tell it which track comes next so the hand-over is gapless.
function armNext() {
  if (audio.cast && cur >= 0) {
    // Repeat: a speaker's queue is the same track again (repeat this track), or runs on round to the start (repeat all).
    const upNext = repeatMode === 'one' ? [queue[cur]] : repeatMode === 'all' ? queue.slice(cur + 1).concat(queue.slice(0, cur + 1)).slice(0, 200) : queue.slice(cur + 1, cur + 201);
    audio.setCastQueue(upNext.map((n) => ({ id: n.id, url: api.streamUrl(n.id), duration: n.duration || 0, title: n.title || '', artist: n.artist || '', album: n.album || '' })));
    return;
  }
  if (!audio.engine || cur < 0) return;
  if (audio.rateCap) { audio.preloadNext(null); return; } // each track starts fresh so its rate can be set
  const n = repeatMode === 'one' ? null : queue[cur + 1];   // repeating one track: let it finish, then it is started again
  audio.preloadNext(n ? api.streamUrl(n.id) : null);
}
// the helper can move on (or be found already moved on) while this page was asleep; follow it by track id
audio.addEventListener('castsync', (e) => {
  const i = queue.findIndex((t) => String(t.id) === String(e.id));
  if (i < 0 || i === cur) return;
  cur = i; syncQueueAlbum(); converted = false; playError = ''; audio.trackRate = (queue[cur] && queue[cur].samplingRate) || 0;
  armNext(); updateUI(); setMediaSession(queue[cur]);
});
audio.addEventListener('advanced', (e) => {
  if (cur < 0) return;
  let at = -1;
  if (audio.cast && e && e.id != null) at = queue.findIndex((t) => String(t.id) === String(e.id));
  if (at >= 0) cur = at; else if (cur < queue.length - 1) cur += 1; else return;
  syncQueueAlbum(); converted = false; playError = ''; audio.trackRate = (queue[cur] && queue[cur].samplingRate) || 0;
  armNext();
  updateUI();
  setMediaSession(queue[cur]);
});

function togglePlay() {
  if (cur < 0) return;
  if (audio.paused || audio.ended) {
    if (audio.ended) audio.currentTime = 0;
    audio.play().catch(() => {});
  } else {
    audio.pause();
  }
}
function prev() {
  if (cur < 0) return;
  if ((audio.currentTime || 0) > 3 || cur === 0) audio.currentTime = 0;
  else playAt(cur - 1);
}
function next() {
  if (cur < 0) return;
  if (cur < queue.length - 1) playAt(cur + 1);
  else if (repeatMode === 'all' && queue.length) playAt(0);
}

/* ---------- repeat: off, the whole queue, or just this track ---------- */
const REPEAT_LABEL = { off: 'Repeat is off', all: 'Repeating everything', one: 'Repeating this track' };
const REPEAT_ICON = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>';
function paintRepeat() {
  for (const b of document.querySelectorAll('.rpt')) {
    b.innerHTML = REPEAT_ICON + (repeatMode === 'one' ? '<i>1</i>' : '');
    b.dataset.mode = repeatMode;
    b.setAttribute('aria-label', `${REPEAT_LABEL[repeatMode]}. Click to change.`);
    b.title = `${REPEAT_LABEL[repeatMode]} (click to change)`;
  }
}
function cycleRepeat() {
  repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
  try { localStorage.setItem('player.repeat', repeatMode); } catch { /* fine */ }
  paintRepeat();
  armNext();
}
for (const b of document.querySelectorAll('.rpt')) b.addEventListener('click', cycleRepeat);
paintRepeat();

audio.addEventListener('play', () => { playing = true; updateUI(); });
audio.addEventListener('pause', () => { if (audio.ended) return; playing = false; updateUI(); });
audio.addEventListener('ended', () => {
  if (repeatMode === 'one' && cur >= 0) playAt(cur);
  else if (cur < queue.length - 1) playAt(cur + 1);
  else if (repeatMode === 'all' && queue.length) playAt(0);
  else { playing = false; updateUI(); }
});
audio.addEventListener('timeupdate', paint);
audio.addEventListener('durationchange', paint);
audio.addEventListener('error', (e) => {
  if (audio.cast && cur >= 0) {
    // a speaker on the network said no: try a converted copy once, then say what it told us
    const t = queue[cur];
    if (!converted && t) { converted = true; updateUI(); audio.src = api.streamUrl(t.id, true); audio.play().catch(() => {}); return; }
    playing = false;
    playError = `Couldn't play this track on ${castTarget ? castTarget.name : 'that player'}${e && e.message ? ' · ' + e.message : ''}`;
    updateUI();
    return;
  }
  if (cur < 0 || !audio.getAttribute('src')) return;
  const t = queue[cur];
  if (!converted && t) {
    // The browser couldn't play the original (some formats aren't supported). Try a converted copy from Plex.
    converted = true;
    updateUI();
    audio.src = api.streamUrl(t.id, true);
    audio.play().catch(() => {});
    return;
  }
  playing = false;
  const label = `Couldn't play this track${t && t.suffix ? ` (${String(t.suffix).toUpperCase()})` : ''}`;
  playError = label;
  updateUI();
  // Ask the server what it sent, so the message can say whether the file or the browser is the problem.
  const failing = audio.getAttribute('src'), idx = cur;
  diagnose(failing).then((why) => {
    if (cur !== idx || audio.getAttribute('src') !== failing) return;
    playError = `${label} · ${why}`;
    updateUI();
  });
});

async function diagnose(url) {
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-1' } });
    const type = r.headers.get('content-type') || '';
    if (r.ok && type.includes('json')) {
      const body = await r.json().catch(() => null);
      const msg = body && body['subsonic-response'] && body['subsonic-response'].error && body['subsonic-response'].error.message;
      return `Plex said: ${msg || 'an error'}`;
    }
    if (r.body) r.body.cancel().catch(() => {});
    if (!r.ok) return `the server answered ${r.status}`;
    return `the browser can't decode it (${type.replace('audio/', '') || 'unknown type'})`;
  } catch {
    return "the server couldn't be reached";
  }
}

function trackLength() {
  const t = queue[cur];
  return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (t && t.duration) || 0;
}
function paint() {
  if (cur < 0) return;
  const dur = trackLength();
  const pos = audio.currentTime || 0;
  const f = dur ? Math.min(1, pos / dur) : 0;
  el.fill.style.width = (f * 100) + '%';
  el.fill.style.setProperty('--p', Math.max(f, 0.001).toFixed(4)); // lets the colour gradient span the whole bar, not just the part played
  el.tNow.textContent = fmt(pos);
  el.tLeft.textContent = '-' + fmt(dur - pos);
  el.bar.setAttribute('aria-valuenow', Math.round(f * 100));
  if (fsOpen) fsPaintTime();
}

function updateRows() {
  const playingId = cur >= 0 && queue[cur] ? String(queue[cur].id) : null;
  el.discs.querySelectorAll('.row').forEach((r) => {
    const t = detailTracks[+r.dataset.i];
    const on = playingId !== null && !!t && String(t.id) === playingId && openId != null && String(queueAlbum && queueAlbum.id) === String(openId);
    r.classList.toggle('is-current', on);
    r.classList.toggle('is-playing', on && playing);
  });
}


/* what is actually playing: format, bit depth / sample rate or bitrate */
const LOSSLESS = new Set(['flac', 'alac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'dsf', 'dff', 'tta']);
function trackQual(t, isConverted) {
  if (!t) return null;
  const sfx = String(t.suffix || '').toUpperCase();
  const depth = t.bitDepth, rate = t.samplingRate, br = t.bitRate;
  const khz = rate ? +(rate / 1000).toFixed(1) : 0;
  const lossless = !!depth || LOSSLESS.has(String(t.suffix || '').toLowerCase());
  const hires = !!depth && (depth > 16 || rate > 48000);
  let short = sfx || '—', long = sfx || 'Unknown format';
  if (depth && rate) { short = `${sfx} ${depth}/${khz}`; long = `${sfx} · ${depth}-bit / ${khz} kHz${br ? ` · ${br.toLocaleString('en-AU')} kbps` : ''}`; }
  else if (br) { short = `${sfx} ${br}`; long = `${sfx} · ${br} kbps`; }
  if (isConverted) return { short: 'MP3 320 ↓', long: `Converted to MP3 · 320 kbps (original ${short})`, cls: 'cv', tip: `This file can't play directly in the browser, so Plex is sending a lossy MP3 copy. Original: ${short}.` };
  return { short, long, cls: hires ? 'hi' : lossless ? 'lossless' : 'lossy', tip: long };
}

function updateUI() {
  if (cur >= 0) {
    const t = queue[cur];
    el.pTitle.textContent = t.title;
    el.pSub.textContent = playError || `${t.artist || queueAlbum.artist || ''} · ${queueAlbum.name}`;
  }
  const q = cur >= 0 ? trackQual(queue[cur], converted) : null;
  const pq = $('#pQual');
  pq.hidden = !q;
  if (q) { pq.textContent = q.short; pq.className = 'qual ' + q.cls; pq.title = q.tip; }
  const eb = cur >= 0 ? engBadge() : null;
  const pe = $('#pEng');
  pe.hidden = !eb;
  if (eb) { pe.textContent = eb.short; pe.className = 'qual ' + eb.cls; pe.title = eb.long; }
  fsQualSet(q, eb);
  el.player.classList.toggle('is-playing', playing);
  el.toggle.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  el.toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  updateRows();
  tracks.refresh();
  paint();
  fsSync();
}

function showPlayer() {
  layoutPlayer();
  if (!el.player.hidden) { el.player.classList.add('show'); document.body.classList.add('has-player'); return; }
  el.player.hidden = false;
  document.body.classList.add('has-player');
  if (view === 'tracks') tracks.relayout(); // the player bar takes some of the room
  requestAnimationFrame(() => requestAnimationFrame(() => el.player.classList.add('show')));
}

function stopPlayback() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  closeFull();
  cur = -1; queue = []; queueAlbum = null; queueMixed = false; playing = false;
  el.player.classList.remove('show', 'is-playing');
  document.body.classList.remove('has-player');
  if (view === 'tracks') tracks.relayout();
  updateRows();
  setTimeout(() => { if (!el.player.classList.contains('show')) el.player.hidden = true; }, 800);
}
// Closing is only offered once nothing is playing.
$('#pClose').addEventListener('click', () => { if (!playing && cur >= 0) stopPlayback(); });

el.toggle.addEventListener('click', togglePlay);
$('#prev').addEventListener('click', prev);
$('#next').addEventListener('click', next);

let dragging = false;
const barFrac = (e) => { const r = el.bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
function seekTo(f) { if (cur >= 0) { audio.currentTime = f * trackLength(); paint(); } }
el.bar.addEventListener('pointerdown', (e) => { dragging = true; el.bar.setPointerCapture(e.pointerId); seekTo(barFrac(e)); });
el.bar.addEventListener('pointermove', (e) => { if (dragging) seekTo(barFrac(e)); });
el.bar.addEventListener('pointerup', () => { dragging = false; });
// hovering the seek line: a little bubble shows the time under the cursor
const seekTip = document.createElement('span'); seekTip.className = 'seek-tip'; seekTip.setAttribute('aria-hidden', 'true'); el.bar.appendChild(seekTip);
el.bar.addEventListener('pointermove', (e) => {
  const f = barFrac(e), dur = trackLength();
  seekTip.style.left = (f * 100).toFixed(2) + '%';
  seekTip.textContent = dur ? fmt(f * dur) : '';
});
el.bar.addEventListener('keydown', (e) => {
  if (cur < 0) return;
  if (e.key === 'ArrowRight') { audio.currentTime = Math.min(trackLength() - 1, audio.currentTime + 5); e.preventDefault(); }
  if (e.key === 'ArrowLeft') { audio.currentTime = Math.max(0, audio.currentTime - 5); e.preventDefault(); }
});

/* ---------- volume and output device ---------- */
const prefs = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};
const volKey = () => (audio.engine ? 'player.volumeX' : 'player.volume');
let vol = Number(prefs.get(engineMode === 'browser' ? 'player.volume' : 'player.volumeX', engineMode === 'browser' ? '0.8' : '1'));
if (!Number.isFinite(vol)) vol = 0.8;
vol = Math.min(1, Math.max(0, vol));
let muted = prefs.get('player.muted', '0') === '1';
let sinkId = prefs.get('player.sink', '');
let sinkLabel = prefs.get('player.sinkLabel', '');
const canSink = 'setSinkId' in HTMLMediaElement.prototype;
const canPick = !!(navigator.mediaDevices && navigator.mediaDevices.selectAudioOutput);

const speaker = (level) => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor" stroke="none"/>' +
  (level === 0 ? '<path d="M16 9.5l5 5M21 9.5l-5 5"/>' : level === 1 ? '<path d="M15.5 9.5a3.6 3.6 0 0 1 0 5"/>' : '<path d="M15.5 9.5a3.6 3.6 0 0 1 0 5M18.3 6.8a7.4 7.4 0 0 1 0 10.4"/>') + '</svg>';

// The slider is the position of your hand; the sound level follows a curve so the quiet end has fine control.
function applyVolume(quiet = false) {
  if (quiet) audio.quietVolume(vol * vol); else audio.volume = vol * vol;
  audio.muted = muted;
  const shown = muted ? 0 : vol;
  const level = shown === 0 ? 0 : shown < 0.5 ? 1 : 2;
  el.volFill.style.width = (shown * 100) + '%';
  el.volFill.style.setProperty('--p', Math.max(shown, 0.001).toFixed(3));
  el.volVal.textContent = Math.round(shown * 100);
  el.volBar.setAttribute('aria-valuenow', Math.round(shown * 100));
  el.volBtn.innerHTML = speaker(level);
  el.volMute.innerHTML = speaker(level);
  el.volMute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
  fsRefs.volFill.style.width = (shown * 100) + '%';
  fsRefs.volFill.style.setProperty('--p', Math.max(shown, 0.001).toFixed(3));
  fsRefs.vol.setAttribute('aria-valuenow', Math.round(shown * 100));
  fsRefs.mute.innerHTML = speaker(level);
  fsRefs.mute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
}
function setVolume(v, save = true) {
  vol = engineMode === 'exclusive' && !castTarget ? 1 : Math.min(1, Math.max(0, v));
  if (vol > 0) muted = false;
  applyVolume();
  if (save && !castTarget) { prefs.set(volKey(), vol.toFixed(3)); prefs.set('player.muted', muted ? '1' : '0'); }
}
function toggleMute() { muted = !muted; if (!muted && vol === 0) vol = 0.3; applyVolume(); if (castTarget) return; prefs.set('player.muted', muted ? '1' : '0'); prefs.set(volKey(), vol.toFixed(3)); }

let volDrag = false;
const snapVol = (f) => (f > 0.97 ? 1 : f < 0.03 ? 0 : f); // the ends are easy to hit exactly: full volume matters for bit-perfect
const volFrac = (e) => { const r = el.volBar.getBoundingClientRect(); return snapVol((e.clientX - r.left) / r.width); };
el.volBar.addEventListener('pointerdown', (e) => { volDrag = true; el.volBar.setPointerCapture(e.pointerId); setVolume(volFrac(e)); });
el.volBar.addEventListener('pointermove', (e) => { if (volDrag) setVolume(volFrac(e)); });
el.volBar.addEventListener('pointerup', () => { volDrag = false; });
el.volBar.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05, PageUp: 0.1, PageDown: -0.1 }[e.key];
  if (step) { e.preventDefault(); setVolume((muted ? 0 : vol) + step); }
  else if (e.key === 'Home') { e.preventDefault(); setVolume(0); }
  else if (e.key === 'End') { e.preventDefault(); setVolume(1); }
});
el.volMute.addEventListener('click', toggleMute);
const wheelVolume = (e) => { e.preventDefault(); setVolume((muted ? 0 : vol) + (e.deltaY < 0 ? 0.05 : -0.05)); };
el.volBtn.addEventListener('wheel', wheelVolume, { passive: false });
el.volPop.addEventListener('wheel', wheelVolume, { passive: false });


/* ---------- full screen player ---------- */
const fsEl = $('#fs');
let fsOpen = false, fsAlbumId = null, fsIdle = 0;
const fsRefs = { title: $('#fsTitle'), sub: $('#fsSub'), now: $('#fsNow'), left: $('#fsLeft'), fill: $('#fsFill'), bar: $('#fsBar'), toggle: $('#fsToggle'), art: $('#fsArt'), text: fsEl.querySelector('.fs-text'), vol: $('#fsVolBar'), volFill: $('#fsVolFill'), mute: $('#fsMute') };

function fsPaintTime() {
  const dur = trackLength(), pos = audio.currentTime || 0, f = dur ? Math.min(1, pos / dur) : 0;
  fsRefs.fill.style.width = (f * 100) + '%';
  fsRefs.fill.style.setProperty('--p', Math.max(f, 0.001).toFixed(4));
  fsRefs.now.textContent = fmt(pos);
  fsRefs.left.textContent = '-' + fmt(dur - pos);
  fsRefs.bar.setAttribute('aria-valuenow', Math.round(f * 100));
}
let fsShown = '';
function fsQualSet(q, eb) {
  const e = $('#fsQual');
  if (!e) return;
  e.textContent = q ? q.long + (eb ? '  →  ' + eb.long : '') : '';
  e.className = 'fs-qual ' + (eb && eb.cls === 'hi' ? 'hi' : q ? q.cls : '');
  e.title = q ? q.tip : '';
}
function fsSync() {
  if (!fsOpen || cur < 0 || !queueAlbum) return;
  const t = queue[cur];
  const sub = playError || `${t.artist || queueAlbum.artist || ''} · ${queueAlbum.name}`;
  if (fsShown !== t.title + '|' + sub) {
    const first = !fsShown; fsShown = t.title + '|' + sub;
    const set = () => { fsRefs.title.textContent = t.title; fsRefs.sub.textContent = sub; fsRefs.text.classList.remove('swap'); };
    if (first) set(); else { fsRefs.text.classList.add('swap'); setTimeout(set, 260); }
  }
  if (fsAlbumId !== String(queueAlbum.id)) {
    fsAlbumId = String(queueAlbum.id);
    const card = cards.get(fsAlbumId);
    applyPalette(fsEl, (card && card.pal) || null);
    const big = queueAlbum.coverArt ? api.coverUrl(queueAlbum.coverArt, 1000) : null;
    fsEl.style.setProperty('--fscover', big ? `url("${big}")` : 'none');
  }
  fsRefs.toggle.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  fsRefs.toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  fsPaintTime();
}
function fsWake() {
  fsEl.classList.remove('idle');
  clearTimeout(fsIdle);
  fsIdle = setTimeout(() => fsEl.classList.add('idle'), 4000);
}
function openFull() {
  if (cur < 0 || fsOpen) return;
  fsOpen = true; fsShown = ''; fsAlbumId = null;
  closeVol();
  fsEl.setAttribute('aria-hidden', 'false');
  $('#fsVol').appendChild(el.volPop); // the output panel travels with us
  fsSync();
  fsEl.classList.add('open');
  fsWake();
  /* the cover grows out of the mini player's thumbnail */
  const th = el.player.querySelector('.thumb'), art = fsRefs.art;
  if (th && art.animate && !reduce) {
    const a = th.getBoundingClientRect(), b = art.getBoundingClientRect();
    if (b.width) {
      const s = a.width / b.width, dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2);
      art.animate([{ transform: `translate(${dx}px,${dy}px) scale(${s})`, borderRadius: `${16 / s * 0.6}px` }, { transform: 'none', borderRadius: '16px' }], { duration: 850, easing: 'cubic-bezier(.2,.9,.2,1)' });
    }
  }
  fsEl.querySelector('#fsToggle').focus({ preventScroll: true });
}
function closeFull() {
  if (!fsOpen) return;
  fsOpen = false;
  closeVol();
  el.player.appendChild(el.volPop);
  clearTimeout(fsIdle);
  fsEl.classList.remove('open', 'idle');
  fsEl.setAttribute('aria-hidden', 'true');
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  $('#pFull').focus({ preventScroll: true });
}
$('#pFull').addEventListener('click', openFull);
el.player.querySelector('.thumb').addEventListener('click', openFull);
$('#fsClose').addEventListener('click', closeFull);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && fsOpen) closeFull(); });
fsEl.addEventListener('pointermove', fsWake);
fsEl.addEventListener('pointerdown', fsWake);
fsRefs.toggle.addEventListener('click', togglePlay);
$('#fsPrev').addEventListener('click', prev);
$('#fsNext').addEventListener('click', next);
let fsDrag = false;
const fsFrac = (e) => { const r = fsRefs.bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
fsRefs.bar.addEventListener('pointerdown', (e) => { fsDrag = true; fsRefs.bar.setPointerCapture(e.pointerId); seekTo(fsFrac(e)); });
fsRefs.bar.addEventListener('pointermove', (e) => { if (fsDrag) seekTo(fsFrac(e)); });
fsRefs.bar.addEventListener('pointerup', () => { fsDrag = false; });
fsRefs.bar.addEventListener('keydown', (e) => {
  if (cur < 0) return;
  if (e.key === 'ArrowRight') { audio.currentTime = Math.min(trackLength() - 1, audio.currentTime + 5); e.preventDefault(); }
  if (e.key === 'ArrowLeft') { audio.currentTime = Math.max(0, audio.currentTime - 5); e.preventDefault(); }
});
let fsVolDrag = false;
const fsVolFrac = (e) => { const r = fsRefs.vol.getBoundingClientRect(); return snapVol(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))); };
fsRefs.vol.addEventListener('pointerdown', (e) => { fsVolDrag = true; fsRefs.vol.setPointerCapture(e.pointerId); setVolume(fsVolFrac(e)); });
fsRefs.vol.addEventListener('pointermove', (e) => { if (fsVolDrag) setVolume(fsVolFrac(e)); });
fsRefs.vol.addEventListener('pointerup', () => { fsVolDrag = false; });
fsRefs.vol.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05 }[e.key];
  if (step) { e.preventDefault(); setVolume((muted ? 0 : vol) + step); }
});
fsRefs.vol.addEventListener('wheel', wheelVolume, { passive: false });
fsRefs.mute.addEventListener('click', toggleMute);

/* output device (Chrome and Edge can switch; other browsers play through the system default) */
function setNote(text) { el.devNote.textContent = text || ''; }

let known = {};
try { known = JSON.parse(prefs.get('player.knownSinks', '{}')) || {}; } catch { known = {}; }

const engNote = (t) => { $('#engNote').textContent = t || ''; };
audio.rateCap = prefs.get('player.cap48', '0') === '1';
function paintCap() {
  const b = $('#capBtn'); b.classList.toggle('on', engineMode === 'exclusive' && audio.engine && !castTarget);
  b.setAttribute('aria-checked', String(audio.rateCap));
}
$('#capBtn').addEventListener('click', () => {
  audio.rateCap = !audio.rateCap; prefs.set('player.cap48', audio.rateCap ? '1' : '0'); paintCap();
  if (cur >= 0 && queue[cur]) { const t = audio.currentTime, was = !audio.paused; audio.trackRate = queue[cur].samplingRate || 0; audio.startAt(audio.src, t); if (!was) audio.pause(); armNext(); }
  setTimeout(updateUI, 600);
});
function paintEngine() {
  paintCap();
  document.querySelectorAll('#engSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.eng === engineMode)));
  if (engineMode === 'exclusive' && audio.engine) engNote('Volume is locked at 100 for bit-perfect sound. Use your speakers\' own volume.');
  else if (engineMode === 'shared' && audio.engine) engNote('Plays through mpv and the Windows mixer.');
  else if (engineMode === 'browser') engNote('');
}

// What the engine is really doing with the sound, taken from mpv's own report.
function engBadge() {
  if (castTarget && audio.cast) return { short: castTarget.kind === 'airplay' ? 'AIRPLAY' : 'BLUOS', cls: 'ex', long: `Playing on ${castTarget.name}` };
  if (!audio.engine || !audio.state) return null;
  const s = audio.state, ex = engineMode === 'exclusive', a = s.audio, o = s.out;
  const isInt = (f) => /^[su]\d+p?$/.test(f || '');
  const bits = (f) => { const m = /^[su](\d+)/.exec(f || ''); return m ? +m[1] : 0; };
  if (!a || !o) return { short: ex ? 'EXCLUSIVE' : 'SHARED', cls: 'ex', long: ex ? 'Exclusive mode' : 'Shared mode' };
  const q = cur >= 0 ? trackQual(queue[cur], converted) : null;
  const lossless = q && q.cls !== 'lossy';
  const why = [];
  if (converted) why.push('playing a converted MP3 copy');
  if (s.mute || Math.abs((s.volume == null ? 100 : s.volume) - 100) > 0.05) why.push(s.mute ? 'muted' : `volume ${Math.round(s.volume)}%`);
  if (o.samplerate !== a.samplerate) why.push(`resampled from ${+(a.samplerate / 1000).toFixed(1)} kHz`);
  if (!isInt(o.format) && isInt(a.format)) why.push('converted to float');
  if ((a['channel-count'] || 0) !== (o['channel-count'] || 0)) why.push('channels changed');
  const exact = ex && lossless && !converted && !why.length;
  const khz = +(o.samplerate / 1000).toFixed(1);
  const out = `${khz} kHz${bits(o.format) ? ` / ${bits(o.format)}-bit` : ''}`;
  const mode = ex ? 'Exclusive' : 'Shared';
  return {
    short: exact ? 'BIT-PERFECT' : ex ? 'EXCLUSIVE' : 'SHARED',
    cls: exact ? 'hi' : 'ex',
    long: `${mode} · ${out} out${exact ? ' · bit-perfect' : why.length ? ' · ' + why.join(', ') : ''}${s.log && s.log.length && (s.errored || (ex && !exact)) ? ' · device said: ' + s.log[s.log.length - 1] : ''}`,
  };
}

async function applyEngine(mode) {
  if (mode === engineMode && (mode === 'browser' || audio.engine)) return;
  engNote('');
  const key = mode === 'browser' ? 'player.volume' : 'player.volumeX';
  let target = Math.min(1, Math.max(0, Number(prefs.get(key, mode === 'browser' ? '0.8' : '1')) || 0));
  if (mode === 'exclusive') { target = 1; muted = false; prefs.set('player.volumeX', '1'); prefs.set('player.muted', '0'); }
  if (mode !== 'browser' && converted && cur >= 0 && queue[cur]) { // the engine can play the original file itself
    converted = false; audio.retarget(api.streamUrl(queue[cur].id));
  }
  audio.presetVolume(target * target); // so the new engine starts at its own level, not the old one's
  const res = await audio.setMode(mode === 'browser' ? 'browser' : 'engine', { exclusive: mode === 'exclusive' });
  if (!res.ok) { audio.presetVolume(vol * vol); engNote(res.error); return; }
  engineMode = mode; prefs.set('player.engine', mode);
  vol = target;
  engineDevRestored = false;
  applyVolume();
  paintEngine(); renderDevices(); updateUI();
}
let engineDevRestored = false;
audio.onState = (ev) => {
  if (ev.type !== 'state') return;
  if (audio.engine && audio.state && !engineDevRestored && (audio.state.devices || []).length) {
    engineDevRestored = true;
    const saved = prefs.get('player.engineDevice', 'auto');
    if (saved !== 'auto' && saved !== audio.state.device && audio.state.devices.some((d) => d.name === saved)) audio.setDevice(saved);
  }
  updateUI();
  if (volOpen) renderDevices();
};
document.querySelectorAll('#engSeg button').forEach((b) => b.addEventListener('click', () => applyEngine(b.dataset.eng)));

async function renderDevices() {
  if (castTarget) return;
  if (audio.engine) {
    el.volOut.classList.remove('none');
    const s = audio.state || {};
    const rows = [{ id: 'auto', label: 'System default' }].concat((s.devices || []).map((d) => ({ id: d.name, label: d.description || d.name })));
    el.devList.replaceChildren(...rows.map((r) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'dev'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(r.id === (s.device || 'auto')));
      b.dataset.id = r.id; b.dataset.label = r.label;
      b.innerHTML = `<i></i><span>${esc(r.label)}</span>`;
      return b;
    }));
    el.devPick.hidden = true;
    setNote('');
    return;
  }
  el.volOut.classList.toggle('none', !canSink);
  if (!canSink) { setNote("This browser can't switch the output device, so it plays through the Windows default. Chrome and Edge can."); return; }
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput'); } catch { /* none */ }
  const rows = [{ id: '', label: 'System default' }];
  let n = 0;
  for (const d of devs) {
    if (d.deviceId === 'default' || d.deviceId === 'communications' || d.deviceId === '') continue;
    n++;
    rows.push({ id: d.deviceId, label: d.label || `Output device ${n}` });
  }
  /* Chrome only names a device once you've allowed it, so remember every device you pick */
  for (const [kid, klabel] of Object.entries(known)) if (!rows.some((r) => r.id === kid)) rows.push({ id: kid, label: klabel });
  if (sinkId && !rows.some((r) => r.id === sinkId)) rows.push({ id: sinkId, label: sinkLabel || 'Selected device' });
  el.devList.replaceChildren(...rows.map((r) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dev'; b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(r.id === sinkId));
    b.dataset.id = r.id;
    b.innerHTML = `<i></i><span>${esc(r.label)}${r.gone ? ' (not found)' : ''}</span>`;
    b.dataset.label = r.label;
    return b;
  }));
  el.devPick.hidden = false;
  const unnamed = devs.some((d) => d.deviceId && d.deviceId !== 'default' && !d.label);
  el.devPick.textContent = canPick ? (rows.length < 2 ? 'Add a device…' : 'Add another device…') : 'Show all my devices';
  if (rows.length < 2 && !el.devNote.textContent) setNote(canPick ? 'Chrome hides your other outputs until you allow them. Use "Add a device…" to pick each one once.' : 'Chrome hides your other outputs until you allow it. Click "Show all my devices" and allow when asked.');
  else if (unnamed && !canPick && !el.devNote.textContent) setNote('Click "Show all my devices" to see their names.');
}

async function chooseDevice(id, label) {
  if (audio.engine) { prefs.set('player.engineDevice', id || 'auto'); await audio.setDevice(id || 'auto'); return; }
  if (!canSink) return;
  try {
    await audio.setSinkId(id);
    sinkId = id; sinkLabel = id ? label : '';
    if (id && label) { known[id] = label; prefs.set('player.knownSinks', JSON.stringify(known)); }
    prefs.set('player.sink', sinkId); prefs.set('player.sinkLabel', sinkLabel);
    setNote('');
  } catch {
    setNote("Couldn't switch to that device. It may be in use or unplugged.");
  }
  renderDevices();
}
el.devList.addEventListener('click', (e) => {
  const b = e.target.closest('.dev');
  if (b) chooseDevice(b.dataset.id, b.dataset.label);
});
el.devPick.addEventListener('click', async () => {
  try {
    if (canPick) {
      const d = await navigator.mediaDevices.selectAudioOutput();
      if (d) chooseDevice(d.deviceId, d.label);
    } else {
      /* no picker in this browser: a one-off permission lets it name every output */
      const st = await navigator.mediaDevices.getUserMedia({ audio: true });
      st.getTracks().forEach((t) => t.stop());
      setNote('');
      renderDevices();
    }
  } catch { setNote('Permission was declined, so Chrome still can\'t name your outputs.'); }
});
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => { if (volOpen) renderDevices(); });
}


/* ---------- casting to BluOS players ---------- */
let castTarget = null;   // the player the sound is going to, or null for this computer
let castDevices = [];
let castBusy = false;
let castLoading = false;
let castAir = { ok: true };
const airHint = () => (castAir.ok ? '' : castAir.code === 'NO_PYATV' ? 'To use AirPlay speakers, run setup-airplay.bat once, then restart start.bat.' : castAir.code === 'NO_PYTHON' ? 'To use AirPlay speakers, install Python (python.org), then run setup-airplay.bat.' : 'AirPlay speakers are not available right now.');
let noteIsHint = false;
const castNote = (t, hint) => { noteIsHint = !!hint; $('#castNote').textContent = t || ''; };
const castPost = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify(body || {}) }).then((r) => r.json());

async function loadCast(rescan) {
  if (castLoading) return;
  castLoading = true;
  renderCast();
  try {
    const r = await (await fetch('/cast/devices' + (rescan ? '?rescan=1' : ''))).json();
    castDevices = r.devices || [];
    castAir = r.airplay || { ok: true };
    if (r.scanning && (volOpen || !ptMenu.hidden)) setTimeout(() => { if ((volOpen || !ptMenu.hidden) && !castLoading) loadCast(false); }, 4500);
    if (!castDevices.length && rescan) castNote("No players answered. If you know a player's address, add it below.");
    else if (!castBusy && (noteIsHint || !$('#castNote').textContent)) castNote(airHint(), true);
  } catch { castNote("Couldn't look for players."); }
  castLoading = false;
  renderCast();
  if (!ptMenu.hidden) renderPlayTo();   // the Play to… menu shows the new list (and stops saying it is still looking)
}
function renderCast() {
  el.volOut.hidden = !!castTarget;
  const rows = [{ id: '', label: 'This computer', sub: '', on: !castTarget }].concat(castDevices.filter((d) => !d.secondary).map((d) => ({
    id: d.id, label: d.name, sub: d.offline ? 'not answering' : d.kind === 'airplay' ? (d.pairing === 'Mandatory' && !d.paired ? 'needs pairing' : 'AirPlay') : d.model, on: !!castTarget && castTarget.id === d.id, dev: d, off: d.offline,
  })));
  $('#castList').replaceChildren(...rows.map((r) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dev' + (r.off ? ' off' : ''); b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(r.on));
    b.dataset.id = r.id;
    b.innerHTML = `<i></i><span>${esc(r.label)}${r.sub ? ` <em>${esc(r.sub)}</em>` : ''}</span>`;
    return b;
  }));
  $('#castFind').textContent = castLoading ? 'Looking…' : 'Look for players again';
}
async function chooseCast(id) {
  if (castBusy) return;
  const dev = id ? castDevices.find((d) => d.id === id) : null;
  if (id && !dev) return;
  if (!id && !castTarget) return;
  if (dev && castTarget && castTarget.id === dev.id) return;
  castBusy = true;
  castNote(dev ? `Connecting to ${dev.name}…` : '');
  try {
    if (!dev) { // back to this computer
      const key = engineMode === 'browser' ? 'player.volume' : 'player.volumeX';
      const back = engineMode === 'exclusive' ? 1 : Math.min(1, Math.max(0, Number(prefs.get(key, engineMode === 'browser' ? '0.8' : '1')) || 0.8));
      audio.presetVolume(back * back);
      castTarget = null;
      await audio.leaveCast();
      muted = prefs.get('player.muted', '0') === '1';
      vol = back;
      if (engineMode !== 'browser') {
        const want = engineMode;
        const res = await audio.setMode('engine', { exclusive: want === 'exclusive' });
        if (!res.ok) { engineMode = 'browser'; prefs.set('player.engine', 'browser'); vol = Number(prefs.get('player.volume', '0.8')) || 0.8; audio.presetVolume(vol * vol); engNote(res.error); }
      }
      applyVolume();
    } else {
      const orig = cur >= 0 && queue[cur] ? api.streamUrl(queue[cur].id) : '';
      if (orig) converted = false;
      const res = await audio.toCast(dev, orig || undefined);
      if (!res.ok) { if (res.code === 'needs_pairing') startPairing(dev); else castNote(res.error); return; }
      castTarget = { name: res.name, id: dev.id, kind: dev.kind, host: dev.host, port: dev.port };
      muted = false;
      if (res.volume >= 0) { vol = Math.min(1, Math.max(0, res.volume / 100)); applyVolume(true); castNote(''); }
      else castNote("This player's volume is fixed. Use its own volume control.");
      if (dev.kind === 'airplay') castNote('AirPlay plays at CD quality (16-bit, 44.1 kHz).' + (res.volume < 0 ? " This speaker's volume is fixed. Use its own volume control." : ''));
    }
  } finally { castBusy = false; }
  paintEngine(); renderCast(); renderDevices(); updateUI();
}
/* pairing: Apple TVs and Macs show a 4-digit code on their screen the first time */
let pairDev = null;
async function startPairing(dev) {
  pairDev = dev;
  castNote(`Pairing with ${dev.name}…`);
  const r = await castPost('/cast/pair', { id: dev.id, step: 'begin' }).catch(() => ({ ok: false, error: "Couldn't start pairing." }));
  if (!r.ok) { castNote(r.error); pairDev = null; return; }
  if (r.device_provides_pin) {
    $('#castPairForm').hidden = false; $('#castPairPin').value = ''; $('#castPairPin').focus();
    castNote(`Type the code shown on ${dev.name}'s screen.`);
  } else await finishPairing('');
}
async function finishPairing(pin) {
  const dev = pairDev; if (!dev) return;
  castNote('Pairing…');
  const r = await castPost('/cast/pair', { id: dev.id, step: 'finish', pin }).catch(() => ({ ok: false, error: "Couldn't finish pairing." }));
  if (!r.ok) { castNote(r.error); return; }
  $('#castPairForm').hidden = true; pairDev = null;
  castNote('Paired.');
  await loadCast(true);
  chooseCast(dev.id);
}
$('#castPairForm').addEventListener('submit', (e) => { e.preventDefault(); const p = $('#castPairPin').value.trim(); if (p) finishPairing(p); });
$('#castList').addEventListener('click', (e) => { const b = e.target.closest('.dev'); if (b && !b.classList.contains('off')) chooseCast(b.dataset.id); });
$('#castFind').addEventListener('click', () => loadCast(true));
$('#castAddBtn').addEventListener('click', () => { const f = $('#castAddForm'); f.hidden = !f.hidden; if (!f.hidden) $('#castAddIp').focus(); });
$('#castAddForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const host = $('#castAddIp').value.trim();
  if (!host) return;
  castNote('Checking…');
  try {
    const r = await castPost('/cast/add', { host });
    if (!r.ok) { castNote(r.error || "That didn't answer as a BluOS player."); return; }
    $('#castAddIp').value = ''; $('#castAddForm').hidden = true; castNote(`Added ${r.device.name}.`);
    loadCast(true);
  } catch { castNote("Couldn't add that player."); }
});
// A refresh or a restart leaves nothing playing on a player from an earlier visit.
castPost('/cast/cmd', { cmd: 'release' }).catch(() => {});

/* the little panel */
let volOpen = false;
function openVol() {
  volOpen = true;
  loadCast(false);
  el.volPop.classList.add('open'); el.volPop.setAttribute('aria-hidden', 'false');
  el.volBtn.setAttribute('aria-expanded', 'true');
  renderDevices();
}
function closeVol() {
  volOpen = false;
  el.volPop.classList.remove('open'); el.volPop.setAttribute('aria-hidden', 'true');
  el.volBtn.setAttribute('aria-expanded', 'false');
}
el.volBtn.addEventListener('click', () => (volOpen ? closeVol() : openVol()));
$('#fsOut').addEventListener('click', () => { volOpen ? closeVol() : openVol(); $('#fsOut').setAttribute('aria-expanded', String(volOpen)); });
document.addEventListener('pointerdown', (e) => { if (volOpen && !e.target.closest('#volPop, #volBtn, #fsOut')) { closeVol(); $('#fsOut').setAttribute('aria-expanded', 'false'); } });

applyVolume();
if (engineMode !== 'browser') {
  // Last time you used the exclusive engine: start it again.
  const want = engineMode;
  engineMode = 'browser'; // until it actually starts
  audio.presetVolume(vol * vol);
  audio.setMode('engine', { exclusive: want === 'exclusive' }).then((res) => {
    if (res.ok) { engineMode = want; paintEngine(); renderDevices(); updateUI(); }
    else { engineMode = 'browser'; vol = Number(prefs.get('player.volume', '0.8')) || 0.8; audio.presetVolume(vol * vol); applyVolume(); engNote(res.error); }
  });
}
paintEngine();
if (canSink && sinkId) audio.setSinkId(sinkId).catch(() => { sinkId = ''; sinkLabel = ''; prefs.set('player.sink', ''); prefs.set('player.sinkLabel', ''); });

// Media keys and the Windows volume/now-playing overlay.
function setMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  try {
    if (typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title, artist: t.artist || (queueAlbum && queueAlbum.artist) || '', album: queueAlbum ? queueAlbum.name : '',
        artwork: queueAlbum && queueAlbum.coverArt ? [{ src: api.coverUrl(queueAlbum.coverArt, 512), sizes: '512x512', type: 'image/jpeg' }] : [],
      });
    }
    const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* not supported here */ } };
    set('play', () => audio.play().catch(() => {}));
    set('pause', () => audio.pause());
    set('previoustrack', prev);
    set('nexttrack', next);
    set('seekto', (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
  } catch { /* media keys are a bonus */ }
}

// The mini player: a small window that floats above everything else (Chrome and Edge can make one).
const mini = createMiniPlayer({
  music: {
    get: () => {
      const t = cur >= 0 ? queue[cur] : null;
      if (!t) return null;
      return {
        title: t.title, artist: t.artist || (queueAlbum && queueAlbum.artist) || '', album: queueAlbum ? queueAlbum.name : '',
        cover: queueAlbum && queueAlbum.coverArt ? new URL(api.coverUrl(queueAlbum.coverArt, 256), location.href).href : '',
        paused: !!(audio.paused || audio.ended), time: audio.currentTime || 0, dur: audio.duration || t.duration || 0,
      };
    },
    prev: () => prev(), toggle: () => togglePlay(), next: () => next(), seek: (s) => { audio.currentTime = s; },
  },
});
{
  const miniBtn = document.getElementById('miniBtn');
  if (miniBtn && mini.supported) {
    miniBtn.hidden = false;
    miniBtn.addEventListener('click', async () => { const on = await mini.toggle(); miniBtn.setAttribute('aria-pressed', String(!!on)); });
    // the same, from the player bar
    const pMini = document.getElementById('pMini');
    if (pMini) { pMini.hidden = false; pMini.addEventListener('click', async () => { const on = await mini.toggle(); miniBtn.setAttribute('aria-pressed', String(!!on)); }); }
    mini.armAuto();
  }
}

/* The player sits under the album cover on the album page and centred in the library. */
function layoutPlayer() {
  const vw = document.documentElement.clientWidth;
  let l, w;
  if (view === 'detail') {
    const r = $('.d-coverwrap').getBoundingClientRect();
    l = r.left; w = r.width;
  } else {
    w = Math.min(680, vw - 32); l = (vw - w) / 2;
  }
  el.player.style.setProperty('--pl', Math.round(l) + 'px');
  el.player.style.setProperty('--pw', Math.round(w) + 'px');
}
let resizeRaf = 0;
window.addEventListener('resize', () => {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; layoutPlayer(); });
});

/* ---------- movement ---------- */
function fly(node, from, to, dur) {
  if (reduce) return null;
  const s = from.width / to.width;
  return node.animate([
    { transformOrigin: '0 0', transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${s})` },
    { transformOrigin: '0 0', transform: 'translate(0px,0px) scale(1)' },
  ], { duration: dur, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

// While a cover is in flight, ignore the pointer so the hover lift can't start underneath and pop the cover on landing.
function settle(section, anim, after) {
  section.classList.add('settling');
  const done = () => { section.classList.remove('settling'); if (after) after(); };
  if (anim) anim.finished.then(done, done); else done();
}

function rise(nodes, base, step) {
  if (reduce) return;
  nodes.forEach((n, i) => {
    n.animate([
      { opacity: 0, transform: 'translateY(16px)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 650, delay: base + i * step, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
  });
}

/* Cover tilt: the side under the cursor dips away. TILT is the maximum angle in degrees. */
const TILT = 5;
function setTilt(host, e) {
  const r = host.getBoundingClientRect();
  const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.width;
  const x = Math.max(-0.5, Math.min(0.5, px - 0.5)), y = Math.max(-0.5, Math.min(0.5, py - 0.5));
  host.style.setProperty('--rx', (-y * 2 * TILT).toFixed(2) + 'deg');
  host.style.setProperty('--ry', (x * 2 * TILT).toFixed(2) + 'deg');
  host.style.setProperty('--gx', (px * 100).toFixed(1) + '%');
  host.style.setProperty('--gy', (py * 100).toFixed(1) + '%');
}
function clearTilt(host) { host.style.removeProperty('--rx'); host.style.removeProperty('--ry'); }

el.grid.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || reduce) return;
  const card = e.target.closest('.album');
  if (card) setTilt(card, e);
});
el.grid.addEventListener('pointerout', (e) => {
  const card = e.target.closest('.album');
  if (card && !card.contains(e.relatedTarget)) clearTilt(card);
});
document.querySelectorAll('.d-stagewrap').forEach((stagewrap) => {
  stagewrap.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !reduce) setTilt(stagewrap, e); });
  stagewrap.addEventListener('pointerleave', () => clearTilt(stagewrap));
});

/* Cursor light: nearby controls light up around the pointer. */
let mx = -999, my = -999, litRaf = 0;
const ambient = $('#ambient');
function light() {
  litRaf = 0;
  ambient.style.transform = `translate3d(${mx}px,${my}px,0)`;
  document.querySelectorAll('.lit').forEach((node) => {
    const r = node.getBoundingClientRect();
    if (!r.width) return;
    const dx = Math.max(r.left - mx, 0, mx - r.right), dy = Math.max(r.top - my, 0, my - r.bottom);
    const near = Math.sqrt(dx * dx + dy * dy) < 180;
    node.style.setProperty('--lit', near ? 1 : 0);
    if (near) {
      node.style.setProperty('--lx', (mx - r.left).toFixed(0) + 'px');
      node.style.setProperty('--ly', (my - r.top).toFixed(0) + 'px');
    }
  });
}
document.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  mx = e.clientX; my = e.clientY;
  document.body.classList.add('lit-on');
  if (!litRaf) litRaf = requestAnimationFrame(light);
});
document.documentElement.addEventListener('mouseleave', () => {
  document.body.classList.remove('lit-on');
  document.querySelectorAll('.lit').forEach((node) => node.style.setProperty('--lit', 0));
});

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && fsOpen) { if (volOpen) { closeVol(); $('#fsOut').setAttribute('aria-expanded', 'false'); } else closeFull(); return; }
  if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && cur >= 0 && !/INPUT|TEXTAREA/.test((e.target.tagName || ''))) { fsOpen ? closeFull() : openFull(); return; }
  if (e.key === 'Escape' && el.sortMenu.classList.contains('open')) { closeSort(); el.sortBtn.focus(); return; }
  if (e.key === 'Escape' && trayOpen) { closeTray(); el.filtBtn.focus(); return; }
  if (e.key === 'Escape' && volOpen) { closeVol(); el.volBtn.focus(); return; }
  if ((e.key === 'm' || e.key === 'M') && !e.target.closest('input, textarea') && !e.ctrlKey && !e.metaKey && !e.altKey && cur >= 0) toggleMute();
  if (e.key === 'Escape' && view === 'library' && scope && !trayOpen && !e.target.closest('input')) { clearScope(); return; }
  if (e.key === 'Escape' && view === 'artist') { closeArtist(); return; }
  if (e.key === 'Escape' && view === 'detail') closeAlbum();
  if (view === 'library' && !musicScroll() && !trayOpen && !e.target.closest('input, textarea, [role="slider"]') && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); stepBy(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepBy(-1); }
    else if (e.key === 'Home') { e.preventDefault(); goTo(0); }
    else if (e.key === 'End') { e.preventDefault(); goTo(pageCount() - 1); }
  }
  if (e.key === ' ' && cur >= 0 && e.target === document.body) { e.preventDefault(); togglePlay(); }
});

/* ---------- start ---------- */
(async function boot() {
  try {
    const cfg = await (await fetch('/api-config')).json();
    serverName = cfg.server || '';
  } catch { /* the helper is not running; connecting will explain */ }
  let session = loadSession();
  if (!session) {
    // Maybe this PC signed in to Plex before and only the browser forgot (cleared data): the helper still knows.
    try {
      const st = await (await fetch('/plex-auth/status')).json();
      if (st.signedIn) { session = { plex: true }; saveSession(session); }
    } catch { /* the helper is not running; connecting will explain */ }
  }
  if (!session) return showConnect();
  api = new Api(session);
  enterLibrary();
})();

/* Optional speed readout: open the player with ?fps on the end of the address to see frames per second. */
if (new URLSearchParams(location.search).has('fps')) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;font:12px/1.2 ui-monospace,Consolas,monospace;background:rgba(29,27,34,.85);color:#fff;padding:5px 8px;border-radius:6px;pointer-events:none';
  document.body.appendChild(box);
  let n = 0, t0 = performance.now(), worst = 0, last = t0;
  const tick = (t) => {
    n++; worst = Math.max(worst, t - last); last = t;
    if (t - t0 >= 1000) { box.textContent = `${Math.round(n * 1000 / (t - t0))} fps · worst ${Math.round(worst)} ms`; n = 0; worst = 0; t0 = t; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* ---------- artists ---------- */
const sortName = (n) => String(n || '').replace(/^the\s+/i, '').trim().toLowerCase();
const hashStr = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); };
const artistKeyOf = (a) => String(a.artistId || a.artist || 'unknown');

// One entry per artist, standing in the grid as a card shaped like an album card. The picture is one of their covers.
function buildArtists() {
  artistCards.clear();
  const by = new Map();
  for (const a of albums) {
    if (a.songCount === 0) continue;
    const k = artistKeyOf(a);
    let e = by.get(k);
    if (!e) by.set(k, e = { key: k, name: a.artist || 'Unknown artist', albums: [], tracks: 0 });
    e.albums.push(a); e.tracks += a.songCount || 0;
  }
  const list = [...by.values()].sort((x, y) => sortName(x.name).localeCompare(sortName(y.name), undefined, { sensitivity: 'base' }));
  for (const e of list) {
    const withArt = e.albums.filter((a) => a.coverArt);
    e.pick = withArt.length ? withArt[hashStr(e.key) % withArt.length] : null;
    const sub = `${e.albums.length} ${e.albums.length === 1 ? 'Album' : 'Albums'} | ${e.tracks.toLocaleString()} ${e.tracks === 1 ? 'Track' : 'Tracks'}`;
    artistCards.set('ar:' + e.key, { el: null, pal: undefined, state: 'idle', img: null, wait: null, artist: e,
      album: { id: 'ar:' + e.key, name: e.name, artist: sub, coverArt: e.pick && e.pick.coverArt, isArtist: true } });
  }
}

function findArtist(name, id) {
  if (id && artistCards.has('ar:' + id)) return artistCards.get('ar:' + id).artist;
  const n = String(name || '').trim().toLowerCase();
  for (const c of artistCards.values()) if (c.artist.name.toLowerCase() === n) return c.artist;
  return null;
}
function openArtistForName(name, id) {
  const e = findArtist(name, id);
  if (e) openArtist(e.key);
  else showAlbumsFor(name, `Albums by ${name}`); // an artist who has no albums of their own (a guest on a compilation)
}
$('#dArtist').addEventListener('click', (e) => { const b = e.target.closest('.alink'); if (b) openArtistForName(b.dataset.artist, b.dataset.aid); });

// Switching between the Albums and Artists grids.
function setLibMode(mode) {
  libMode = mode;
  gc = mode === 'artists' ? artistCards : cards;
  scope = null; paintScope();
  el.filter.value = '';
  el.filter.placeholder = mode === 'artists' ? 'Filter artists' : 'Filter albums';
  el.filter.setAttribute('aria-label', el.filter.placeholder);
  $('#libTitle').textContent = mode === 'artists' ? 'Artists' : 'Albums';
  el.library.setAttribute('aria-label', mode === 'artists' ? 'Artists' : 'Albums');
  el.grid.dataset.mode = mode;
  el.filtBtn.hidden = el.fmtToggle.hidden = el.sortBtn.hidden = mode === 'artists';
  if (mode === 'artists') closeSort();
  if (trayOpen) closeTray();
  markNav(view === 'artist' ? 'artists' : mode);
  applyFilter();
}

function leaveToLibrary() {
  openId = null; openArtistKey = null; detailFrom = null;
  setView('library');
  layoutPlayer();
  window.scrollTo(0, 0);
}

// Switching between the main tabs slides the new page in from the side the tab is on, following the underline.
const TAB_ORDER = { home: 0, music: 1, movies: 2, tv: 3 };
const tabOf = (v) => (v === 'home' ? 'home' : v === 'movies' ? 'movies' : v === 'tv' ? 'tv' : ['library', 'detail', 'artist', 'tracks'].includes(v) ? 'music' : null);
document.querySelectorAll('.topbar .nav:not(.subnav) button[data-nav]').forEach((b) => b.addEventListener('click', (e) => {
  const to = b.dataset.nav, from = tabOf(view);
  if (!(to in TAB_ORDER) || !from || from === to || !document.startViewTransition || reduce || b.hasAttribute('aria-disabled') || !api || opening || tabSliding) return;
  e.stopImmediatePropagation();   // run the normal switch inside the slide
  tabSliding = true;
  document.documentElement.dataset.tabdir = TAB_ORDER[to] > TAB_ORDER[from] ? 'left' : 'right';
  const vt = document.startViewTransition(() => { switchTab(b); });
  vt.finished.finally(() => { tabSliding = false; delete document.documentElement.dataset.tabdir; });
}));
let tabSliding = false;
function switchTab(b) { b.dispatchEvent(new CustomEvent('tabswitch')); }
document.querySelectorAll('.nav button[data-nav]').forEach((b) => b.addEventListener('tabswitch', () => runNav(b)));
document.querySelectorAll('.nav button[data-nav]').forEach((b) => b.addEventListener('click', () => runNav(b)));
function runNav(b) {
  const mode = b.dataset.nav;
  if (b.hasAttribute('aria-disabled') || !api || view === 'connect' || opening) return;
  if (mode === 'home') { goHome(); return; }
  if (mode === 'music') {
    // back to wherever you last were in Music (Albums, Artists, Tracks)
    const again = document.querySelector(`.subnav button[data-nav="${lastMusic === 'playlists' ? 'albums' : lastMusic}"]`);
    if (again) again.click();
    return;
  }
  if (mode === 'movies') {
    openId = null; openArtistKey = null; detailFrom = null;
    setView('movies');
    layoutPlayer();
    window.scrollTo(0, 0);
    movies.show();
    return;
  }
  if (mode === 'tv') {
    openId = null; openArtistKey = null; detailFrom = null;
    setView('tv');
    layoutPlayer();
    window.scrollTo(0, 0);
    tv.show();
    return;
  }
  if (mode === 'tracks') {
    if (view === 'tracks') { tracks.first(); return; }
    openId = null; openArtistKey = null; detailFrom = null;
    setView('tracks');
    layoutPlayer();
    window.scrollTo(0, 0);
    tracks.show();
    return;
  }
  const wasLibrary = view === 'library';
  if (!wasLibrary) leaveToLibrary();
  if (mode !== libMode) setLibMode(mode);
  else if (!wasLibrary) relayout(page * L.per, { fade: true });
  else { if (scope) clearScope(false); goTo(0); }
}

const SPRING = 'cubic-bezier(.3,1.2,.4,1)';
const LIQUID = 'cubic-bezier(.22,1,.36,1)';

const bioCache = new Map();
// Breaks a biography into short paragraphs (two or three sentences each) so it reads like writing, not a wall.
function bioParagraphs(text) {
  const out = [];
  for (const block of String(text).split(/\n+/).map((s) => s.trim()).filter(Boolean)) {
    if (block.length < 320) { out.push(block); continue; }
    const sentences = block.split(/(?<=[.!?]["\u201d)]?)\s+(?=["\u201c(]?[A-Z0-9])/);
    let cur = '';
    for (const s of sentences) {
      cur = cur ? cur + ' ' + s : s;
      if (cur.length >= 230) { out.push(cur); cur = ''; }
    }
    if (cur) { if (out.length && cur.length < 90 && !out[out.length - 1].endsWith('\n')) out[out.length - 1] += ' ' + cur; else out.push(cur); }
  }
  return out;
}
function syncBio() {
  const box = $('#artBio'), t = $('#artBioText'), th = $('#artThumb'), tr = $('#artTrack');
  if (!box.classList.contains('open')) return;
  const over = t.scrollHeight - t.clientHeight;
  box.classList.toggle('scrolls', over > 2);
  box.classList.toggle('at-top', t.scrollTop < 2);
  box.classList.toggle('at-end', t.scrollTop > over - 2);
  if (over <= 2) return;
  const h = tr.clientHeight, size = Math.max(30, h * t.clientHeight / t.scrollHeight);
  th.style.height = size + 'px';
  th.style.top = (t.scrollTop / over) * (h - size) + 'px';
}
{
  const t = $('#artBioText'), tr = $('#artTrack'), th = $('#artThumb');
  t.addEventListener('scroll', syncBio, { passive: true });
  const scrollToY = (y, grab) => {
    const r = tr.getBoundingClientRect(), size = th.offsetHeight, over = t.scrollHeight - t.clientHeight;
    t.scrollTop = Math.max(0, Math.min(1, (y - r.top - grab) / (r.height - size))) * over;
  };
  tr.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const tb = th.getBoundingClientRect();
    const onThumb = e.clientY >= tb.top && e.clientY <= tb.bottom;
    const grab = onThumb ? e.clientY - tb.top : th.offsetHeight / 2;
    tr.classList.add('drag'); tr.setPointerCapture(e.pointerId);
    scrollToY(e.clientY, grab);
    const move = (ev) => scrollToY(ev.clientY, grab);
    const up = () => { tr.classList.remove('drag'); tr.removeEventListener('pointermove', move); tr.removeEventListener('pointerup', up); tr.removeEventListener('pointercancel', up); };
    tr.addEventListener('pointermove', move); tr.addEventListener('pointerup', up); tr.addEventListener('pointercancel', up);
  });
  addEventListener('resize', syncBio);
}
function loadBio(e) {
  const box = $('#artBio'), t = $('#artBioText'), more = $('#artMore');
  box.hidden = true; box.classList.remove('in', 'open', 'scrolls', 'at-top', 'at-end'); t.textContent = ''; t.scrollTop = 0;
  const id = e.albums.find((a) => a.artistId) && e.albums.find((a) => a.artistId).artistId;
  if (!id || !api) return;
  const show = (text) => {
    if (openArtistKey !== e.key || !text) return;
    const paras = bioParagraphs(text);
    t.replaceChildren(...paras.map((p) => { const n = document.createElement('p'); n.textContent = p; return n; }));
    box.hidden = false; more.textContent = 'Read more'; more.hidden = false;
    requestAnimationFrame(() => {
      const first = t.firstElementChild;
      more.hidden = !(paras.length > 1 || (first && first.scrollHeight > first.clientHeight + 2));
      box.classList.add('in');
    });
  };
  if (bioCache.has(id)) show(bioCache.get(id));
  else api.artistBio(id).then((txt) => { bioCache.set(id, txt); show(txt); });
}
$('#artMore').addEventListener('click', () => {
  const box = $('#artBio'), open = box.classList.toggle('open');
  $('#artMore').textContent = open ? 'Show less' : 'Read more';
  $('#artBioText').scrollTop = 0;
  requestAnimationFrame(syncBio);
});

function fillArtist(e, img) {
  openArtistKey = e.key;
  loadBio(e);
  $('#artName').textContent = e.name;
  const na = e.albums.length, nt = e.tracks;
  $('#artCounts').innerHTML = `<span>${na} ${na === 1 ? 'Album' : 'Albums'}</span><i></i><span>${nt.toLocaleString()} ${nt === 1 ? 'Track' : 'Tracks'}</span>`;
  const url = e.pick ? api.coverUrl(e.pick.coverArt, 1000) : null;
  $('#artCover').style.setProperty('--cover', url ? `url("${url}")` : 'none');
  $('#artCover').style.setProperty('--cover', url ? `url("${url}")` : 'none');
  el.artist.style.setProperty('--cover', url ? `url("${url}")` : 'none');
  applyPalette(el.artist, (img && paletteFromImage(img)) || null);
  const sorted = [...e.albums].sort((x, y) => (y.year || 0) - (x.year || 0) || String(x.name).localeCompare(String(y.name)));
  $('#artAlbums').innerHTML = sorted.map((a) =>
    `<button type="button" class="a-alb" data-id="${esc(a.id)}">` +
    `<span class="cover" role="img" aria-label="Cover: ${esc(a.name)}" style="--cover:${a.coverArt ? `url(&quot;${api.coverUrl(a.coverArt, 400)}&quot;)` : 'none'}"></span>` +
    `<b>${esc(a.name)}</b>${a.year ? `<small>${esc(a.year)}</small>` : ''}</button>`).join('');
}

// The albums pour out of the artist's picture and settle into their places.
function pourAlbums(heroRect, base) {
  const nodes = [...el.artist.querySelectorAll('.a-alb')];
  if (reduce) return [];
  const hx = heroRect.left + heroRect.width / 2, hy = heroRect.top + heroRect.height / 2;
  const step = Math.min(38, 760 / Math.max(1, nodes.length));
  return nodes.map((n, i) => {
    const r = n.getBoundingClientRect();
    const dx = hx - (r.left + r.width / 2), dy = hy - (r.top + r.height / 2);
    const sq = Math.min(0.06, 0.02 + Math.hypot(dx, dy) / 20000); // a little squash and stretch, more for the long throws
    return n.animate([
      { transform: `translate(${dx}px,${dy}px) scale(.22)`, opacity: 0, offset: 0 },
      { opacity: 1, offset: .18 },
      { transform: `translate(${-dx * .05}px,${-dy * .05}px) scale(${1 + sq},${1 - sq})`, opacity: 1, offset: .62 },
      { transform: 'translate(0,0) scale(1)', opacity: 1, offset: 1 },
    ], { duration: 980, delay: base + i * step, easing: LIQUID, fill: 'backwards' });
  });
}

async function openArtist(key, srcCard) {
  if (opening || !api) return;
  if (view !== 'library' && view !== 'detail' && view !== 'artist' && view !== 'tracks') return;
  const entry = artistCards.get('ar:' + key);
  if (!entry) return;
  const e = entry.artist;
  const fromGrid = srcCard && view === 'library' && libMode === 'artists' && srcCard.isConnected;
  opening = true;
  const kept = [];
  try {
    const url = e.pick ? api.coverUrl(e.pick.coverArt, 1000) : null;
    const imgP = url ? preload(url) : Promise.resolve(null);
    let from = null, srcCover = null;

    if (fromGrid && !reduce) {
      // Everything else on the page is pushed away from the artist that was chosen.
      srcCover = srcCard.querySelector('.cover');
      from = srcCover.getBoundingClientRect();
      const cx = from.left + from.width / 2, cy = from.top + from.height / 2;
      for (const n of pageEl.querySelectorAll('.album')) {
        if (n === srcCard) { kept.push(n.querySelector('.caption').animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' })); continue; }
        const r = n.getBoundingClientRect();
        const dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy, d = Math.hypot(dx, dy) || 1;
        const push = 240 + d * 0.45;
        kept.push(n.animate([
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${dx / d * push}px,${dy / d * push}px) scale(.8)`, opacity: 0 },
        ], { duration: 640, delay: Math.min(160, d * 0.12), easing: 'cubic-bezier(.55,0,.3,1)', fill: 'forwards' }));
      }
      for (const n of [$('.lib-head', el.library), $('.railrow', el.library)]) if (n) kept.push(n.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-14px)' }], { duration: 360, fill: 'forwards' }));
      await Promise.all([wait(420), imgP]);
    } else if (view === 'artist' || view === 'detail') {
      await imgP;
    }
    const img = await imgP;

    if (view === 'library') libScroll = window.scrollY;
    if (view === 'artist') artScroll = window.scrollY;
    fillArtist(e, img);
    detailFrom = null;
    setView('artist');
    openId = null;
    layoutPlayer();
    window.scrollTo(0, 0);
    kept.forEach((a) => a.cancel());

    const cover = $('#artCover');
    const to = cover.getBoundingClientRect();
    let heroAnim = null;
    if (from && from.width && !reduce) {
      const s = from.width / to.width;
      heroAnim = cover.animate([
        { transformOrigin: '0 0', transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${s})`, borderRadius: `${14 / s}px` },
        { transformOrigin: '0 0', transform: 'translate(0,0) scale(1)', borderRadius: '22px' },
      ], { duration: 1000, easing: 'cubic-bezier(.25,1.12,.4,1)' });
    } else if (!reduce) {
      heroAnim = cover.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 800, easing: SPRING });
    }
    const pours = pourAlbums(to, from ? 260 : 120);
    rise([$('#artBack'), $('#artName'), $('#artCounts')], 300, 90);
    settle(el.artist, heroAnim);
    await Promise.race([Promise.all([heroAnim, ...pours].filter(Boolean).map((x) => x.finished.catch(() => {}))), wait(1600)]);
    $('#artBack').focus({ preventScroll: true });
  } catch (err) {
    kept.forEach((a) => a.cancel());
    libraryFailed(err);
  } finally {
    opening = false;
  }
}

function closeArtist() {
  if (view !== 'artist' || opening) return;
  const key = openArtistKey;
  const fromRect = $('#artCover').getBoundingClientRect();
  openArtistKey = null;
  setView('library');
  if (libMode !== 'artists') setLibMode('artists');
  const card = artistCards.get('ar:' + key);
  const idx = card ? shown.indexOf(card) : -1;
  relayout(Math.max(0, idx));
  layoutPlayer();
  window.scrollTo(0, 0);
  const cov = card && card.el && card.el.querySelector('.cover');
  const to = cov && cov.getBoundingClientRect();
  let anim = null;
  if (cov && to.width && !reduce) {
    const s = fromRect.width / to.width;
    anim = cov.animate([
      { transformOrigin: '0 0', transform: `translate(${fromRect.left - to.left}px,${fromRect.top - to.top}px) scale(${s})`, borderRadius: `${22 / s}px` },
      { transformOrigin: '0 0', transform: 'translate(0,0) scale(1)', borderRadius: '14px' },
    ], { duration: 760, easing: 'cubic-bezier(.25,1.08,.4,1)' });
    const cx = to.left + to.width / 2, cy = to.top + to.height / 2;
    for (const n of pageEl.querySelectorAll('.album')) {
      if (n === card.el) continue;
      const r = n.getBoundingClientRect();
      const dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy, d = Math.hypot(dx, dy) || 1, push = 120 + d * 0.25;
      n.animate([{ transform: `translate(${dx / d * push}px,${dy / d * push}px) scale(.85)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 700, delay: 120 + Math.min(200, d * 0.15), easing: LIQUID, fill: 'backwards' });
    }
  }
  settle(el.library, anim);
  rise([$('.lib-head', el.library)], 200, 70);
}
$('#artBack').addEventListener('click', closeArtist);
$('#artAlbums').addEventListener('click', (e) => { const b = e.target.closest('.a-alb'); if (b) openAlbum(b.dataset.id); });


/* ---------- keep the screen awake while music plays ---------- */
// Without this, Windows starts the screensaver or turns the screen off after a while even though music is playing.
// The browser's "wake lock" asks Windows to stay awake only while a track is actually playing, and lets go when it stops.
// (Films are played by mpv, which keeps the screen awake by itself.)
let wakeLock = null;
async function syncWake() {
  const want = !audio.paused && !audio.ended && document.visibilityState === 'visible';
  try {
    if (want && !wakeLock && navigator.wakeLock) {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    } else if (!want && wakeLock) {
      const lock = wakeLock; wakeLock = null;
      await lock.release();
    }
  } catch { wakeLock = null; /* not allowed right now (hidden window, low battery...): try again at the next check */ }
}
['play', 'pause', 'ended'].forEach((ev) => audio.addEventListener(ev, syncWake));
document.addEventListener('visibilitychange', syncWake);
setInterval(syncWake, 15000);


/* ---------- full screen (borderless), with a button to bring the browser's frame back ---------- */
// The page asks for full screen the first time you click or press a key (browsers don't allow it without a gesture).
// The button at the top right switches it off and on, and remembers your choice. Esc also leaves full screen.
const fsBtn = document.getElementById('fsBtn');
let fsWanted = true;
try { fsWanted = localStorage.getItem('player.fullscreen') !== '0'; } catch { /* default: on */ }
const saveFs = () => { try { localStorage.setItem('player.fullscreen', fsWanted ? '1' : '0'); } catch { /* fine */ } };
const inFullscreen = () => !!document.fullscreenElement || (window.innerWidth >= screen.width - 2 && window.innerHeight >= screen.height - 2);
function paintFs() {
  if (!fsBtn) return;
  const on = inFullscreen();
  fsBtn.setAttribute('aria-pressed', String(on));
  fsBtn.title = on ? 'Show the window frame (Esc)' : 'Full screen';
  fsBtn.setAttribute('aria-label', on ? 'Show the window frame' : 'Full screen');
}
async function enterFullscreen() { try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* needs a click or key press first */ } }
async function leaveFullscreen() { try { if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* fine */ } }
if (fsBtn) fsBtn.addEventListener('click', () => {
  if (inFullscreen()) { fsWanted = false; saveFs(); leaveFullscreen(); }
  else { fsWanted = true; saveFs(); enterFullscreen(); }
});
// The first click or key press goes full screen (unless you turned it off). Also after a film closes, if the page lost it.
function fsOnGesture(e) {
  if (!fsWanted || inFullscreen()) return;
  if (e.target && e.target.closest && e.target.closest('#fsBtn')) return;
  enterFullscreen();
}
document.addEventListener('pointerdown', fsOnGesture, true);
document.addEventListener('keydown', fsOnGesture, true);
document.addEventListener('fullscreenchange', () => {
  // Leaving full screen while the window is in front means you chose to (Esc). Losing it because a film window opened doesn't count.
  if (!document.fullscreenElement && document.hasFocus() && fsWanted && fsBtn && fsBtn.dataset.wasOn === '1') { fsWanted = false; saveFs(); }
  if (fsBtn) fsBtn.dataset.wasOn = document.fullscreenElement ? '1' : '0';
  paintFs();
});
window.addEventListener('resize', paintFs);
paintFs();

/* ---------- light / dark ---------- */
{
  const themeBtn = document.getElementById('themeBtn');
  const root = document.documentElement;
  const paintTheme = () => {
    const dark = root.getAttribute('data-theme') === 'dark';
    if (!themeBtn) return;
    themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    themeBtn.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
  };
  if (themeBtn) themeBtn.addEventListener('click', () => {
    const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('player.theme', next); } catch { /* private window */ }
    paintTheme();
  });
  paintTheme();
}

/* ---------- Settings (gear button) ---------- */
initSettings({
  getApi: () => api, getServer: () => serverName, esc,
  engineBox: document.getElementById('volEng'), signOutBtn: el.signOut,
  onContinueChange: () => { home.reset(); if (!el.home.hidden) home.show(); },
});

/* ---------- the sliding underline under the top tabs (Home, Music, Movies, TV Shows, and Music's own tabs) ---------- */
for (const nav of document.querySelectorAll('.topbar .nav')) {
  const ink = document.createElement('i');
  ink.className = 'nav-ink'; ink.setAttribute('aria-hidden', 'true');
  nav.appendChild(ink);
  nav.classList.add('has-ink');
  let shown = false;
  const place = () => {
    const on = nav.querySelector('button[aria-current="page"]');
    if (!on || !on.offsetWidth) { ink.style.opacity = '0'; shown = false; return; }
    if (!shown) ink.classList.add('jump');   // first time (or after being hidden): appear in place, no slide
    ink.style.width = on.offsetWidth + 'px';
    ink.style.transform = `translateX(${on.offsetLeft}px)`;
    ink.style.opacity = '1';
    if (!shown) { shown = true; requestAnimationFrame(() => requestAnimationFrame(() => ink.classList.remove('jump'))); }
  };
  new MutationObserver(place).observe(nav, { subtree: true, attributes: true, attributeFilter: ['aria-current', 'hidden'] });
  window.addEventListener('resize', place);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(place);
  place();
}

/* ---------- banner depth: the picture drifts a little against the title as the mouse moves ---------- */
(() => {
  const calmNow = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  let hero = null, raf = 0, nx = 0, ny = 0;
  const paint = () => { raf = 0; if (hero) { hero.style.setProperty('--bx', nx.toFixed(3)); hero.style.setProperty('--by', ny.toFixed(3)); } };
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || calmNow()) return;
    const h = e.target.closest && e.target.closest('.hm-hero');
    if (h !== hero && hero) { hero.style.setProperty('--bx', '0'); hero.style.setProperty('--by', '0'); }
    hero = h;
    if (!h) return;
    const r = h.getBoundingClientRect();
    nx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    ny = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    if (!raf) raf = requestAnimationFrame(paint);
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (hero) { hero.style.setProperty('--bx', '0'); hero.style.setProperty('--by', '0'); hero = null; } });
})();

/* ---------- Music in "Scroll" mode: the pink A–Z strip down the side, like Movies ---------- */
const musicAZ = document.createElement('nav');
musicAZ.className = 'mv-az music-az'; musicAZ.hidden = true; musicAZ.setAttribute('aria-label', 'Jump to letter');
el.library.appendChild(musicAZ);
let mazFirst = new Map();
function paintMusicAZ() {
  const labels = shown.map(railLabel);
  const ok = musicScroll() && shown.length > 40 && labels.every((x) => String(x).length <= 1);
  musicAZ.hidden = !ok;
  if (!ok) return;
  mazFirst = new Map();
  labels.forEach((x, i) => { if (!mazFirst.has(x)) mazFirst.set(x, i); });
  musicAZ.innerHTML = [...mazFirst.keys()].map((x) => `<button type="button" data-l="${esc(x)}">${esc(x)}</button>`).join('') + '<i class="az-thumb" aria-hidden="true"></i>';
  mazWatch();
}
const rowY = (i) => { const r = el.grid.getBoundingClientRect(); return r.top + window.scrollY + Math.floor(i / L.cols) * (L.ch + L.gy); };
const idxAtY = (y) => { const r = el.grid.getBoundingClientRect(); return Math.max(0, Math.min(shown.length - 1, Math.floor(Math.max(0, y - r.top) / (L.ch + L.gy)) * L.cols)); };
musicAZ.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-l]'); if (!b || !L) return;
  const i = mazFirst.get(b.dataset.l); if (i == null) return;
  window.scrollTo({ top: rowY(i) - 110, behavior: reduce ? 'auto' : 'smooth' });
});
let mazRaf = 0;
function mazWatch() {
  if (musicAZ.hidden || mazRaf || !L) return;
  mazRaf = requestAnimationFrame(() => {
    mazRaf = 0;
    const a = railLabel(shown[idxAtY(170)] || shown[0]), z = railLabel(shown[idxAtY(window.innerHeight - 80)] || shown[0]);
    const ba = musicAZ.querySelector(`button[data-l="${CSS.escape(a)}"]`), bz = musicAZ.querySelector(`button[data-l="${CSS.escape(z)}"]`) || ba;
    musicAZ.querySelectorAll('button.on').forEach((x) => x.classList.toggle('on', x === ba));
    if (ba) ba.classList.add('on');
    const th = musicAZ.querySelector('.az-thumb');
    if (th && ba) { th.style.top = ba.offsetTop + 'px'; th.style.height = Math.max(ba.offsetHeight, bz.offsetTop + bz.offsetHeight - ba.offsetTop) + 'px'; th.style.opacity = '1'; }
  });
}
window.addEventListener('scroll', mazWatch, { passive: true });
// the Dock swell, as on Movies
let mdRaf = 0, mdY = null;
const mdPaint = () => { mdRaf = 0; for (const b of musicAZ.querySelectorAll('button')) { let s = 1; if (mdY != null) { const r = b.getBoundingClientRect(); const d = Math.abs(mdY - (r.top + r.height / 2)); s = 1 + 0.85 * Math.max(0, 1 - d / 64) ** 2; } b.style.setProperty('--az', s.toFixed(3)); } };
musicAZ.addEventListener('pointermove', (e) => { musicAZ.style.setProperty('--hy', (e.clientY - musicAZ.getBoundingClientRect().top) + 'px'); if (e.pointerType !== 'mouse' || reduce) return; mdY = e.clientY; if (!mdRaf) mdRaf = requestAnimationFrame(mdPaint); });
musicAZ.addEventListener('pointerleave', () => { mdY = null; if (!mdRaf) mdRaf = requestAnimationFrame(mdPaint); });
// switching Browsing in Settings redraws the albums in the new layout, keeping roughly your place
window.addEventListener('player:settings', (e) => {
  if (!e.detail || e.detail.key !== 'layout') return;
  const anchor = musicScroll() ? page * (L ? L.per : 0) : (L ? idxAtY(170) : 0);
  if (!musicScroll() && coverWatch) { coverWatch.disconnect(); coverWatch = null; }
  relayout(anchor);
  if (musicScroll() && L && anchor) requestAnimationFrame(() => window.scrollTo(0, rowY(anchor) - 110));
});

/* ---------- spotlight over the poster grids, and magnetic Play buttons ---------- */
(() => {
  const calmNow = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const GRIDS = '.mv-grid, .pgd-view, .mv-newrow';
  const MAGNETS = '.mv-play, #playAll';
  let lit = null, raf = 0, last = null, pulled = new Set();
  const paint = () => {
    raf = 0;
    const e = last; if (!e) return;
    // the soft light follows the cursor across the tiles
    const g = e.target.closest && e.target.closest(GRIDS);
    if (g !== lit && lit) lit.classList.remove('spot-on');
    lit = g;
    if (g) { const r = g.getBoundingClientRect(); g.style.setProperty('--sx', (e.clientX - r.left) + 'px'); g.style.setProperty('--sy', (e.clientY - r.top) + 'px'); g.classList.add('spot-on'); }
    // Play buttons lean towards the cursor when it comes near (up to 6px), and settle when it leaves
    const near = new Set();
    for (const b of document.querySelectorAll(MAGNETS)) {
      if (b.disabled || !b.offsetParent) continue;
      const r = b.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = e.clientX - cx, dy = e.clientY - cy, reach = Math.max(r.width, r.height) / 2 + 70, d = Math.hypot(dx, dy);
      if (d < reach) {
        const f = (1 - d / reach) * 0.16;
        b.style.setProperty('--mgx', Math.max(-6, Math.min(6, dx * f)).toFixed(1) + 'px');
        b.style.setProperty('--mgy', Math.max(-4, Math.min(4, dy * f)).toFixed(1) + 'px');
        b.classList.add('magnet'); near.add(b);
      }
    }
    for (const b of pulled) if (!near.has(b)) { b.style.setProperty('--mgx', '0px'); b.style.setProperty('--mgy', '0px'); }
    pulled = near;
  };
  document.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' || calmNow()) return; last = e; if (!raf) raf = requestAnimationFrame(paint); }, { passive: true });
  document.addEventListener('pointerleave', () => { if (lit) lit.classList.remove('spot-on'); lit = null; for (const b of pulled) { b.style.setProperty('--mgx', '0px'); b.style.setProperty('--mgy', '0px'); } pulled = new Set(); });
})();

/* ---------- a new track: the player bar's cover does a soft bump and the title floats up ---------- */
(() => {
  const title = document.getElementById('pTitle'), th = el.player.querySelector('.thumb'), txt = el.player.querySelector('.p-text');
  if (!title || !th) return;
  let last = title.textContent;
  new MutationObserver(() => {
    const now = title.textContent;
    if (now === last) return;
    const first = !last; last = now;
    if (first || reduce || el.player.hidden) return;
    th.animate([{ transform: 'scale(.84)', opacity: 0.35 }, { transform: 'scale(1.07)', opacity: 1, offset: 0.62 }, { transform: 'none', opacity: 1 }], { duration: 560, easing: 'cubic-bezier(.2,.9,.25,1)' });
    if (txt) txt.animate([{ transform: 'translateY(7px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.2,.9,.25,1)' });
  }).observe(title, { childList: true, characterData: true, subtree: true });
})();
