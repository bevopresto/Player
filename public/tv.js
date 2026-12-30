import { cropHtml, wireCrop, cropValue } from './crop.js';
import { castHtml, wireCast } from './castrow.js';
import { createPager, getLayout } from './pagedgrid.js';
import { ripple, fling } from './motion.js';
import { certHtml, scoresHtml } from './filmmeta.js';
import { createTheme } from './theme.js';
// The TV pages.
//
//   1. A grid of your shows (find, sort, tile size, like the Movies page).
//   2. A show's own page: banner, poster, blurb, a one-click "play next" button, and under that every episode in a
//      single sideways-scrolling row, grouped by season (season buttons jump along it).
//   3. Click an episode and its details sit under the row: picture and sound, and the same Play buttons as a film.
// Playing hands the episode to mpv (the same player the films use), and Plex is told how far you got.

import { soundHtml, wireSound, soundChoice, lockPassthrough } from './soundto.js';
import { openEditor } from './editor.js';
import { openTmmBulk } from './tmmbulk.js';
import { createBanner } from './banner.js';
import { deckCount } from './deck.js';
import { pictureBadges, soundBadges, audioName, chan, defaultAudio, defaultSub, subName, hms, gb } from './movies.js';

const SORTS = {
  title: { label: 'Title', dir: 1 },
  added: { label: 'Recently added', dir: -1 },
  played: { label: 'Recently watched', dir: -1 },
  year: { label: 'Year', dir: -1 },
};
const mins = (sec) => {
  sec = Math.max(0, Math.round(sec / 60));
  return sec >= 60 ? `${Math.floor(sec / 60)} hr ${sec % 60 ? `${sec % 60} min` : ''}`.trim() : `${sec} min`;
};
const isPartial = (e) => e.resumeAt > 0 && (!e.duration || e.resumeAt < e.duration * 0.95);
const seasonName = (n) => (n === 0 ? 'Specials' : `Season ${n}`);
const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';

// Which episode the "play next" button should start: one part-way through, else the one after the last you finished, else the first.
export function nextUp(eps) {
  if (!eps.length) return null;
  const main = eps.filter((e) => e.season > 0);
  const order = main.length ? main : eps;
  const partial = order.filter(isPartial).sort((a, b) => b.lastViewed - a.lastViewed)[0];
  if (partial) return { ep: partial, why: 'resume' };
  let last = -1;
  order.forEach((e, i) => { if (e.watched) last = i; });
  const next = order.slice(last + 1).find((e) => !e.watched) || order.find((e) => !e.watched);
  if (next) return { ep: next, why: last >= 0 ? 'next' : 'start' };
  return { ep: order[0], why: 'again' };
}

