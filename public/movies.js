import { cropHtml, wireCrop, cropValue } from './crop.js';
import { castHtml, wireCast } from './castrow.js';
import { createPager, getLayout } from './pagedgrid.js';
import { ripple } from './motion.js';
import { certHtml, scoresHtml } from './filmmeta.js';
import { soundHtml, wireSound, soundChoice, lockPassthrough } from './soundto.js';
import { openEditor } from './editor.js';
import { openTmmBulk } from './tmmbulk.js';
import { createCollections } from './collections.js';
import { openSplit } from './splitter.js';
import { revealBtn, wireReveal } from './reveal.js';
import { createBanner } from './banner.js';
import { createHoverCard } from './hovercard.js';
import { deckCount } from './deck.js';
// The Movies page.
//
// Shows your films as posters. Opening one shows what is in the file (picture and sound) and two Play buttons.
// Playing hands the film to mpv, which opens its own full-screen window; this page then shows live numbers
// (dropped frames, refresh rate, whether the sound is going out untouched) so we can judge smoothness by facts.

const AUDIO_NAMES = {
  truehd: 'Dolby TrueHD', eac3: 'Dolby Digital Plus', ac3: 'Dolby Digital', dca: 'DTS', dts: 'DTS',
  flac: 'FLAC', aac: 'AAC', opus: 'Opus', pcm_s16le: 'PCM', pcm_s24le: 'PCM', mp3: 'MP3',
};
export function audioName(a) {
  const c = a.codec;
  if (c === 'dca' || c === 'dts') {
    const p = a.profile;
    if (p.includes('ma')) return 'DTS-HD Master Audio';
    if (p.includes('hra')) return 'DTS-HD High Resolution';
    if (p.includes('x')) return 'DTS:X';
    return 'DTS';
  }
  if (c === 'truehd') return /atmos/i.test(a.profile + a.title) ? 'Dolby TrueHD Atmos' : 'Dolby TrueHD';
  return AUDIO_NAMES[c] || (c ? c.toUpperCase() : 'Audio');
}
export const chan = (n) => ({ 1: '1.0', 2: '2.0', 3: '2.1', 6: '5.1', 7: '6.1', 8: '7.1' }[n] || (n ? `${n} ch` : ''));
// Picture size of a film's best file. Wide "scope" films are shorter than 2160 lines, so width counts too.
function resTier(f) {
  const v = f.versions && f.versions[0];
  if (!v) return 'sd';
  if (v.width >= 3000 || v.height >= 2000) return '4k';
  if (v.width >= 1800 || v.height >= 1000) return 'hd';
  return 'sd';
}
// Dynamic range of a film's best file: Dolby Vision, HDR (HDR10 and friends) or plain SDR.
function hdrTier(f) {
  const v = f.versions && f.versions[0];
  if (!v) return 'sdr';
  return v.dolbyVision ? 'dv' : v.hdr ? 'hdr' : 'sdr';
}
const topFile = (f) => (f.versions && f.versions[0]) || {};
const SORTS = {
  title: { label: 'Title', dir: 1, key: null },
  year: { label: 'Year', dir: -1, key: (f) => f.year || 0 },
  res: { label: 'Picture size', dir: -1, key: (f) => (topFile(f).width || 0) * (topFile(f).height || 0) },
  bitrate: { label: 'Bit rate', dir: -1, key: (f) => topFile(f).bitrate || 0 },
  hdr: { label: 'HDR', dir: -1, key: (f) => ({ dv: 2, hdr: 1, sdr: 0 }[hdrTier(f)]) },
};
const TIER_LABEL = { '4k': '4K', hd: 'HD', sd: 'SD' };
export const gb = (b) => (b / 1e9).toFixed(1) + ' GB';
export const hms = (sec) => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), r = sec % 60; return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`; };
// The track Plex would play: the one it marked, else the default, else the first.
export function defaultAudio(v) { const a = v.audio.find((x) => x.selected) || v.audio.find((x) => x.isDefault) || v.audio[0]; return a ? a.n : 1; }
// Subtitles stay off unless Plex has picked one (a "forced" track for foreign-language scenes, say).
export function defaultSub(v) { const x = (v.subs || []).find((t) => t.selected) || (v.subs || []).find((t) => t.forced && t.isDefault); return x ? x.n : 'no'; }
export function subName(t) { return `${t.title || t.language || 'Subtitles'}${t.forced && !/forced/i.test(t.title) ? ' · forced' : ''}${t.sdh && !/sdh|hearing/i.test(t.title) ? ' · SDH' : ''}`; }


// Small icon badges for the film page: picture size, dynamic range and sound formats.
const ICON = {
  screen: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="12" rx="2"/><path d="M8 20h8M12 16.5V20"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/></svg>',
};
const badge = (kind, text, tip, extra = '') => `<span class="mv-ico ${extra}" title="${tip}">${ICON[kind]}<b>${text}</b></span>`;
// Short names for the sound formats, with a mark for the ones that carry height (Atmos, DTS:X).
function audioShort(a) {
  const full = audioName(a);
  const atmos = /atmos/i.test(`${a.profile} ${a.title}`);
  if (a.codec === 'truehd') return atmos ? 'TrueHD Atmos' : 'TrueHD';
  if (a.codec === 'eac3') return atmos ? 'Dolby Atmos' : 'DD+';
  if (a.codec === 'ac3') return 'DD';
  if (full === 'DTS-HD Master Audio') return 'DTS-HD MA';
  if (full === 'DTS-HD High Resolution') return 'DTS-HD HR';
  return { 'Dolby Digital': 'DD' }[full] || full.replace(/^Dolby /, '');
}
export function pictureBadges(v, extra = '') {
  const tier = v.width >= 3000 || v.height >= 2000 ? '4K' : v.width >= 1800 || v.height >= 1000 ? 'HD' : 'SD';
  const size = tier === 'HD' ? (v.height >= 1000 ? '1080p' : 'HD') : tier === 'SD' ? (v.height ? `${v.height}p` : 'SD') : '4K';
  const out = [badge('screen', size, `${v.width}×${v.height}`, extra)];
  if (v.dolbyVision) out.push(badge('sun', 'Dolby Vision', 'Dolby Vision', `hdr ${extra}`));
  else if (v.hdr) out.push(badge('sun', v.hlg ? 'HLG' : 'HDR10', v.hlg ? 'HLG high dynamic range' : 'HDR10 high dynamic range', `hdr ${extra}`));
  return out.join('');
}
export function soundBadges(v) {
  const seen = new Set(), out = [];
  for (const a of v.audio || []) {
    const name = audioShort(a), ch = chan(a.channels), key = `${name}|${ch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(badge('speaker', `${esc2(name)}${ch ? ` <i>${ch}</i>` : ''}`, `${audioName(a)} ${ch}${a.language ? ` · ${a.language}` : ''}`));
    if (out.length === 4) break;
  }
  return out.join('');
}
const esc2 = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function initMovies({ root, esc, getApi, onBeforePlay, onEdited, onPerson }) {
  root.innerHTML = `
    <div class="mv-head">
      <h1 class="mv-title">Movies</h1>
      <input class="mv-find" type="search" placeholder="Find a film" autocomplete="off" spellcheck="false" aria-label="Find a film">
    </div>
    <div class="mv-row">
    <div class="mv-libs" role="tablist" aria-label="Video libraries" hidden></div>
    <div class="mv-bar" hidden>
      <div class="mv-filter">
        <button type="button" class="mv-fbtn" aria-expanded="false" aria-haspopup="true"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4-2v-4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>Filter<span class="mv-fcount" hidden></span></button>
        <div class="mv-fpanel" hidden>
          <div class="mv-fsec"><h4>Picture size</h4><div class="mv-res" role="group" aria-label="Picture size"></div></div>
          <div class="mv-fsec"><h4>Dynamic range</h4><span class="mv-hdrs" role="group" aria-label="Dynamic range"></span></div>
          <button type="button" class="mv-fclear">Clear filters</button>
        </div>
      </div>
      <label class="mv-zoom" title="Tile size"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="8" y="8" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><input type="range" min="120" max="360" step="10" value="170" aria-label="Tile size"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></label>
      <label class="mv-sort">Sort <select aria-label="Sort films"></select></label>
      <button type="button" class="mv-dir" aria-label="Reverse the order" title="Reverse the order">↕</button>
      <button type="button" class="mv-dir mv-splitbtn" title="Find films Plex has nested together and split them apart">Split versions…</button>
      <button type="button" class="mv-dir mv-tmmbtn" title="Bring details from TinyMediaManager into Plex for every film in this library">TinyMediaManager…</button>
      <span class="mv-detailnote"></span>
    </div>
    </div>
    <p class="mv-msg" role="status"></p>
    <section class="mv-new" hidden><h2 class="mv-sech">Recently added</h2><div class="mv-newrow"></div><h2 class="mv-sech mv-sech2">All films</h2></section>
    <div class="mv-grid"></div>
    <div class="mv-detail" hidden></div>`;
  const $ = (s) => root.querySelector(s);
  const banner = createBanner({ root, esc, getApi });
  root.prepend(banner.el);
  // The launch screen: a black cover with the poster and a status line, shown from the moment Play is pressed
  // until the film's own full-screen window is up, so the app doesn't sit there half-visible while things happen.
  const launch = document.createElement('div');
  launch.className = 'mv-launch'; launch.setAttribute('aria-live', 'polite');
  launch.innerHTML = '<div class="bg"></div><img alt="" hidden><h3></h3><p></p><button type="button">Cancel</button>';
  document.body.appendChild(launch);
  let launching = 0;     // time Play was pressed (0 = not launching)
  function showLaunch(f, text) {
    const img = launch.querySelector('img'), bg = launch.querySelector('.bg');
    const url = f && f.thumb ? getApi().posterUrl(f.thumb, 600) : '';
    img.hidden = !url; if (url) img.src = url; bg.style.backgroundImage = url ? `url("${url}")` : 'none';
    launch.querySelector('h3').textContent = f ? f.title : '';
    launch.querySelector('p').textContent = text || '';
    launch.classList.add('on');
  }
  function hideLaunch() { launching = 0; launch.classList.remove('on'); }
  launch.querySelector('button').addEventListener('click', () => { hideLaunch(); stop(); });
  const grid = $('.mv-grid'), deckBox = $('.mv-new'), deckRow = $('.mv-newrow'), msg = $('.mv-msg'), find = $('.mv-find'), detail = $('.mv-detail');

  let films = null;      // every film (loaded the first time the page opens)
  let loading = false;
  let poll = null;
  let current = null;    // film open in the detail panel
  let version = 0;       // which file of that film is chosen
  let hdr = 'all';       // dynamic-range filter: all, hdr, dv or sdr
  let sortKey = 'title', sortDown = null; // how the grid is ordered (sortDown null = that sort's usual direction)
  try { const k = localStorage.getItem('player.movieSort'); if (SORTS[k]) sortKey = k; } catch { /* default */ }
  let res = 'all';       // picture-size filter: all, 4k, hd or sd
  let lib = '';          // which video library is showing (Movies, Documentaries, Music Videos...)
  const COL = '__collections';   // the "Collections" entry in the library list
  let colLib = '';       // the real library whose collections are shown (the one you were in before choosing Collections)
  // the library always starts on Movies (not remembered between visits)
  let pickAid = 1, pickSid = 'no', pickFrom = 'resume'; // sound track, subtitles ('no' = off) and where to start

  let loadP = null;
  function load() { if (films) return Promise.resolve(); if (!loadP) loadP = loadOnce().finally(() => { loadP = null; }); return loadP; }
  async function loadOnce() {
    if (films) return;
    loading = true;
    msg.textContent = 'Loading films…';
    try {
      films = await getApi().allMovies();
    } catch (err) {
      msg.textContent = `Couldn't load films: ${err.message}`;
      loading = false;
      return;
    }
    loading = false;
    msg.textContent = films.length ? '' : 'No films found. Plex needs a library of type Movies.';
    drawLibs();
    drawRes();
    drawBar();
    draw();
    enrich();
  }

  // Fill in each film's HDR details in the background, then redraw as results arrive.
  let enriching = false;
  async function enrich() {
    if (enriching || !films) return;
    enriching = true;
    let tick = 0;
    try {
      await getApi().enrichMovies(films, () => { if (++tick % 4 === 0) { drawBar(); if (hdr !== 'all' || sortKey === 'hdr') draw(); } });
    } catch { /* the basic details still work */ }
    enriching = false;
    drawRes(); drawBar(); draw();
  }

  // The row of library tabs. Plex can have several video libraries (films, documentaries, music videos, home movies...).
  function libraries() {
    const seen = new Map();
    for (const f of films || []) { const k = f.libKey || ''; const e = seen.get(k) || { key: k, title: f.library || 'Videos', n: 0 }; e.n++; seen.set(k, e); }
    const out = [...seen.values()];
    if (out.length) out.push({ key: COL, title: 'Collections', n: 0 });
    return out;
  }
  function drawLibs() {
    const box = $('.mv-libs');
    const libs = libraries();
    if (!libs.length) { box.hidden = true; return; }
    if (!libs.some((l) => l.key === lib)) lib = (libs.find((l) => /^movies$/i.test(l.title)) || libs[0]).key; // films first
    box.hidden = libs.length < 2;
    box.innerHTML = `<select aria-label="Video library" title="Library">${libs.map((l) => `<option value="${esc(l.key)}"${l.key === lib ? ' selected' : ''}>${esc(l.title)}${l.key === COL ? '' : ` (${l.n.toLocaleString()})`}</option>`).join('')}</select>`;
  }
  function drawBar() {
    const bar = $('.mv-bar');
    if (lib === COL) { bar.hidden = true; return; }
    if (!films || !films.length) { bar.hidden = true; return; }
    bar.hidden = false;
    const inLib = films.filter((f) => !f.libKey || f.libKey === lib);
    const n = { hdr: 0, dv: 0, sdr: 0 };
    for (const f of inLib) { const t = hdrTier(f); if (t === 'sdr') n.sdr++; else { n.hdr++; if (t === 'dv') n.dv++; } }
    if (hdr !== 'all' && !n[hdr]) hdr = 'all';
    const chips = [['all', 'All range', inLib.length], ['hdr', 'HDR', n.hdr], ['dv', 'Dolby Vision', n.dv], ['sdr', 'SDR', n.sdr]].filter((c) => c[0] === 'all' || c[2]);
    $('.mv-hdrs').innerHTML = chips.length < 3 ? '' : chips.map(([k, label, c]) => `<button type="button" class="mv-lib mv-rchip" aria-pressed="${k === hdr}" data-hdr="${k}">${label} <small>${c.toLocaleString()}</small></button>`).join('');
    const sel = $('.mv-sort select');
    if (!sel.options.length) sel.innerHTML = Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
    sel.value = sortKey;
    const down = sortDown == null ? SORTS[sortKey].dir : sortDown;
    $('.mv-dir').textContent = sortKey === 'title' ? (down > 0 ? 'A→Z' : 'Z→A') : (down < 0 ? 'High→Low' : 'Low→High');
    const nest = inLib.filter((f) => f.versions && f.versions.length > 1).length;
    $('.mv-splitbtn').textContent = nest ? `Split versions (${nest})` : 'Split versions…';
    const unread = inLib.filter((f) => !f.detail).length;
    paintFilter();
    $('.mv-detailnote').textContent = unread ? `Reading HDR details… ${(films.length - unread).toLocaleString()} of ${films.length.toLocaleString()} films` : '';
  }
  function setPanel(open) {
    $('.mv-fpanel').hidden = !open;
    $('.mv-fbtn').setAttribute('aria-expanded', String(open));
  }
  document.addEventListener('pointerdown', (e) => { if (!$('.mv-fpanel').hidden && !e.target.closest('.mv-filter')) setPanel(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('.mv-fpanel').hidden) { setPanel(false); e.stopPropagation(); } }, true);
  function paintFilter() {
    const sec = (sel, on) => { const s = $(sel).closest('.mv-fsec'); s.hidden = !on; return on; };
    const a = sec('.mv-res', !$('.mv-res').hidden), b = sec('.mv-hdrs', !!$('.mv-hdrs').innerHTML);
    const n = (res !== 'all') + (hdr !== 'all');
    const c = $('.mv-fcount'); c.hidden = !n; c.textContent = n;
    $('.mv-fbtn').classList.toggle('on', n > 0);
    $('.mv-fclear').hidden = !n;
    $('.mv-filter').hidden = !(a || b);
  }
  $('.mv-bar').addEventListener('click', (e) => {
    if (e.target.closest('.mv-splitbtn')) {
      const here = libraries().find((l) => l.key === lib);
      openSplit({ root, esc, api: getApi(), where: here ? here.title : '', films: (films || []).filter((f) => !f.libKey || f.libKey === lib),
        onClose: (n) => { if (n) { films = null; load().then(() => { drawLibs(); drawBar(); draw(); }); } } });
      return;
    }
    if (e.target.closest('.mv-tmmbtn')) {
      const here = libraries().find((l) => l.key === lib);
      openTmmBulk({ root, esc, api: getApi(), type: 1, noun: 'film', where: here ? here.title : '', items: (films || []).filter((f) => !f.libKey || f.libKey === lib).map((f) => ({ id: f.id, title: f.title, libKey: f.libKey })),
        onClose: (n) => { if (n) { films = null; load().then(() => { drawLibs(); drawBar(); draw(); }); } } });
      return;
    }
    const fb = e.target.closest('.mv-fbtn');
    if (fb) { setPanel(!$('.mv-fpanel').hidden ? false : true); return; }
    if (e.target.closest('.mv-fclear')) { res = 'all'; hdr = 'all'; drawRes(); drawBar(); draw(); return; }
    const b = e.target.closest('.mv-rchip[data-hdr]');
    if (b) { hdr = b.dataset.hdr; drawBar(); draw(); return; }
    if (e.target.closest('.mv-dir')) { sortDown = -(sortDown == null ? SORTS[sortKey].dir : sortDown); drawBar(); draw(); }
  });
  $('.mv-sort select').addEventListener('change', (e) => {
    sortKey = e.target.value; sortDown = null;
    try { localStorage.setItem('player.movieSort', sortKey); } catch { /* fine */ }
    drawBar(); draw();
  });

  function drawRes() {
    const box = $('.mv-res');
    const inLib = (films || []).filter((f) => !f.libKey || f.libKey === lib);
    const n = { '4k': 0, hd: 0, sd: 0 };
    for (const f of inLib) n[resTier(f)]++;
    if (res !== 'all' && !n[res]) res = 'all';
    const chips = [['all', 'All', inLib.length], ...['4k', 'hd', 'sd'].filter((t) => n[t]).map((t) => [t, TIER_LABEL[t], n[t]])];
    box.hidden = chips.length < 3; // nothing to choose between when everything is one size
    box.innerHTML = chips.map(([k, label, c]) => `<button type="button" class="mv-lib mv-rchip" aria-pressed="${k === res}" data-res="${k}">${label} <small>${c.toLocaleString()}</small></button>`).join('');
  }
  $('.mv-res').addEventListener('click', (e) => {
    const b = e.target.closest('.mv-rchip');
    if (!b || b.dataset.res === res) return;
    res = b.dataset.res; drawRes(); drawBar(); draw();
  });
  $('.mv-libs').addEventListener('change', (e) => {
    const k = e.target.value;
    if (k === lib) return;
    if (k === COL) colLib = lib; else colLib = '';
    lib = k;
    find.value = '';
    drawLibs(); drawRes(); drawBar(); draw();
  });

  // Hover tilt toward the cursor, like the album covers.
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TILT = 5;
  const stageOf = (e) => { const c = e.target.closest('.mv-card'); return c ? c.querySelector('.mv-stage') : e.target.closest('.mv-bigstage'); };
  root.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || calm) return;
    const st = stageOf(e);
    if (!st) return;
    const r = st.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
    const x = Math.max(-0.5, Math.min(0.5, px - 0.5)), y = Math.max(-0.5, Math.min(0.5, py - 0.5));
    st.style.setProperty('--rx', (-y * 2 * TILT).toFixed(2) + 'deg');
    st.style.setProperty('--ry', (x * 2 * TILT).toFixed(2) + 'deg');
    st.style.setProperty('--gx', (px * 100).toFixed(1) + '%');
    st.style.setProperty('--gy', (py * 100).toFixed(1) + '%');
  });
  root.addEventListener('pointerout', (e) => {
    const st = stageOf(e);
    const host = st && (st.closest('.mv-card') || st);
    if (st && !host.contains(e.relatedTarget)) { st.style.removeProperty('--rx'); st.style.removeProperty('--ry'); }
  });

  // Tile size: a slider next to Sort. The choice is remembered.
  let tile = 170;
  try { tile = Math.min(360, Math.max(120, Number(localStorage.getItem('player.movieTile')) || 170)); } catch { /* default */ }
  const bucket = () => (tile > 280 ? 900 : tile > 200 ? 720 : 480);   // bigger tiles ask Plex for sharper posters
  let drawnBucket = 0;
  const zoom = $('.mv-zoom input');
  zoom.value = String(tile);
  zoom.addEventListener('input', () => {
    tile = Number(zoom.value) || 170;
    grid.style.setProperty('--mvmin', tile + 'px');
    drawDeck();
    if (paged()) pager.relayout();
    try { localStorage.setItem('player.movieTile', String(tile)); } catch { /* fine */ }
  });
  zoom.addEventListener('change', () => { if (bucket() !== drawnBucket) draw(); });
  // The tile size is shared with the TV Shows page: pick up a change made over there.
  function syncTile() {
    let t = tile;
    try { t = Math.min(360, Math.max(120, Number(localStorage.getItem('player.movieTile')) || tile)); } catch { /* keep */ }
    if (t === tile) return;
    tile = t; zoom.value = String(t);
    grid.style.setProperty('--mvmin', t + 'px');
    if (bucket() !== drawnBucket) draw(); else drawDeck();
  }


  /* ----- the banner across the top of the list: whichever film you point at ----- */
  const agoText = (ts) => {
    if (!ts) return '';
    const d = Math.floor((Date.now() / 1000 - ts) / 86400);
    return d < 1 ? 'today' : d === 1 ? 'yesterday' : d < 31 ? `${d} days ago` : d < 365 ? `${Math.round(d / 30)} month${Math.round(d / 30) === 1 ? '' : 's'} ago` : `${Math.round(d / 365)} year${Math.round(d / 365) === 1 ? '' : 's'} ago`;
  };
  function bannerItem(f) {
    const best = f.versions && f.versions[0];
    const run = f.duration ? `${Math.floor(f.duration / 3600)} hr ${Math.round((f.duration % 3600) / 60)} min` : '';
    return {
      key: f.id, art: f.art, thumb: f.thumb, trailer: f.trailer || 'local',   // 'local': no online trailer, but there may be a file
      kicker: f.added ? `Added ${agoText(f.added)}` : 'Film',
      title: f.title, meta: [f.year || '', run, f.rating].filter(Boolean).join('  ·  '),
      extra: best && best.width ? `<div class="mv-icons">${pictureBadges(best)}${soundBadges(best)}</div>` : '',
      summary: f.summary,
    };
  }
  let pointed = null, pointTimer = 0, listed = [];
  const PAGE = 240;                       // how many films are drawn at a time
  let shownCount = PAGE, drawSig = '', fullList = [];
  // Near the bottom of what is drawn? Add the next batch (just the new cards, so nothing flickers).
  let moreBusy = false;
  function drawMore() {
    if (moreBusy || grid.hidden || !grid.offsetParent || lib === COL || shownCount >= fullList.length) return;
    if (grid.getBoundingClientRect().bottom - window.innerHeight > 1400) return;
    moreBusy = true;
    const from = shownCount;
    shownCount = Math.min(fullList.length, shownCount + PAGE);
    grid.insertAdjacentHTML('beforeend', fullList.slice(from, shownCount).map(cardOf).join(''));
    moreBusy = false;
    drawMore();
  }
  window.addEventListener('scroll', drawMore, { passive: true });
  window.addEventListener('resize', drawMore);

  /* ----- the A-Z strip down the right edge: jump to the films starting with a letter ----- */
  const az = document.createElement('nav');
  az.className = 'mv-az'; az.hidden = true; az.setAttribute('aria-label', 'Jump to letter');
  root.appendChild(az);
  const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const letterOf = (f) => { const ch = String(f.title || '').replace(/^the\s+/i, '').trim().normalize('NFD').charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; };
  let azFirst = new Map(), azOf = new Map();
  function paintAZ() {
    const byTitle = lib !== COL && sortKey === 'title' && !find.value.trim() && fullList.length > 40;
    az.hidden = !byTitle || grid.hidden || paged() || !!(typeof current !== 'undefined' && current);
    if (!byTitle) return;
    azFirst = new Map(); azOf = new Map();
    fullList.forEach((f, i) => { const L = letterOf(f); azOf.set(f.id, L); if (!azFirst.has(L)) azFirst.set(L, i); });
    az.innerHTML = LETTERS.map((L) => `<button type="button" data-l="${L}"${azFirst.has(L) ? '' : ' disabled'}>${L}</button>`).join('') + '<i class="az-thumb" aria-hidden="true"></i>';
  }
  // Like the Mac Dock: letters near the cursor swell, their neighbours ease up with them.
  let dockRaf = 0, dockY = null;
  const dockPaint = () => {
    dockRaf = 0;
    for (const b of az.querySelectorAll('button')) {
      let s = 1;
      if (dockY != null) { const r = b.getBoundingClientRect(); const d = Math.abs(dockY - (r.top + r.height / 2)); s = 1 + 0.85 * Math.max(0, 1 - d / 64) ** 2; }
      b.style.setProperty('--az', s.toFixed(3));
    }
  };
  az.addEventListener('pointermove', (e) => { az.style.setProperty('--hy', (e.clientY - az.getBoundingClientRect().top) + 'px'); if (e.pointerType !== 'mouse' || calm) return; dockY = e.clientY; if (!dockRaf) dockRaf = requestAnimationFrame(dockPaint); });
  az.addEventListener('pointerleave', () => { dockY = null; if (!dockRaf) dockRaf = requestAnimationFrame(dockPaint); });
  az.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-l]');
    if (!b || b.disabled) return;
    // a descending title sort puts the letters the other way round, so look the film up by its letter, not its place in the strip
    const idx = azFirst.get(b.dataset.l);
    if (idx == null) return;
    if (idx >= shownCount) {
      const to = Math.min(fullList.length, idx + PAGE);
      grid.insertAdjacentHTML('beforeend', fullList.slice(shownCount, to).map(cardOf).join(''));
      shownCount = to;
    }
    const card = grid.children[idx];
    if (card) window.scrollTo({ top: card.getBoundingClientRect().top + window.scrollY - 96, behavior: 'smooth' });
  });
  let azRaf = 0;
  function azWatch() {
    if (az.hidden || azRaf) return;
    azRaf = requestAnimationFrame(() => {
      azRaf = 0;
      const r = grid.getBoundingClientRect();
      az.classList.toggle('away', r.top > window.innerHeight * 0.55);   // wait until the "All films" grid has scrolled well into view
      // the film tile at a given height on screen (tries a few spots across, in case one lands in a gap)
      const cardAt = (y) => { for (const fx of [0.12, 0.3, 0.5, 0.7]) { const h = document.elementFromPoint(Math.round(r.left + r.width * fx), y); const cc = h && h.closest && h.closest('.mv-card'); if (cc && grid.contains(cc)) return cc; } return null; };
      const c = cardAt(170);
      const L = c && grid.contains(c) ? azOf.get(c.dataset.id) : '';
      az.querySelectorAll('button.on').forEach((x) => { if (x.dataset.l !== L) x.classList.remove('on'); });
      const cur = L && az.querySelector(`button[data-l="${L}"]`);
      if (cur) cur.classList.add('on');
      // the pink bar beside the letters: spans the letters on screen now, like the bar under Music's albums
      const c2 = cardAt(window.innerHeight - 80);
      const L2 = c2 ? azOf.get(c2.dataset.id) : L;
      const th = az.querySelector('.az-thumb'), b2 = L2 && az.querySelector(`button[data-l="${L2}"]`);
      if (th && cur) {
        const a = cur.offsetTop, z = (b2 || cur).offsetTop + (b2 || cur).offsetHeight;
        th.style.top = Math.min(a, z - cur.offsetHeight) + 'px'; th.style.height = Math.max(cur.offsetHeight, Math.abs(z - a)) + 'px'; th.style.opacity = '1';
      } else if (th) th.style.opacity = '0';
    });
  }
  window.addEventListener('scroll', azWatch, { passive: true });
  window.addEventListener('resize', azWatch);
  function syncBanner(list) {
    listed = list;
    if (pointed && list.some((f) => f.id === pointed)) return;
    pointed = null;
    const newest = [...list].sort((a, b) => (b.added || 0) - (a.added || 0))[0];
    if (newest) banner.set(bannerItem(newest));
  }
  function point(id) {
    const f = listed.find((x) => x.id === id);
    if (!f) return;
    pointed = id; banner.set(bannerItem(f));
  }
  // The big banner follows only the "Recently added" row. Films further down open a bigger card over the page instead.
  deckRow.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const c = e.target.closest('.mv-card');
    if (!c) return;
    clearTimeout(pointTimer);
    pointTimer = setTimeout(() => point(c.dataset.id), 130);
  });
  deckRow.addEventListener('focusin', (e) => { const c = e.target.closest('.mv-card'); if (c) point(c.dataset.id); });
  const hover = createHoverCard({
    esc, getApi,
    getFilm: (id) => films && films.find((x) => x.id === id),
    badges: (v) => `${pictureBadges(v)}${soundBadges(v)}`,
    onOpen: (id) => open(id, tileOf(id)),
    onShow: () => banner.quiet(),
  });
  hover.attach(grid);

  // Settings → Browsing → Movies: "Pages" shows the films page by page, side to side, like Music.
  const paged = () => getLayout('movies') === 'pages';
  const pager = createPager({ cardHtml: (f) => cardOf(f), letterOf: (f) => (sortKey === 'title' ? letterOf(f) : ''), tileMin: () => tile });
  grid.after(pager.el);
  hover.attach(pager.el);
  pager.el.addEventListener('click', (e) => { const b = e.target.closest('.mv-card'); if (b) open(b.dataset.id, b); });
  window.addEventListener('player:settings', (e) => { if (e.detail && e.detail.key === 'layout' && films) draw(); });

  const cardOf = (f) => {
      const best = f.versions[0];
      const tag = best ? (resTier(f) === 'sd' ? '' : TIER_LABEL[resTier(f)]) : '';
      return `<button type="button" class="mv-card" data-id="${esc(f.id)}">
        <span class="mv-stage"${f.thumb ? ` style="--cover:url('${esc(getApi().posterUrl(f.thumb, 240))}')"` : ''}><i class="mv-glow"></i>
        <span class="mv-poster">${f.thumb ? `<img loading="lazy" alt="" src="${esc(getApi().posterUrl(f.thumb, drawnBucket))}">` : ''}</span></span>
        <span class="mv-cap"><span class="mv-name" title="${esc(f.title)}">${esc(f.title)}</span>
        <span class="mv-sub"${f.edition ? ` title="${esc(`${f.year || ''} · ${f.edition}`)}"` : ''}>${esc([f.year || '', f.edition].filter(Boolean).join(' · '))}</span>
        ${best && best.width ? `<span class="mv-ics">${pictureBadges(best, 'sm')}</span>` : ''}</span>
      </button>`;
  };
  const cols = createCollections({
    grid, find, esc, getApi, getFilms: () => films,
    getLibKey: () => colLib || ((libraries().find((l) => /^movies$/i.test(l.title)) || libraries()[0] || {}).key || ''),
    cardOf, openFilm: (id, back) => { returnTo = back || null; open(id); },
  });
  let deckItems = [], deckOn = false, deckCols = 0;
  // The "Recently added" row: as many tiles as fit across the page, newest first.
  function drawDeck() {
    deckRow.style.setProperty('--mvmin', tile + 'px');
    const n = deckItems.length >= 4 ? deckCount(deckRow) : 0;
    deckOn = deckItems.length >= 4;
    if (!detail.hidden) return;
    deckBox.hidden = !deckOn;
    if (!deckOn) { deckRow.innerHTML = ''; deckCols = 0; return; }
    const cols = Math.min(n || deckCols || 6, deckItems.length);
    if (cols === deckCols && deckRow.childElementCount === cols && drawnBucket === deckBucket) return;
    deckCols = cols; deckBucket = drawnBucket;
    deckRow.innerHTML = deckItems.slice(0, cols).map(cardOf).join('');
  }
  let deckBucket = 0;
  window.addEventListener('resize', () => { clearTimeout(drawDeck.t); drawDeck.t = setTimeout(drawDeck, 120); });

  function draw() {
    if (!films) return;
    hover.hide();
    if (lib === COL) {
      grid.innerHTML = ''; deckItems = []; deckOn = false; deckBox.hidden = true; $('.mv-bar').hidden = true; msg.textContent = '';
      if (cols.active()) cols.redraw(); else cols.show();
      az.hidden = true;
      return;
    }
    cols.hide(); if (detail.hidden) grid.hidden = false;   // a film page that is open keeps the list tucked away
    grid.style.setProperty('--mvmin', tile + 'px');
    drawnBucket = bucket();
    const q = find.value.trim().toLowerCase();
    let list = films.filter((f) => (!f.libKey || f.libKey === lib) && (res === 'all' || resTier(f) === res) && (hdr === 'all' || (hdr === 'hdr' ? hdrTier(f) !== 'sdr' : hdrTier(f) === hdr)) && (!q || f.title.toLowerCase().includes(q) || String(f.year).includes(q)));
    {
      const sd = sortDown == null ? SORTS[sortKey].dir : sortDown;   // 1 = low to high, -1 = high to low
      const titleOf = (f) => f.title.replace(/^the\s+/i, '');
      const byTitle = (x, y) => titleOf(x).localeCompare(titleOf(y), undefined, { sensitivity: 'base' });
      const key = SORTS[sortKey].key;
      if (key) list = [...list].sort((x, y) => (sd * (key(x) - key(y))) || ((topFile(y).bitrate || 0) - (topFile(x).bitrate || 0)) || byTitle(x, y));
      else list = [...list].sort((x, y) => sd * byTitle(x, y));
    }
    // Only part of a big list is drawn at once; more is added as you scroll towards the bottom.
    const sig = [lib, res, hdr, q, sortKey, sortDown].join('|');
    const sameSig = sig === drawSig;
    if (sig !== drawSig) { drawSig = sig; shownCount = PAGE; }
    shownCount = Math.min(Math.max(shownCount, PAGE), Math.max(list.length, PAGE));
    const keepPlace = sameSig;
    fullList = list;
    root.classList.toggle('is-paged', paged());
    if (paged()) { grid.innerHTML = ''; pager.set(list, keepPlace); if (!keepPlace) ripple(pager.el.querySelector('.pgd-pg')); }
    else { grid.innerHTML = list.slice(0, shownCount).map(cardOf).join(''); if (!keepPlace) ripple(grid); }
    deckItems = (!q && res === 'all' && hdr === 'all') ? [...list].filter((f) => f.added).sort((a, b) => b.added - a.added).slice(0, 14) : [];
    drawDeck();
    syncBanner(list);
    if (films.length && !list.length) msg.textContent = 'Nothing matches.';
    else msg.textContent = '';
    paintAZ(); azWatch();
  }

  find.addEventListener('input', draw);
  for (const g of [grid, deckRow]) g.addEventListener('click', (e) => {
    const b = e.target.closest('.mv-card');
    if (b) open(b.dataset.id, b);
  });

  /* ----- the detail panel ----- */
  let returnTo = null;   // set when a film is opened from Home, so Back goes there
  let listY = 0;
  // The poster flies from its tile into the film page (and back again on Back), using the browser's view transitions.
  const canFly = () => !!document.startViewTransition && !calm;
  const tileOf = (id) => {
    for (const c of [...grid.querySelectorAll(`.mv-card[data-id="${CSS.escape(String(id))}"]`), ...pager.el.querySelectorAll(`.mv-card[data-id="${CSS.escape(String(id))}"]`), ...deckRow.querySelectorAll(`.mv-card[data-id="${CSS.escape(String(id))}"]`)]) {
      const r = c.getBoundingClientRect();
      if (r.width && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) return c;   // only from a tile you can see
    }
    return null;
  };
  function fly(fromEl, change, toEl) {
    const from = fromEl && fromEl.querySelector('.mv-poster');
    if (!from || !canFly()) { change(); return; }
    from.style.viewTransitionName = 'mv-fly';
    let to = null;
    const vt = document.startViewTransition(() => {
      from.style.viewTransitionName = '';
      change();
      to = toEl() ; if (to) to.style.viewTransitionName = 'mv-fly';
    });
    vt.finished.finally(() => { if (to) to.style.viewTransitionName = ''; });
  }

  async function open(id, fromTile) {
    const f = films && films.find((x) => x.id === id);
    if (!f) return;
    if (detail.hidden) listY = window.scrollY;   // where you were in the list, so Back can return there
    hover.hide();
    current = f; version = 0; pickFrom = 'resume';
    // The list may not carry sound-track or watch details, so ask for the full record each time the film is opened.
    try {
      const full = await getApi().movie(id);
      if (full && full.versions.length) { f.versions = full.versions; f.summary = full.summary; f.resumeAt = full.resumeAt; f.watched = full.watched; }
      if (full) { if (full.art) f.art = full.art; if (full.thumb) f.thumb = full.thumb; if (full.libKey && !f.libKey) f.libKey = full.libKey; f.cast = full.cast || []; for (const k of ['directors', 'genres', 'studio', 'released', 'scores', 'duration', 'edition']) if (full[k] != null) f[k] = full[k]; if (full.rating) f.rating = full.rating; }
    } catch { /* the list's data will do */ }
    f.full = true;
    if (f.versions[0]) { pickAid = defaultAudio(f.versions[0]); pickSid = defaultSub(f.versions[0]); }
    fly(fromTile, () => showDetail(), () => detail.querySelector('.mv-bigstage .mv-poster'));
  }
  function showDetail() {
    renderDetail();
    detail.hidden = false;
    banner.hidden = true;
    az.hidden = true;
    cols.hide();
    grid.hidden = true; deckBox.hidden = true; $('.mv-head').hidden = true; msg.hidden = true; $('.mv-libs').style.display = 'none'; $('.mv-res').style.display = 'none'; $('.mv-bar').style.display = 'none';
    setPull(); // measure only once the grid is out of the way
    window.scrollTo(0, 0);
    startPolling();
  }

  function close() {
    closeEdit();
    const back = returnTo; returnTo = null;
    const id = current && current.id;
    if (!back && id) {
      const stage = detail.querySelector('.mv-bigstage');
      fly(stage, () => { closeNow(null); window.scrollTo(0, listY); }, () => { const c = tileOf(id); return c && c.querySelector('.mv-poster'); });
      return;
    }
    closeNow(back);
  }
  function closeNow(back) {
    detail.hidden = true;
    banner.hidden = false;
    grid.hidden = false; deckBox.hidden = !deckOn; $('.mv-head').hidden = false; msg.hidden = false; $('.mv-libs').style.display = ''; $('.mv-res').style.display = ''; $('.mv-bar').style.display = '';
    current = null;
    paintAZ();
    stopPolling();
    if (!back) { const y = listY; requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y))); }
    if (back) back();
  }


  /* ----- the banner across the top of a film's page, and the Back / Edit buttons ----- */
  function heroHtml(f) {
    const api = getApi();
    const wide = f.art ? api.artUrl(f.art, 1920) : '';
    const soft = !wide && f.thumb ? api.posterUrl(f.thumb, 400) : '';
    const layer = wide ? `<div class="mv-heroart" style="background-image:url('${esc(wide)}')"></div>` : soft ? `<div class="mv-heroart cover" style="background-image:url('${esc(soft)}')"></div>` : '';
    return `<div class="mv-hero" aria-hidden="true">${layer}<div class="mv-heroshade"></div></div>`;
  }
  const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
  const topHtml = () => `<div class="mv-top"><button type="button" class="btn ghost back mv-back">← ${returnTo ? 'Home' : 'Movies'}</button><button type="button" class="btn ghost back mv-editbtn">${PENCIL} Edit</button></div>`;
  wireReveal(detail);
  function wireTop() {
    detail.querySelector('.mv-back').addEventListener('click', close);
    detail.querySelector('.mv-editbtn').addEventListener('click', openEdit);
  }
  // Let the banner run up behind the top bar: measure how far down the page it starts.
  function setPull() {
    detail.style.setProperty('--mv-pull', '0px');
    const top = detail.getBoundingClientRect().top + window.scrollY;
    detail.style.setProperty('--mv-pull', Math.max(0, Math.round(top)) + 'px');
  }

  /* ----- the Edit window (shared with the TV pages: editor.js) ----- */
  let editor = null;
  function closeEdit() { if (editor) editor.close(); }
  async function refreshFilm() {
    const f = current; if (!f) return;
    const full = await getApi().movie(f.id);
    if (full) { f.thumb = full.thumb; f.art = full.art; f.title = full.title; f.year = full.year; f.summary = full.summary; }
    renderDetail(); setPull();
  }
  function openEdit() {
    if (!current || editor) return;
    editor = openEditor({
      root, esc, api: getApi(), getItem: () => current, type: 1, noun: 'film', refresh: refreshFilm,
      onClose: (changed) => { editor = null; if (changed) { if (onEdited) onEdited(); draw(); } },
    });
  }

  // ---- film page details: classification, review scores and facts ----
  const money = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2).replace(/0$/, '')} billion` : n >= 1e6 ? `$${Math.round(n / 1e6)} million` : `$${Math.round(n).toLocaleString('en-AU')}`);
  const longDate = (s) => { const d = new Date(s + 'T00:00:00'); return isNaN(d) ? '' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }); };
  function factsHtml(f, x) {
    const rows = [];
    if (x && x.revenue) rows.push(['Box office', money(x.revenue), 'Worldwide, in US dollars (from TMDB)']);
    if (x && x.budget) rows.push(['Budget', money(x.budget), 'In US dollars (from TMDB)']);
    const rel = (x && x.releasedAU) || f.released || (x && x.released);
    if (rel && longDate(rel)) rows.push([x && x.releasedAU ? 'Released in Australia' : 'Released', longDate(rel), '']);
    const studio = f.studio || (x && x.studios && x.studios[0]);
    if (studio) rows.push(['Studio', studio, '']);
    return rows.map(([k, val, tip]) => `<div${tip ? ` title="${esc(tip)}"` : ''}><dt>${esc(k)}</dt><dd>${esc(val)}</dd></div>`).join('');
  }
  // TMDB facts arrive a moment after the page: fill in the facts panel and swap in the Australian classification
  async function loadFacts(f) {
    const api = getApi(); if (!api.filmFacts) return;
    if (f.facts) return;   // already filled in when the page was drawn
    let x = null;
    try { x = await api.filmFacts(f.id, f.title, f.year); } catch { return; }
    if (!x || current !== f) return;
    f.facts = x;
    const dl = detail.querySelector(".mv-factlist"); if (dl) dl.innerHTML = factsHtml(f, x);
    if (x.certAU) {
      const meta = detail.querySelector('.mv-meta'), old = meta && meta.querySelector('.mv-cert');
      if (meta) { if (old) old.remove(); meta.insertAdjacentHTML('afterbegin', certHtml(x.certAU)); meta.querySelector('.mv-cert').title = 'Australian classification'; }
    }
  }

  function renderDetail() {
    const f = current;
    const v = f.versions[version];
    const poster = f.thumb
      ? `<span class="mv-stage mv-bigstage" style="--cover:url('${esc(getApi().posterUrl(f.thumb, 240))}')"><i class="mv-glow"></i><span class="mv-poster"><img alt="" src="${esc(getApi().posterUrl(f.thumb, 900))}"></span></span>`
      : '<div class="mv-bigposter"></div>';
    if (!v) {
      detail.innerHTML = `${heroHtml(f)}${topHtml()}<div class="mv-cols">${poster}<div><h2>${esc(f.title)}</h2><p>Plex has no playable file for this film.</p></div></div>`;
      wireTop();
      return;
    }
    const fine = [v.codec && v.codec.toUpperCase(), v.fps && `${v.fps} fps`, v.bitrate && `${(v.bitrate / 1000).toFixed(0)} Mbps`, v.size && gb(v.size)].filter(Boolean).join(' · ');
    const audioOpts = v.audio.map((a) => `<option value="${a.n}"${a.n === pickAid ? ' selected' : ''}>${esc(`${audioName(a)} ${chan(a.channels)}${a.language ? ` · ${a.language}` : ''}`)}</option>`).join('');
    const subOpts = `<option value="no"${pickSid === 'no' ? ' selected' : ''}>Off</option>` + (v.subs || []).map((t) => `<option value="${t.n}"${t.n === pickSid ? ' selected' : ''}>${esc(subName(t))}</option>`).join('');
    const canResume = f.resumeAt >= 60 && (!f.duration || f.resumeAt < f.duration * 0.95);
    const tracks = `
          <label class="mv-pick">Sound track <select class="mv-aid">${audioOpts || '<option value="1">No sound track found</option>'}</select></label>
          <label class="mv-pick">Subtitles <select class="mv-sid">${subOpts}</select></label>
          ${canResume ? `<label class="mv-pick">Start <select class="mv-from"><option value="resume"${pickFrom === 'resume' ? ' selected' : ''}>Resume at ${hms(f.resumeAt)}</option><option value="start"${pickFrom === 'start' ? ' selected' : ''}>From the beginning</option></select></label>` : ''}`;
    const picker = f.versions.length > 1
      ? `<label class="mv-pick mv-file">File <select>${f.versions.map((x, i) => `<option value="${i}"${i === version ? ' selected' : ''}>${esc(`${x.height >= 2000 ? '4K' : x.height + 'p'} · ${(x.bitrate / 1000).toFixed(0)} Mbps · ${gb(x.size)}`)}</option>`).join('')}</select></label>` : '';
    const hm = f.duration ? `${Math.floor(f.duration / 3600)} hr ${Math.round((f.duration % 3600) / 60)} min` : '';
    const meta = [f.year || '', f.edition ? esc(f.edition) : '', hm, (f.genres || []).slice(0, 3).map(esc).join(' · ')].filter(Boolean);
    const showFile = (() => { try { return localStorage.getItem('player.fileDetails') === 'open'; } catch { return false; } })();
    detail.innerHTML = `
      ${heroHtml(f)}${topHtml()}
      <div class="mv-cols mv-film">
        <div class="mv-side">${poster}<dl class="mv-factlist">${factsHtml(f, f.facts || null)}</dl></div>
        <div class="mv-info">
          <h2>${esc(f.title)}</h2>
          ${(f.directors || []).length ? `<p class="mv-by">Directed by ${f.directors.slice(0, 2).map(esc).join(' and ')}</p>` : ''}
          <p class="mv-meta">${certHtml((f.facts && f.facts.certAU) || f.rating)}${meta.map((x) => `<span>${x}</span>`).join('')}</p>
          ${scoresHtml(f.scores)}
          <div class="mv-icons">${pictureBadges(v)}${soundBadges(v)}<button type="button" class="mv-filebtn" aria-expanded="${showFile}">File details <span aria-hidden="true">▾</span></button></div>
          <div class="mv-filedet"${showFile ? '' : ' hidden'}>
            <p class="mv-fine">${esc(fine)}</p>
            ${v.file ? `<p class="mv-path">${esc(v.file)} ${revealBtn(esc(f.id), f.versions.indexOf(v), v.file)}</p>` : ''}
          </div>
          <p class="mv-dim mv-summary">${esc(f.summary)}</p>
          <div class="mv-actions">
            <button type="button" class="btn primary mv-play" data-mode="passthrough">▶ Play · HD sound untouched</button>
            <button type="button" class="btn ghost mv-play" data-mode="decoded">▶ Play · sound decoded</button>
            <button type="button" class="btn ghost mv-stop" hidden>■ Stop</button>
          </div>
          <div class="mv-live" aria-live="off"></div>
          <div class="mv-opts">
            ${picker}
            ${tracks}
            ${soundHtml()}
            ${cropHtml()}
          </div>
        </div>
      </div>
      <div class="mv-castbox">${castHtml(f.cast, esc, getApi())}</div>`;
    wireTop(); wireSound(detail, esc); wireCrop(detail, f.id); wireCast(detail.querySelector('.mv-castbox'), f.cast || [], onPerson);
    const fb = detail.querySelector('.mv-filebtn');
    fb.addEventListener('click', () => {
      const box = detail.querySelector('.mv-filedet'), open = box.hidden;
      box.hidden = !open; fb.setAttribute('aria-expanded', String(open));
      try { localStorage.setItem('player.fileDetails', open ? 'open' : 'closed'); } catch { /* fine */ }
    });
    loadFacts(f);
    const sel = detail.querySelector('.mv-file select');
    if (sel) sel.addEventListener('change', () => { version = Number(sel.value) || 0; const nv = f.versions[version]; if (nv) { pickAid = defaultAudio(nv); pickSid = defaultSub(nv); } renderDetail(); });
    const aSel = detail.querySelector('.mv-aid'); if (aSel) aSel.addEventListener('change', () => { pickAid = Number(aSel.value) || 1; });
    const sSel = detail.querySelector('.mv-sid'); if (sSel) sSel.addEventListener('change', () => { pickSid = sSel.value === 'no' ? 'no' : (Number(sSel.value) || 'no'); });
    const fSel = detail.querySelector('.mv-from'); if (fSel) fSel.addEventListener('change', () => { pickFrom = fSel.value; });
    detail.querySelectorAll('.mv-play').forEach((b) => b.addEventListener('click', () => play(b.dataset.mode)));
    detail.querySelector('.mv-stop').addEventListener('click', stop);
    refresh();
  }

  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify(body || {}) }).then((r) => r.json());

  async function play(mode) {
    const v = current && current.versions[version];
    if (!v) return;
    playErr = '';
    const live = detail.querySelector('.mv-live');
    live.innerHTML = '<p>Starting… (the first few seconds can be slow while it fills its buffer)</p>';
    launching = Date.now(); showLaunch(current, 'Getting ready…');
    try { onBeforePlay && onBeforePlay(); } catch { /* music may not be playing */ }
    try {
      const canResume = current.resumeAt >= 60 && (!current.duration || current.resumeAt < current.duration * 0.95);
      const r = await post('/video/play', {
        partKey: v.partKey, title: `${current.title}${current.year ? ` (${current.year})` : ''}`, mode, fps: v.fps,
        diag: (() => { try { return localStorage.getItem('player.diag') || 'full'; } catch { return 'full'; } })(),
        start: canResume && pickFrom === 'resume' ? current.resumeAt : 0,
        aid: v.audio.length ? pickAid : 0, sid: pickSid, ratingKey: current.id, duration: current.duration, ...soundChoice(), crop: cropValue(detail),
      });
      if (!r.ok) { hideLaunch(); playErr = `Couldn't start: ${r.error || 'unknown problem'}`; live.innerHTML = `<p class="mv-err">${esc(playErr)}</p>`; }
    } catch (err) {
      hideLaunch(); playErr = `Couldn't reach the helper: ${err.message}`; live.innerHTML = `<p class="mv-err">${esc(playErr)}</p>`;
    }
    refresh();
  }

  async function stop() { try { await post('/video/stop'); } catch { /* fine */ } refresh(); }

  /* ----- live numbers ----- */
  const n = (x, d = 0) => (x == null || Number.isNaN(Number(x)) ? '–' : Number(x).toFixed(d));
  function liveHtml(s) {
    if (s.error) return `<p class="mv-err">${esc(s.error)}</p>`;
    const l = s.playing ? s.live : null;
    const rep = null; // no "last playback summary" once a film ends
    const src = l || rep;
    const note = ''; // the refresh-rate notice is no longer shown here
    if (!src) return s.playing ? note + '<p>Starting…</p>' : note;
    const au = src.audio || {};
    const hz = Number(src.displayHz), fps = Number(src.filmFps);
    const match = hz && fps ? Math.abs(hz / fps - Math.round(hz / fps)) < 0.01 : null;
    const bad = Number(src.dropped || 0) + Number(src.decoderDropped || 0);
    const rows = [
      ['Picture', src.video ? `${src.video.w}×${src.video.h} · ${esc(src.video.pixelformat || '')}` : '–'],
      ['Decoding', src.hwdec ? `graphics card (${esc(src.hwdec)})` : 'processor only'],
      ['Film speed', `${n(fps, 3)} fps`],
      ['Screen speed', `${n(hz, 3)} Hz ${match === true ? '· an even match ✓' : match === false ? '· not an even match (smoothing is doing the work)' : ''}`],
      ['Timing', esc(src.sync || '–')],
      ['Dropped frames', src.droppedSince == null
        ? `${bad} so far (counting properly after the first 15 s)`
        : `${bad} in total · ${src.droppedSince} after the first 15 s ${src.droppedSince > 2 ? '✗' : '✓'}`],
      ['Late frames', n(src.delayed)],
      ['Sound in', `${esc(au.codec || '–')} ${esc(au.in || '')}`],
      ['Sound out', au.outFormat ? `${au.passthrough ? 'untouched (passthrough) ✓' : 'decoded by the player'} · ${esc(au.outFormat)}${au.outRate ? ` ${n(au.outRate)} Hz` : ''}` : '–'],
    ];
    const head = rep ? '<p><b>Last playback summary</b></p>' : `<p><b>Now playing</b> ${n(src.pos / 60)} / ${n(src.duration / 60)} min${src.buffering ? ' · buffering…' : ''}</p>`;
    return note + head + '<dl>' + rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') + '</dl>';
  }

  let playErr = '';
  async function refresh() {
    if (!current) return;
    let s;
    try { s = await (await fetch('/video/status')).json(); } catch { return; }
    if (launching) {
      const up = s.playing && s.live && Number(s.live.pos) > 0.5;
      if (s.error || Date.now() - launching > 45000) hideLaunch();
      else if (up) setTimeout(hideLaunch, 500);   // the film's window is on top by now
      else showLaunch(current, s.playing ? 'Opening the film…' : (s.display || 'Matching your screen to the film…'));
    }
    const live = detail.querySelector('.mv-live');
    if (!live) return;
    live.innerHTML = (!s.playing && !s.error && playErr) ? `<p class="mv-err">${esc(playErr)}</p>` : liveHtml(s);
    detail.querySelector('.mv-stop').hidden = !s.playing;
    detail.querySelectorAll('.mv-play').forEach((b) => { b.disabled = !!s.playing || !s.available; });
    lockPassthrough(detail);
    if (!s.available) live.innerHTML = '<p class="mv-err">mpv was not found. Check "mpvPath" in config.json.</p>';
  }
  function startPolling() { stopPolling(); poll = setInterval(refresh, 1000); }
  function stopPolling() { clearInterval(poll); poll = null; }

  return {
    show() { syncTile(); load(); drawDeck(); banner.measure(); if (current) startPolling(); requestAnimationFrame(() => pager.redrawIfNeeded()); },
    // Open one film's page (used by Home). `back` runs when the person leaves the page with Back.
    async openFilm(id, back) {
      returnTo = back || null;
      await load();
      if (!films || !films.some((x) => x.id === id)) { returnTo = null; if (back) back(); return; }
      open(id);
    },
    hide() { stopPolling(); hideLaunch(); },
    reset() { cols.forget(); cols.hide(); colLib = ''; hideLaunch(); banner.reset(); banner.hidden = false; pointed = null; films = null; current = null; stopPolling(); grid.innerHTML = ""; deckRow.innerHTML = ""; deckBox.hidden = true; deckOn = false; deckItems = []; deckCols = 0; detail.hidden = true; grid.hidden = false; $(".mv-head").hidden = false; msg.hidden = false; msg.textContent = ""; $(".mv-libs").style.display = ""; $(".mv-libs").hidden = true; $(".mv-res").style.display = ""; $(".mv-res").hidden = true; res = "all"; hdr = "all"; $(".mv-bar").style.display = ""; $(".mv-bar").hidden = true; enriching = false; },
  };
}