export function initTv({ root, esc, getApi, onBeforePlay, onEdited, musicBusy, onPerson }) {
  const theme = createTheme({ busy: () => !!(musicBusy && musicBusy()) });
  root.innerHTML = `
    <div class="mv-head">
      <h1 class="mv-title">TV Shows</h1>
      <input class="mv-find" type="search" placeholder="Find a show" autocomplete="off" spellcheck="false" aria-label="Find a show">
    </div>
    <div class="mv-row">
      <div class="mv-libs" hidden></div>
      <div class="mv-bar" hidden>
        <label class="mv-zoom" title="Tile size"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="8" y="8" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><input type="range" min="120" max="360" step="10" value="170" aria-label="Tile size"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg></label>
        <label class="mv-sort">Sort <select aria-label="Sort shows"></select></label>
        <button type="button" class="mv-dir" aria-label="Reverse the order" title="Reverse the order">↕</button>
        <button type="button" class="mv-dir mv-tmmbtn" title="Bring details from TinyMediaManager into Plex for every show in this library">TinyMediaManager…</button>
      </div>
    </div>
    <p class="mv-msg" role="status"></p>
    <section class="mv-new" hidden><h2 class="mv-sech">Recently added</h2><div class="mv-newrow"></div><h2 class="mv-sech mv-sech2">All shows</h2></section>
    <div class="mv-grid"></div>
    <div class="mv-detail tv-detail" hidden></div>`;
  const $ = (s) => root.querySelector(s);
  const banner = createBanner({ root, esc, getApi });
  root.prepend(banner.el);
  const grid = $('.mv-grid'), deckBox = $('.mv-new'), deckRow = $('.mv-newrow'), msg = $('.mv-msg'), find = $('.mv-find'), detail = $('.tv-detail');
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify(body || {}) }).then((r) => r.json());

  /* ---------- the launch screen (same look as the films') ---------- */
  const launch = document.createElement('div');
  launch.className = 'mv-launch'; launch.setAttribute('aria-live', 'polite');
  launch.innerHTML = '<div class="bg"></div><img alt="" hidden><h3></h3><p></p><button type="button">Cancel</button>';
  document.body.appendChild(launch);
  let launching = 0;
  function showLaunch(thumb, title, text) {
    const img = launch.querySelector('img'), bg = launch.querySelector('.bg');
    const url = thumb ? getApi().posterUrl(thumb, 600) : '';
    img.hidden = !url; if (url) img.src = url; bg.style.backgroundImage = url ? `url("${url}")` : 'none';
    launch.querySelector('h3').textContent = title || '';
    launch.querySelector('p').textContent = text || '';
    launch.classList.add('on');
  }
  function hideLaunch() { launching = 0; launch.classList.remove('on'); }
  launch.querySelector('button').addEventListener('click', () => { hideLaunch(); stop(); });

  /* ---------- the list of shows ---------- */
  let shows = null, libs = [], lib = '', loadP = null, loading = false;
  let sortKey = 'title', sortDown = null;
  try { const k = localStorage.getItem('player.tvSort'); if (SORTS[k]) sortKey = k; } catch { /* default */ }
  let tile = 170;   // shared with the Movies page
  try { tile = Math.min(360, Math.max(120, Number(localStorage.getItem('player.movieTile')) || 170)); } catch { /* default */ }
  const bucket = () => (tile > 280 ? 900 : tile > 200 ? 720 : 480);
  let drawnBucket = 0;

  function load() { if (shows) return Promise.resolve(); if (!loadP) loadP = loadOnce().finally(() => { loadP = null; }); return loadP; }
  async function loadOnce() {
    loading = true; msg.textContent = 'Loading shows…';
    try {
      const api = getApi();
      libs = await api.showSections();
      const lists = await Promise.all(libs.map((s) => api.allShows(s)));
      shows = lists.flat();
    } catch (err) { msg.textContent = `Couldn't load shows: ${err.message}`; loading = false; return; }
    loading = false;
    if (!lib || !libs.some((l) => l.key === lib)) lib = libs[0] ? libs[0].key : '';
    msg.textContent = !libs.length ? 'No TV library found. Plex needs a library of type TV Shows.' : '';
    drawLibs(); drawBar(); draw();
  }
  function drawLibs() {
    const box = $('.mv-libs');
    box.hidden = libs.length < 2;
    if (libs.length < 2) { box.innerHTML = ''; return; }
    box.innerHTML = `<select aria-label="TV library">${libs.map((l) => `<option value="${esc(l.key)}"${l.key === lib ? ' selected' : ''}>${esc(l.title)}</option>`).join('')}</select>`;
    box.querySelector('select').addEventListener('change', (e) => { lib = e.target.value; draw(); });
  }
  function drawBar() {
    $('.mv-bar').hidden = !shows || !shows.length;
    const sel = $('.mv-sort select');
    sel.innerHTML = Object.entries(SORTS).map(([k, s]) => `<option value="${k}"${k === sortKey ? ' selected' : ''}>${s.label}</option>`).join('');
  }
  $('.mv-sort select').addEventListener('change', (e) => { sortKey = e.target.value; sortDown = null; try { localStorage.setItem('player.tvSort', sortKey); } catch { /* fine */ } draw(); });
  $('.mv-tmmbtn').addEventListener('click', () => {
    const here = libs.find((l) => l.key === lib);
    openTmmBulk({ root, esc, api: getApi(), type: 2, noun: 'show', where: here ? here.title : '', items: (shows || []).filter((s) => !lib || s.libKey === lib).map((s) => ({ id: s.id, title: s.title, libKey: s.libKey })),
      onClose: (n) => { if (n) { shows = null; load(); } } });
  });
  $('.mv-dir').addEventListener('click', () => { const cur = sortDown == null ? SORTS[sortKey].dir : sortDown; sortDown = -cur; draw(); });
  find.addEventListener('input', () => draw());
  const zoom = $('.mv-zoom input');
  zoom.value = String(tile);
  zoom.addEventListener('input', () => { tile = Number(zoom.value) || 170; grid.style.setProperty('--mvmin', tile + 'px'); drawDeck(); if (paged()) pager.relayout(); try { localStorage.setItem('player.movieTile', String(tile)); } catch { /* fine */ } });
  zoom.addEventListener('change', () => { if (bucket() !== drawnBucket) draw(); });
  function syncTile() {
    let v = tile;
    try { v = Math.min(360, Math.max(120, Number(localStorage.getItem('player.movieTile')) || tile)); } catch { /* keep */ }
    if (v === tile) return;
    tile = v; zoom.value = String(v);
    grid.style.setProperty('--mvmin', v + 'px');
    if (bucket() !== drawnBucket) draw(); else drawDeck();
  }


  /* ---------- the banner across the top of the list: whichever show you point at ---------- */
  const agoText = (ts) => {
    if (!ts) return '';
    const d = Math.floor((Date.now() / 1000 - ts) / 86400);
    return d < 1 ? 'today' : d === 1 ? 'yesterday' : d < 31 ? `${d} days ago` : d < 365 ? `${Math.round(d / 30)} month${Math.round(d / 30) === 1 ? '' : 's'} ago` : `${Math.round(d / 365)} year${Math.round(d / 365) === 1 ? '' : 's'} ago`;
  };
  function bannerItem(s) {
    const left = Math.max(0, s.episodes - s.watched);
    return {
      key: s.id, art: s.art, thumb: s.thumb, trailer: s.trailer || 'local',   // a trailer file in the show's folder, or Plex's online one
      kicker: s.watched > 0 && left > 0 ? `${left} episode${left === 1 ? '' : 's'} left to watch` : s.added ? `Added ${agoText(s.added)}` : 'TV show',
      title: s.title, meta: [s.year || '', s.seasons ? `${s.seasons} season${s.seasons === 1 ? '' : 's'}` : '', s.rating].filter(Boolean).join('  ·  '),
      summary: s.summary,
    };
  }
  let pointed = null, pointTimer = 0, listed = [];
  function syncBanner(list) {
    listed = list;
    if (pointed && list.some((s) => s.id === pointed)) return;
    pointed = null;
    const newest = [...list].sort((a, b) => (b.lastViewed || b.added || 0) - (a.lastViewed || a.added || 0))[0];
    if (newest) banner.set(bannerItem(newest));
  }
  function point(id) { const s = listed.find((x) => x.id === id); if (s) { pointed = id; banner.set(bannerItem(s)); } }
  for (const g of [grid, deckRow]) g.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const c = e.target.closest('.mv-card');
    if (!c) return;
    clearTimeout(pointTimer);
    pointTimer = setTimeout(() => point(c.dataset.id), 130);
  });
  for (const g of [grid, deckRow]) g.addEventListener('focusin', (e) => { const c = e.target.closest('.mv-card'); if (c) point(c.dataset.id); });

  const cardOf = (s) => {
    const api = getApi();
      const left = Math.max(0, s.episodes - s.watched);
      const badge = s.watched > 0 && left > 0 ? `<span class="tv-new" title="${left} episode${left === 1 ? '' : 's'} left to watch">${left}</span>` : '';
      const sub = [s.year || '', s.seasons ? `${s.seasons} season${s.seasons === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
      return `<button type="button" class="mv-card" data-id="${esc(s.id)}">
        <span class="mv-stage"${s.thumb ? ` style="--cover:url('${esc(api.posterUrl(s.thumb, 240))}')"` : ''}><i class="mv-glow"></i>
        <span class="mv-poster">${s.thumb ? `<img loading="lazy" alt="" src="${esc(api.posterUrl(s.thumb, drawnBucket))}">` : ''}${badge}</span></span>
        <span class="mv-cap"><span class="mv-name" title="${esc(s.title)}">${esc(s.title)}</span><span class="mv-sub">${esc(sub)}</span></span>
      </button>`;
  };
  let deckItems = [], deckOn = false, deckCols = 0, deckBucket = 0;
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
  window.addEventListener('resize', () => { clearTimeout(drawDeck.t); drawDeck.t = setTimeout(drawDeck, 120); });

  function draw() {
    if (!shows) return;
    const api = getApi();
    grid.style.setProperty('--mvmin', tile + 'px');
    drawnBucket = bucket();
    const q = find.value.trim().toLowerCase();
    let list = shows.filter((s) => (!lib || s.libKey === lib) && (!q || s.title.toLowerCase().includes(q)));
    const titleOf = (s) => s.title.replace(/^the\s+/i, '');
    const byTitle = (a, b) => titleOf(a).localeCompare(titleOf(b), undefined, { sensitivity: 'base' });
    const dir = sortDown == null ? SORTS[sortKey].dir : sortDown;
    const key = { added: (s) => s.added, played: (s) => s.lastViewed, year: (s) => s.year }[sortKey];
    list = [...list].sort(key ? (a, b) => (dir * (key(a) - key(b))) || byTitle(a, b) : (a, b) => dir * byTitle(a, b));
    root.classList.toggle('is-paged', paged());
    const same = draw.sig === [lib, q, sortKey, sortDown].join('|');
    if (paged()) { grid.innerHTML = ''; pager.set(list, same); if (!same) ripple(pager.el.querySelector('.pgd-pg')); }
    else { grid.innerHTML = list.map(cardOf).join(''); if (!same) ripple(grid); }
    draw.sig = [lib, q, sortKey, sortDown].join('|');
    deckItems = !q ? [...list].filter((s) => s.added).sort((a, b) => b.added - a.added).slice(0, 14) : [];
    drawDeck();
    syncBanner(list);
    if (shows.length && !list.length) msg.textContent = 'Nothing matches.'; else if (libs.length) msg.textContent = '';
  }
  for (const g of [grid, deckRow]) g.addEventListener('click', (e) => {
    const c = e.target.closest('.mv-card');
    if (c) openShow(c.dataset.id);
  });

  // Settings → Browsing → TV Shows: "Pages" shows the shows page by page, side to side, like Music.
  const paged = () => getLayout('tv') === 'pages';
  const showLetter = (s) => { const ch = String(s.title || '').replace(/^the\s+/i, '').trim().normalize('NFD').charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; };
  const pager = createPager({ cardHtml: (s) => cardOf(s), letterOf: (s) => (sortKey === 'title' ? showLetter(s) : ''), tileMin: () => tile });
  grid.after(pager.el);
  pager.el.addEventListener('click', (e) => { const c = e.target.closest('.mv-card'); if (c) openShow(c.dataset.id); });
  pager.el.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const c = e.target.closest('.mv-card'); if (!c) return;
    clearTimeout(pointTimer); pointTimer = setTimeout(() => point(c.dataset.id), 130);
  });
  window.addEventListener('player:settings', (e) => { if (e.detail && e.detail.key === 'layout' && shows) draw(); });

  /* ---------- the same tilt as the film tiles ---------- */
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

  /* ---------- a show's page ---------- */
  let current = null;       // the show on screen
  let seasons = [], episodes = [];
  let returnTo = null;
  let selId = null;         // the chosen episode's id
  let selEp = null;         // that episode with its full file details
  let selToken = 0;
  const full = new Map();   // episode id -> full details (files, sound tracks, subtitles)
  let version = 0, pickAid = 1, pickSid = 'no', pickFrom = 'resume';
  let poll = null, wasPlaying = false;
  let editor = null;

  function heroHtml(s) {
    const api = getApi();
    const wide = s.art ? api.artUrl(s.art, 1920) : '';
    const soft = !wide && s.thumb ? api.posterUrl(s.thumb, 400) : '';
    const layer = wide ? `<div class="mv-heroart" style="background-image:url('${esc(wide)}')"></div>` : soft ? `<div class="mv-heroart cover" style="background-image:url('${esc(soft)}')"></div>` : '';
    return `<div class="mv-hero" aria-hidden="true">${layer}<div class="mv-heroshade"></div></div>`;
  }
  function setPull() {
    detail.style.setProperty('--mv-pull', '0px');
    const top = detail.getBoundingClientRect().top + window.scrollY;
    detail.style.setProperty('--mv-pull', Math.max(0, Math.round(top)) + 'px');
  }
  window.addEventListener('resize', () => { if (current && !detail.hidden) setPull(); });

  // The banner, Back / Edit, poster and the (empty) places the rest is filled into.
  function renderTop() {
    const s = current, api = getApi();
    const poster = s.thumb
      ? `<span class="mv-stage mv-bigstage" style="--cover:url('${esc(api.posterUrl(s.thumb, 240))}')"><i class="mv-glow"></i><span class="mv-poster"><img alt="" src="${esc(api.posterUrl(s.thumb, 900))}"></span></span>`
      : '<div class="mv-bigposter"></div>';
    detail.innerHTML = `${heroHtml(s)}
      <div class="mv-top"><button type="button" class="btn ghost back mv-back">← ${returnTo ? 'Home' : 'TV Shows'}</button><span class="mv-topr"><button type="button" class="btn ghost back mv-editbtn">${PENCIL} Edit</button></span></div>
      <div class="mv-cols tv-cols">${poster}<div class="mv-info tv-info"></div></div>
      <div class="tv-castbox"></div>
      <section class="tv-eps" aria-label="Episodes">
        <div class="tv-epshead"><h3>Episodes</h3><div class="tv-chips" role="group" aria-label="Jump to a season"></div></div>
        <div class="hm-scroller"><button type="button" class="hm-arrow l" aria-label="Scroll left">‹</button><div class="tv-track"></div><button type="button" class="hm-arrow r" aria-label="Scroll right">›</button></div>
      </section>
      <section class="tv-ep" aria-live="polite"></section>`;
    detail.querySelector('.mv-back').addEventListener('click', close);
    detail.querySelector('.mv-editbtn').addEventListener('click', openEdit);
    detail.querySelectorAll('.hm-arrow').forEach((a) => a.addEventListener('click', () => {
      const t = detail.querySelector('.tv-track');
      t.scrollBy({ left: (a.classList.contains('r') ? 1 : -1) * t.clientWidth * 0.8, behavior: 'smooth' });
    }));
    detail.querySelector('.tv-track').addEventListener('click', (e) => {
      const c = e.target.closest('.tv-tile');
      if (c) selectEp(c.dataset.id, { reveal: true });
    });
    detail.querySelector('.tv-track').addEventListener('scroll', syncChips, { passive: true });
    fling(detail.querySelector('.tv-track'));   // grab and throw the episode row
    detail.querySelector('.tv-chips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-s]');
      if (b) jumpTo(Number(b.dataset.s));
    });
    renderInfo(); renderEpisodes();
  }

  // The Australian classification from TMDB (needs the TMDB key), swapped in when it arrives
  async function loadCert(s) {
    const api = getApi();
    if (s.certAU !== undefined || !api.showFacts) return;
    s.certAU = '';
    let x = null;
    try { x = await api.showFacts(s.id, s.title, s.year); } catch { return; }
    if (!x || !x.certAU) return;
    s.certAU = x.certAU;
    if (current !== s) return;
    const meta = detail.querySelector('.mv-meta'); if (!meta) return;
    const old = meta.querySelector('.mv-cert'); if (old) old.remove();
    meta.insertAdjacentHTML('afterbegin', certHtml(x.certAU)); meta.querySelector('.mv-cert').title = 'Australian classification';
  }

  function renderInfo() {
    const s = current, box = detail.querySelector('.tv-info');
    if (!box) return;
    const nu = nextUp(episodes);
    const meta = [s.year || '', s.seasons ? `${s.seasons} season${s.seasons === 1 ? '' : 's'}` : '', s.episodes ? `${s.episodes} episodes` : '', (s.genres || []).slice(0, 3).join(' · '), s.network || ''].filter(Boolean);
    let label = '', sub = '';
    if (nu) {
      const e = nu.ep, tag = `${e.season === 0 ? 'Special' : 'S' + e.season} · E${e.number}`;
      if (nu.why === 'resume') { label = `▶ Resume ${tag}`; sub = `${e.title} · at ${hms(e.resumeAt)}`; }
      else if (nu.why === 'next') { label = `▶ Play next · ${tag}`; sub = e.title; }
      else if (nu.why === 'start') { label = `▶ Start watching · ${tag}`; sub = e.title; }
      else { label = `▶ Watch again · ${tag}`; sub = e.title; }
    }
    box.innerHTML = `
      <h2>${esc(s.title)}</h2>
      <p class="mv-meta">${certHtml(s.certAU || s.rating)}${meta.map((x, i) => `<span${s.network && i === meta.length - 1 ? ' class="mv-net"' : ''}>${esc(x)}</span>`).join('')}</p>
      ${scoresHtml(s.scores)}
      <p class="mv-dim mv-summary">${esc(s.summary)}</p>
      <div class="mv-actions">${label ? `<button type="button" class="btn primary tv-next" title="${esc(sub)}">${esc(label)}</button>` : ''}</div>
      ${sub ? `<p class="mv-fine tv-nextsub">${esc(sub)}</p>` : ''}`;
    // the cast runs the full width of the page, lined up with the episodes below
    const cb = detail.querySelector('.tv-castbox');
    if (cb) { cb.innerHTML = castHtml(s.cast, esc, getApi()); wireCast(cb, s.cast || [], onPerson); }
    const nb = box.querySelector('.tv-next');
    if (nb) nb.addEventListener('click', async () => {
      nb.disabled = true;
      try { await selectEp(nu.ep.id, { reveal: false }); if (selEp && selEp.id === nu.ep.id) play('passthrough'); } finally { nb.disabled = false; }
    });
  }

  // The season buttons and the sideways row of episodes, grouped by season.
  function groups() {
    const by = new Map();
    for (const e of episodes) { if (!by.has(e.season)) by.set(e.season, []); by.get(e.season).push(e); }
    return [...by.entries()].sort((a, b) => a[0] - b[0]);
  }
  // A tick that draws itself on with a little pop when an episode becomes watched while you're on its show.
  let seenShow = null, seenBefore = null;
  function renderEpisodes() {
    const track = detail.querySelector('.tv-track'), chips = detail.querySelector('.tv-chips');
    if (!track) return;
    const nowSeen = new Set(episodes.filter((e) => e.watched).map((e) => e.id));
    const fresh = current && seenShow === current.id && seenBefore ? [...nowSeen].filter((id) => !seenBefore.has(id)) : [];
    if (episodes.length) { seenShow = current && current.id; seenBefore = nowSeen; }
    requestAnimationFrame(() => { for (const id of fresh) { const tk = track.querySelector(`.mv-card[data-id="${CSS.escape(id)}"] .tv-tick`); if (tk) tk.classList.add('just'); } });
    const keepLeft = track.scrollLeft;
    const api = getApi();
    if (!episodes.length) { chips.innerHTML = ''; track.innerHTML = `<p class="hm-note">${episodesLoaded ? 'Plex has no episodes for this show.' : 'Loading episodes…'}</p>`; return; }
    const gs = groups();
    chips.innerHTML = gs.map(([n, list]) => `<button type="button" class="tv-chip" data-s="${n}">${seasonName(n)}</button>`).join('');
    const up = current && current.id ? nextUp(episodes) : null, upId = up && up.ep && up.why !== 'again' ? up.ep.id : '';
    track.innerHTML = gs.map(([n, list]) => {
      const seen = list.filter((e) => e.watched).length;
      const tiles = list.map((e) => {
        const prog = isPartial(e) && e.duration ? `<span class="hm-prog"><i style="width:${Math.min(100, (e.resumeAt / e.duration) * 100).toFixed(1)}%"></i></span>` : '';
        const sub = isPartial(e) ? `${mins(e.duration - e.resumeAt)} left` : e.duration ? mins(e.duration) : '';
        const img = e.still ? api.artUrl(e.still, 640) : '';
        return `<button type="button" class="mv-card hm-card hm-wide tv-tile${e.id === selId ? ' is-sel' : ''}${e.watched ? ' seen' : ''}${e.id === upId ? ' is-up' : ''}" data-id="${esc(e.id)}">
          <span class="mv-stage"${img ? ` style="--cover:url('${esc(img)}')"` : ''}><i class="mv-glow"></i><span class="mv-poster">${img ? `<img loading="lazy" alt="" src="${esc(img)}">` : ''}${prog}${e.watched ? `<span class="tv-tick" title="Watched">${TICK}</span>` : ''}</span></span>
          <span class="mv-cap"><span class="mv-name" title="${esc(e.title)}">${e.number ? e.number + '. ' : ''}${esc(e.title)}</span><span class="mv-sub">${esc(sub)}</span></span>
        </button>`;
      }).join('');
      return `<div class="tv-season" data-s="${n}"><h4><b>${seasonName(n)}</b><span>${list.length} episode${list.length === 1 ? '' : 's'}${seen ? ` · ${seen} watched` : ''}</span></h4><div class="tv-eps-row">${tiles}</div></div>`;
    }).join('');
    // a little empty room after the last season, so any season can be scrolled right up to the left edge
    const pad = document.createElement('div'); pad.className = 'tv-pad'; track.appendChild(pad);
    const allG = track.querySelectorAll('.tv-season'), lastG = allG[allG.length - 1];
    pad.style.flex = `0 0 ${Math.max(0, track.clientWidth - (lastG ? lastG.offsetWidth : 0) - 24)}px`;
    track.scrollLeft = keepLeft;
    syncChips();
  }
  function syncChips() {
    const track = detail.querySelector('.tv-track');
    if (!track) return;
    let active = null;
    for (const g of track.querySelectorAll('.tv-season')) if (g.offsetLeft - track.offsetLeft <= track.scrollLeft + 60) active = g.dataset.s;
    detail.querySelectorAll('.tv-chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.s === active)));
  }
  function jumpTo(n) {
    const track = detail.querySelector('.tv-track');
    const g = track && track.querySelector(`.tv-season[data-s="${n}"]`);
    if (g) track.scrollTo({ left: Math.max(0, g.offsetLeft - track.offsetLeft - 4), behavior: calm ? 'auto' : 'smooth' });
  }
  function scrollToEp(id, smooth) {
    const track = detail.querySelector('.tv-track');
    const t = track && track.querySelector(`.tv-tile[data-id="${CSS.escape(id)}"]`);
    if (!t) return;
    const g = t.closest('.tv-season');
    // bring the season's label into view too: start at the season's left edge unless the episode is far along it
    const gl = g.offsetLeft - track.offsetLeft - 4, tl = t.offsetLeft - track.offsetLeft - 12;
    const left = tl - gl > track.clientWidth * 0.6 ? tl - track.clientWidth * 0.3 : gl; // an episode far along a long season is brought nearer the middle
    track.scrollTo({ left: Math.max(0, left), behavior: smooth && !calm ? 'smooth' : 'auto' });
  }

  /* ---------- the chosen episode ---------- */
  async function ensureFull(id) {
    if (full.has(id)) return full.get(id);
    let e = null;
    try { e = await getApi().episode(id); } catch { /* the list's data will do */ }
    if (!e) e = episodes.find((x) => x.id === id) || null;
    if (e) full.set(id, e);
    return e;
  }
  async function selectEp(id, { reveal } = {}) {
    const base = episodes.find((x) => x.id === id);
    if (!base) return;
    const token = ++selToken;
    selId = id;
    detail.querySelectorAll('.tv-tile').forEach((t) => t.classList.toggle('is-sel', t.dataset.id === id));
    const box = detail.querySelector('.tv-ep');
    box.innerHTML = `<div class="tv-epcard"><p class="hm-note">Loading ${esc(base.title)}…</p></div>`;
    if (reveal) box.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'nearest' });
    const e = await ensureFull(id);
    if (token !== selToken || !e) return;
    // resume point and watched state always come from the list (it is refreshed after each viewing)
    selEp = Object.assign({}, e, { resumeAt: base.resumeAt, watched: base.watched, lastViewed: base.lastViewed });
    version = 0; pickFrom = 'resume';
    const v = selEp.versions[0];
    if (v) { pickAid = defaultAudio(v); pickSid = defaultSub(v); }
    renderEp();
  }
  function renderEp() {
    const e = selEp, box = detail.querySelector('.tv-ep');
    if (!e || !box) return;
    const api = getApi(), v = e.versions[version];
    const img = e.still ? api.artUrl(e.still, 900) : '';
    const prog = isPartial(e) && e.duration ? `<span class="hm-prog"><i style="width:${Math.min(100, (e.resumeAt / e.duration) * 100).toFixed(1)}%"></i></span>` : '';
    const aired = e.aired ? new Date(e.aired + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const state = isPartial(e) ? `${mins(e.duration - e.resumeAt)} left` : e.watched ? 'Watched' : '';
    const meta = [aired && `Aired ${aired}`, e.duration && mins(e.duration), state].filter(Boolean).join(' · ');
    let body = '';
    if (!v) body = '<p>Plex has no playable file for this episode.</p>';
    else {
      const fine = [v.codec && v.codec.toUpperCase(), v.fps && `${v.fps} fps`, v.bitrate && `${(v.bitrate / 1000).toFixed(0)} Mbps`, v.size && gb(v.size)].filter(Boolean).join(' · ');
      const audioOpts = v.audio.map((a) => `<option value="${a.n}"${a.n === pickAid ? ' selected' : ''}>${esc(`${audioName(a)} ${chan(a.channels)}${a.language ? ` · ${a.language}` : ''}`)}</option>`).join('');
      const subOpts = `<option value="no"${pickSid === 'no' ? ' selected' : ''}>Off</option>` + (v.subs || []).map((t) => `<option value="${t.n}"${t.n === pickSid ? ' selected' : ''}>${esc(subName(t))}</option>`).join('');
      const canResume = e.resumeAt >= 60 && (!e.duration || e.resumeAt < e.duration * 0.95);
      const file = e.versions.length > 1 ? `<label class="mv-pick mv-file">File <select class="tv-file">${e.versions.map((x, i) => `<option value="${i}"${i === version ? ' selected' : ''}>${esc(`${x.height >= 2000 ? '4K' : x.height + 'p'} · ${(x.bitrate / 1000).toFixed(0)} Mbps · ${gb(x.size)}`)}</option>`).join('')}</select></label>` : '';
      body = `
        <div class="mv-icons">${pictureBadges(v)}${soundBadges(v)}</div>
        <p class="mv-fine">${esc(fine)}</p>
        ${file}
        <label class="mv-pick">Sound track <select class="mv-aid">${audioOpts || '<option value="1">No sound track found</option>'}</select></label>
        <label class="mv-pick">Subtitles <select class="mv-sid">${subOpts}</select></label>
        ${canResume ? `<label class="mv-pick">Start <select class="mv-from"><option value="resume"${pickFrom === 'resume' ? ' selected' : ''}>Resume at ${hms(e.resumeAt)}</option><option value="start"${pickFrom === 'start' ? ' selected' : ''}>From the beginning</option></select></label>` : ''}
        ${soundHtml()}
          ${cropHtml()}
        <div class="mv-actions">
          <button type="button" class="btn primary mv-play" data-mode="passthrough">▶ Play · HD sound untouched</button>
          <button type="button" class="btn ghost mv-play" data-mode="decoded">▶ Play · sound decoded</button>
          <button type="button" class="btn ghost mv-stop" hidden>■ Stop</button>
        </div>
        <div class="mv-live" aria-live="off"></div>`;
    }
    box.innerHTML = `<div class="tv-epcard">
      <div class="tv-epimg">${img ? `<img alt="" src="${esc(img)}">` : ''}${prog}</div>
      <div class="mv-info tv-epinfo">
        <p class="hm-kicker">${seasonName(e.season)} · Episode ${e.number}</p>
        <h3>${esc(e.title)}</h3>
        <p class="mv-dim">${esc(meta)}</p>
        ${e.summary ? `<p class="mv-dim mv-summary tv-epsum">${esc(e.summary)}</p>` : ''}
        ${body}
      </div></div>`;
    if (!v) return;
    const q = (s) => box.querySelector(s);
    wireSound(box, esc); wireCrop(box, e.id);
    const fSel = q('.tv-file'); if (fSel) fSel.addEventListener('change', () => { version = Number(fSel.value) || 0; const nv = e.versions[version]; if (nv) { pickAid = defaultAudio(nv); pickSid = defaultSub(nv); } renderEp(); });
    const aSel = q('.mv-aid'); aSel.addEventListener('change', () => { pickAid = Number(aSel.value) || 1; });
    const sSel = q('.mv-sid'); sSel.addEventListener('change', () => { pickSid = sSel.value === 'no' ? 'no' : (Number(sSel.value) || 'no'); });
    const rSel = q('.mv-from'); if (rSel) rSel.addEventListener('change', () => { pickFrom = rSel.value; });
    box.querySelectorAll('.mv-play').forEach((b) => b.addEventListener('click', () => play(b.dataset.mode)));
    q('.mv-stop').addEventListener('click', stop);
    refresh();
  }

  /* ---------- playing ---------- */
  let playErr = '';
  async function play(mode) {
    playErr = '';
    const e = selEp, v = e && e.versions[version];
    if (!v || !current) return;
    const box = detail.querySelector('.tv-ep');
    const live = box.querySelector('.mv-live');
    const title = `${current.title} · ${e.season === 0 ? 'Special' : 'S' + e.season} E${e.number} · ${e.title}`;
    if (live) live.innerHTML = '<p>Starting… (the first few seconds can be slow while it fills its buffer)</p>';
    launching = Date.now(); showLaunch(current.thumb, `${current.title}`, 'Getting ready…');
    theme.stop(300);
    try { onBeforePlay && onBeforePlay(); } catch { /* music may not be playing */ }
    try {
      const canResume = e.resumeAt >= 60 && (!e.duration || e.resumeAt < e.duration * 0.95);
      const r = await post('/video/play', {
        partKey: v.partKey, title, mode, fps: v.fps, diag: (() => { try { return localStorage.getItem('player.diag') || 'full'; } catch { return 'full'; } })(),
        start: canResume && pickFrom === 'resume' ? e.resumeAt : 0,
        aid: v.audio.length ? pickAid : 0, sid: pickSid, ratingKey: e.id, kind: 'episode', duration: e.duration, ...soundChoice(), crop: cropValue(box),
      });
      if (!r.ok) { hideLaunch(); playErr = `Couldn't start: ${r.error || 'unknown problem'}`; if (live) live.innerHTML = `<p class="mv-err">${esc(playErr)}</p>`; }
    } catch (err) {
      hideLaunch(); playErr = `Couldn't reach the helper: ${err.message}`; if (live) live.innerHTML = `<p class="mv-err">${esc(playErr)}</p>`;
    }
    refresh();
  }
  async function stop() { try { await post('/video/stop'); } catch { /* fine */ } refresh(); }
  const n1 = (x) => (x == null || Number.isNaN(Number(x)) ? '–' : Number(x).toFixed(0));
  async function refresh() {
    if (!current || detail.hidden) return;
    let s;
    try { s = await (await fetch('/video/status')).json(); } catch { return; }
    if (launching) {
      const up = s.playing && s.live && Number(s.live.pos) > 0.5;
      if (s.error || Date.now() - launching > 45000) hideLaunch();
      else if (up) setTimeout(hideLaunch, 500);
      else showLaunch(current.thumb, current.title, s.playing ? 'Opening the episode…' : (s.display || 'Matching your screen to the picture…'));
    }
    const box = detail.querySelector('.tv-ep');
    const live = box && box.querySelector('.mv-live');
    if (live) {
      if (s.error) live.innerHTML = `<p class="mv-err">${esc(s.error)}</p>`;
      else if (s.playing) live.innerHTML = s.live ? `<p><b>Now playing</b> ${n1(s.live.pos / 60)} / ${n1(s.live.duration / 60)} min${s.live.buffering ? ' · buffering…' : ''}</p>` : '<p>Starting…</p>';
      else live.innerHTML = playErr ? `<p class="mv-err">${esc(playErr)}</p>` : '';
      const st = box.querySelector('.mv-stop'); if (st) st.hidden = !s.playing;
      box.querySelectorAll('.mv-play').forEach((b) => { b.disabled = !!s.playing || !s.available; });
      lockPassthrough(box);
      if (!s.available) live.innerHTML = '<p class="mv-err">mpv was not found. Check "mpvPath" in config.json.</p>';
    }
    // when a viewing ends, re-read the episodes so progress bars and ticks are right
    if (wasPlaying && !s.playing) setTimeout(reloadEpisodes, 1500);
    wasPlaying = !!s.playing;
  }
  function startPolling() { stopPolling(); poll = setInterval(refresh, 1000); }
  function stopPolling() { clearInterval(poll); poll = null; }
  let episodesLoaded = false;
  async function reloadEpisodes() {
    if (!current) return;
    const id = current.id;
    try {
      const list = await getApi().showEpisodes(id);
      if (!current || current.id !== id) return;
      episodes = list; full.clear();
      renderEpisodes(); renderInfo();
      if (selId) { const e = episodes.find((x) => x.id === selId); if (e && selEp) { Object.assign(selEp, { resumeAt: e.resumeAt, watched: e.watched, lastViewed: e.lastViewed }); renderEp(); } }
      if (onEdited) onEdited(); // Home's rows are out of date now
    } catch { /* leave what is on screen */ }
  }

  /* ---------- opening and closing a show ---------- */
  let listY = 0;
  async function openShow(id, episodeId) {
    await load();
    if (!shows) return;
    let s = shows.find((x) => x.id === id);
    if (!s) { try { s = await getApi().show(id); } catch { s = null; } if (s) shows.push(s); }
    if (!s) { const back = returnTo; returnTo = null; if (back) back(); return; }
    if (detail.hidden) listY = window.scrollY;   // where you were in the list, so Back can return there
    current = s; seasons = []; episodes = []; episodesLoaded = false; full.clear(); selId = null; selEp = null; selToken++;
    renderTop();
    detail.hidden = false;
    banner.hidden = true;
    grid.hidden = true; deckBox.hidden = true; $('.mv-head').hidden = true; msg.hidden = true; $('.mv-row').style.display = 'none';
    setPull();
    window.scrollTo(0, 0);
    startPolling();
    const api = getApi();
    const [info, ss, eps] = await Promise.allSettled([api.show(id), api.showSeasons(id), api.showEpisodes(id)]);
    if (!current || current.id !== id) return;
    if (info.status === 'fulfilled' && info.value) { const v = info.value; Object.assign(s, { cast: v.cast || s.cast || [], theme: v.theme || s.theme || '', summary: v.summary || s.summary, art: v.art || s.art, thumb: v.thumb || s.thumb, genres: v.genres, rating: v.rating, studio: v.studio, network: v.network, libKey: s.libKey || v.libKey, episodes: v.episodes, seasons: v.seasons, watched: v.watched, scores: v.scores || [] }); }
    loadCert(s);
    seasons = ss.status === 'fulfilled' ? ss.value : [];
    episodes = eps.status === 'fulfilled' ? eps.value : [];
    episodesLoaded = true;
    if (s.theme) theme.play('/plex' + s.theme);
    renderTop(); setPull();          // redraw with the full details (the banner picture is the same, so it doesn't flicker)
    const pick = (episodeId && episodes.find((x) => x.id === episodeId)) || (nextUp(episodes) || {}).ep;
    if (pick) {
      selId = pick.id;
      detail.querySelectorAll('.tv-tile').forEach((t) => t.classList.toggle('is-sel', t.dataset.id === selId));
      requestAnimationFrame(() => scrollToEp(selId, false));
      await selectEp(selId, { reveal: false });
    }
  }
  function close() {
    theme.stop();
    closeEdit();
    const back = returnTo; returnTo = null;
    detail.hidden = true;
    banner.hidden = false;
    grid.hidden = false; deckBox.hidden = !deckOn; $('.mv-head').hidden = false; msg.hidden = false; $('.mv-row').style.display = '';
    current = null; selEp = null; selId = null;
    stopPolling();
    draw();
    if (!back) { const y = listY; requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y))); }
    if (back) back();
  }

  /* ---------- Edit (the same window the films use) ---------- */
  function closeEdit() { if (editor) editor.close(); }
  async function refreshShow() {
    const s = current; if (!s) return;
    const v = await getApi().show(s.id);
    if (v) Object.assign(s, { title: v.title, year: v.year, summary: v.summary, thumb: v.thumb, art: v.art });
    renderTop(); setPull(); renderEp();
  }
  function openEdit() {
    if (!current || editor) return;
    editor = openEditor({
      root, esc, api: getApi(), getItem: () => current, type: 2, noun: 'show', refresh: refreshShow,
      onClose: (changed) => { editor = null; if (changed) { if (onEdited) onEdited(); } },
    });
  }

  return {
    show() {
      if (current) { returnTo = null; close(); } // coming in from the menu always starts at the list of shows
      syncTile(); load(); drawDeck(); banner.measure();
      requestAnimationFrame(() => pager.redrawIfNeeded());
    },
    // Open one show's page (used by Home). `back` runs when the person leaves with Back.
    async openShow(id, episodeId, back) { returnTo = back || null; await openShow(id, episodeId); },
    hide() { theme.stop(400); stopPolling(); hideLaunch(); },
    reset() { theme.stop(200); hideLaunch(); stopPolling(); closeEdit(); banner.reset(); banner.hidden = false; pointed = null; shows = null; current = null; selEp = null; grid.innerHTML = ''; deckRow.innerHTML = ''; deckBox.hidden = true; deckOn = false; deckItems = []; deckCols = 0; detail.hidden = true; grid.hidden = false; $('.mv-head').hidden = false; msg.hidden = false; $('.mv-row').style.display = ''; msg.textContent = ''; },
  };
}
