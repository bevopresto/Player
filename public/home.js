// The Home page.
//
// A full-width banner that shows the art of whichever item you point at, then four rows:
//   1. Continue watching: films and TV episodes you have played, anything part-way through first
//   2. New movies, by the date they were added
//   3. New TV shows (a show with a new episode or season)
//   4. New music, by the date it was added
// Pointing at (or tabbing to) any tile puts it in the banner. Clicking opens it.
import { pictureBadges } from './movies.js';


const ROWS = [
  { id: 'continue', title: 'Continue watching', empty: 'Nothing played yet. Start a film and it will appear here.' },
  { id: 'movies', title: 'New movies', see: 'movies', empty: 'No films found.' },
  { id: 'tv', title: 'New TV shows', see: 'tv', empty: '' },
  { id: 'music', title: 'New music', see: 'albums', empty: 'Albums are still loading…' },
];

const runtime = (sec) => {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};
const hmsText = (sec) => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; };
function ago(unix) {
  if (!unix) return '';
  const d = Math.floor((Date.now() / 1000 - unix) / 86400);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  if (d < 700) return `${Math.round(d / 30)} months ago`;
  return `${Math.round(d / 365)} years ago`;
}

import { trimBars } from './letterbox.js';
export function initHome({ root, esc, getApi, getAlbums, onOpenFilm, onOpenAlbum, onOpenShow, onSee, onMarked }) {
  root.innerHTML = `
    <div class="hm-hero">
      <div class="hm-art a"></div><div class="hm-art b"></div>
      <div class="hm-shade"></div>
      <div class="hm-side" aria-hidden="true"></div>
      <div class="hm-copy"></div>
    </div>
    ${ROWS.map((r) => `
    <section class="hm-row" data-row="${r.id}" aria-label="${esc(r.title)}">
      <header><h2>${esc(r.title)}</h2>${r.see ? `<button type="button" class="hm-see" data-see="${r.see}">See all <span aria-hidden="true">→</span></button>` : ''}</header>
      <div class="hm-scroller">
        <button type="button" class="hm-arrow l" aria-label="Scroll left" tabindex="-1">‹</button>
        <div class="hm-track"></div>
        <button type="button" class="hm-arrow r" aria-label="Scroll right" tabindex="-1">›</button>
      </div>
    </section>`).join('')}`;
  const $ = (s) => root.querySelector(s);
  const $$ = (s) => [...root.querySelectorAll(s)];

  const data = {};          // row id -> items | null (failed) | undefined (still loading)
  const items = new Map();  // card key -> item
  // Items taken off "Continue watching": id -> when. They come back only if watched again later.
  let dismissed = {};
  try { dismissed = JSON.parse(localStorage.getItem('player.homeDismissed') || '{}') || {}; } catch { dismissed = {}; }
  const isDismissed = (it) => dismissed[it.id] != null && it.lastViewed <= dismissed[it.id] + 60;
  const saveDismissed = () => {
    const keep = Date.now() / 1000 - 90 * 86400;            // forget old entries
    for (const k of Object.keys(dismissed)) if (dismissed[k] < keep) delete dismissed[k];
    try { localStorage.setItem('player.homeDismissed', JSON.stringify(dismissed)); } catch { /* fine */ }
  };
  let selected = null;
  let stamp = 0;
  let layer = 0;            // which of the two banner picture layers is showing
  let hoverTimer = 0;
  let auto = true;          // true until the person points at something: the banner then follows the most important row

  /* ---------- picture URLs ---------- */
  function wideSrc(it, w) {
    const api = getApi();
    if (it.kind === 'episode') return api.artUrl(it.still || it.art, w);
    if (it.art) return api.artUrl(it.art, w);
    return it.thumb ? api.posterUrl(it.thumb, w / 2) : '';
  }
  function tallSrc(it, w) {
    const api = getApi();
    const t = it.kind === 'episode' ? it.poster : it.thumb;
    return t ? api.posterUrl(t, w) : '';
  }
  const coverSrc = (it, w) => (it.cover ? getApi().coverUrl(it.cover, w) : '');

  /* ---------- the banner ---------- */
  function heroPicture(it) {
    if (it.kind === 'album') return { url: coverSrc(it, 900), album: true };
    return { url: wideSrc(it, 1920) || tallSrc(it, 900), album: false };
  }
  function kicker(it) {
    if (it.row === 'continue') return it.partial ? 'Continue watching' : 'Watched ' + ago(it.lastViewed);
    if (it.kind === 'album') return 'New in music · added ' + ago(it.added);
    if (it.kind === 'show') return 'TV · new';
    return 'New movie · added ' + ago(it.added);
  }
  function heroHtml(it) {
    const left = it.duration && it.resumeAt ? it.duration - it.resumeAt : 0;
    let title = it.title, meta = '';
    if (it.kind === 'movie') meta = [it.year || '', it.edition || '', it.duration ? runtime(it.duration) : ''].filter(Boolean).join('  ·  ');
    if (it.kind === 'episode') { title = it.show || it.title; meta = `S${it.season} · E${it.episode}  ·  ${it.title}`; }
    if (it.kind === 'show') meta = [it.year || '', it.seasons ? `${it.seasons} season${it.seasons === 1 ? '' : 's'}` : ''].filter(Boolean).join('  ·  ');
    if (it.kind === 'album') meta = [it.artist, it.year || ''].filter(Boolean).join('  ·  ');
    const bar = it.partial && it.duration ? `<div class="hm-prog big" title="${esc(hmsText(it.resumeAt))} in"><i style="width:${Math.min(100, (it.resumeAt / it.duration) * 100).toFixed(1)}%"></i></div><p class="hm-left">${esc(runtime(left))} left</p>` : '';
    let act = '';
    if (it.kind === 'movie') act = `<button type="button" class="btn primary hm-go">${it.partial ? '▶ Continue' : 'View film'}</button>`;
    else if (it.kind === 'album') act = '<button type="button" class="btn primary hm-go">View album</button>';
    else if (it.kind === 'episode') act = `<button type="button" class="btn primary hm-go">${it.partial ? '▶ Continue' : 'View episode'}</button>`;
    else act = '<button type="button" class="btn primary hm-go">View show</button>';
    if (it.row === 'continue') act += `<button type="button" class="btn ghost hm-mark">${it.partial ? 'Mark as watched' : 'Remove from list'}</button>`;
    const summary = it.kind === 'album' ? '' : (it.summary || '');
    return `<p class="hm-kicker">${esc(kicker(it))}</p><h1>${esc(title)}</h1>${meta ? `<p class="hm-meta">${esc(meta)}</p>` : ''}${bar}${summary ? `<p class="hm-sum">${esc(summary)}</p>` : ''}<div class="hm-actions">${act}</div>`;
  }
  /* ---------- the trailer that plays over the banner ---------- */
  const trailersOn = () => { try { return localStorage.getItem('player.trailers') !== 'off'; } catch { return true; } };
  let vid = null, trailTimer = 0, trailToken = 0;
  function stopTrailer() {
    clearTimeout(trailTimer);
    const hero = $('.hm-hero');
    if (hero) hero.classList.remove('trailing');
    if (!vid) return;
    const v = vid; vid = null;
    v.classList.remove('on');
    setTimeout(() => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* gone already */ } v.remove(); }, 700);
  }
  async function playTrailer(it, my) {
    const urls = await getApi().trailerUrls(it.id, it.trailer);
    if (my !== trailToken || !trailersOn()) return;
    const hero = $('.hm-hero');
    const tryAt = (i) => {
      if (my !== trailToken || i >= urls.length) return;
      const v = document.createElement('video');
      v.className = 'hm-trailer'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('aria-hidden', 'true');
      v.addEventListener('playing', () => { if (vid === v) { v.classList.add('on'); hero.classList.add('trailing'); trimBars(v); } });
      v.addEventListener('ended', () => { if (vid === v) stopTrailer(); });
      const fail = () => { if (vid !== v) return; vid = null; v.remove(); hero.classList.remove('trailing'); tryAt(i + 1); };
      v.addEventListener('error', fail);
      vid = v;
      hero.insertBefore(v, hero.querySelector('.hm-shade'));
      v.src = urls[i];
      v.play().catch(fail);
    };
    tryAt(0);
  }
  const trBtn = document.createElement('button');
  trBtn.type = 'button'; trBtn.className = 'hm-trbtn';
  const paintTr = () => { trBtn.textContent = trailersOn() ? 'Trailers: on' : 'Trailers: off'; trBtn.setAttribute('aria-pressed', String(trailersOn())); };
  trBtn.addEventListener('click', () => { try { localStorage.setItem('player.trailers', trailersOn() ? 'off' : 'on'); } catch { /* fine */ } paintTr(); if (!trailersOn()) stopTrailer(); else if (selected && selected.trailer) { const my = ++trailToken; trailTimer = setTimeout(() => playTrailer(selected, my), 300); } });
  paintTr(); $('.hm-hero').appendChild(trBtn);

  function select(it, fromUser) {
    if (!it || it === selected) return;
    if (fromUser) auto = false;
    selected = it;
    stopTrailer();
    const myTrail = ++trailToken;
    if (it.kind === 'movie' && it.trailer && trailersOn()) trailTimer = setTimeout(() => playTrailer(it, myTrail), 1500);
    $$('.hm-card.is-sel').forEach((c) => c.classList.remove('is-sel'));
    const card = [...$$('.hm-card')].find((c) => items.get(c.dataset.k) === it);
    if (card) card.classList.add('is-sel');
    const hero = $('.hm-hero');
    const pic = heroPicture(it);
    const apply = () => {
      if (selected !== it) return;
      const next = layer ^ 1;
      const el = $(next ? '.hm-art.b' : '.hm-art.a'), prev = $(layer ? '.hm-art.b' : '.hm-art.a');
      el.style.backgroundImage = pic.url ? `url("${pic.url}")` : 'none';
      el.classList.toggle('cover', pic.album);
      el.classList.add('on'); prev.classList.remove('on');
      layer = next;
      hero.classList.toggle('is-album', pic.album);
      const side = $('.hm-side');
      side.innerHTML = pic.album && pic.url ? `<img alt="" src="${esc(coverSrc(it, 700))}">` : '';
      const copy = $('.hm-copy');
      copy.innerHTML = heroHtml(it);
      copy.classList.remove('swap'); void copy.offsetWidth; copy.classList.add('swap');
    };
    if (pic.url) { const im = new Image(); im.onload = im.onerror = apply; im.src = pic.url; } else apply();
  }

  /* ---------- the rows ---------- */
  function musicItems() {
    const albums = (getAlbums && getAlbums()) || [];
    return [...albums].filter((a) => a.songCount !== 0)
      .sort((a, b) => String(b.created).localeCompare(String(a.created)))
      .slice(0, 30)
      .map((a) => ({ kind: 'album', id: a.id, title: a.name, artist: a.artist, year: a.year, cover: a.coverArt, added: a.created ? Date.parse(a.created) / 1000 : 0 }));
  }
  function cardHtml(rowId, it, i) {
    const key = `${rowId}:${it.id}:${i}`;
    it.row = rowId;
    items.set(key, it);
    let shape = 'tall', img = '', sub = '', prog = '', ics = '';
    if (rowId === 'continue') {
      shape = 'wide'; img = wideSrc(it, 640);
      if (it.partial && it.duration) {
        prog = `<span class="hm-prog"><i style="width:${Math.min(100, (it.resumeAt / it.duration) * 100).toFixed(1)}%"></i></span>`;
        sub = `${runtime(it.duration - it.resumeAt)} left`;
      } else sub = 'Watched ' + ago(it.lastViewed);
    } else if (it.kind === 'album') { shape = 'sq'; img = coverSrc(it, 420); sub = it.artist || ''; }
    else if (it.kind === 'show') { img = tallSrc(it, 400); sub = it.seasons ? `${it.seasons} season${it.seasons === 1 ? '' : 's'}` : ''; }
    else {
      img = tallSrc(it, 400); sub = [it.year || '', it.edition || ''].filter(Boolean).join(' · ');
      const best = (it.versions || [])[0];
      if (best && best.width) ics = `<span class="mv-ics">${pictureBadges(best, 'sm')}</span>`;
    }
    let name = it.title;
    if (rowId === 'continue' && it.kind === 'episode') { name = it.show || it.title; sub = `S${it.season} · E${it.episode}${sub ? '  ·  ' + sub : ''}`; }
    const glow = img ? ` style="--cover:url('${esc(img)}')"` : '';
    return `<button type="button" class="mv-card hm-card hm-${shape}" data-k="${esc(key)}">
      <span class="mv-stage"${glow}><i class="mv-glow"></i><span class="mv-poster">${img ? `<img loading="lazy" alt="" src="${esc(img)}">` : ''}${prog}${rowId === 'continue' ? `<span class="hm-x" role="button" tabindex="0" data-mark="${esc(key)}" title="${it.partial ? 'Mark as watched' : 'Remove from this list'}" aria-label="${it.partial ? 'Mark as watched' : 'Remove from this list'}"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>` : ''}</span></span>
      <span class="mv-cap"><span class="mv-name" title="${esc(name)}">${esc(name)}</span><span class="mv-sub">${esc(sub)}</span>${ics}</span>
    </button>`;
  }
  function drawRow(id) {
    const row = $(`.hm-row[data-row="${id}"]`);
    const track = row.querySelector('.hm-track');
    const def = ROWS.find((r) => r.id === id);
    let list = id === 'music' ? musicItems() : data[id];
    let note = '';
    if (list === undefined) note = 'Loading…';
    else if (list === null && id === 'tv') note = 'tv-none';
    else if (list === null) note = 'Couldn’t load this row.';
    else if (!list.length) note = id === 'tv' ? 'tv-none' : def.empty;
    if (id === 'music' && !list.length) note = def.empty;
    if (note === 'tv-none') {
      // Placeholder until the TV pages exist (and when no TV library is found)
      track.innerHTML = [0, 1, 2, 3].map(() => '<div class="hm-card hm-tall hm-ghost" aria-hidden="true"><span class="mv-poster"></span><span class="mv-cap"><span class="mv-name">TV shows</span><span class="mv-sub">No TV library found</span></span></div>').join('');
      return;
    }
    if (note) { track.innerHTML = `<p class="hm-note">${esc(note)}</p>`; return; }
    for (const [k, v] of [...items]) if (k.startsWith(id + ':')) items.delete(k);
    track.innerHTML = list.map((it, i) => cardHtml(id, it, i)).join('');
  }
  function pickDefault() {
    if (!auto) return;
    for (const id of ['continue', 'movies', 'tv', 'music']) {
      const list = id === 'music' ? musicItems() : data[id];
      if (list && list.length) { const first = [...items.values()].find((x) => x.row === id); if (first) { select(first, false); return; } }
    }
  }

  async function load(force) {
    const api = getApi();
    if (!api) return;
    if (!force && stamp && Date.now() - stamp < 45000) { pickDefault(); return; }
    stamp = Date.now();
    const jobs = { continue: api.homeContinue(), movies: api.homeNewMovies(), tv: api.homeTv() };
    for (const id of Object.keys(jobs)) if (!(id in data)) drawRow(id);
    drawRow('music');
    for (const [id, job] of Object.entries(jobs)) {
      job.then((list) => { data[id] = id === 'continue' && Array.isArray(list) ? list.filter((x) => !isDismissed(x)) : list; }, () => { data[id] = null; }).then(() => { drawRow(id); pickDefault(); });
    }
  }

  /* ---------- pointing and clicking ---------- */
  root.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const c = e.target.closest('.hm-card:not(.hm-ghost)');
    if (!c) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => select(items.get(c.dataset.k), true), 130);
  });
  root.addEventListener('focusin', (e) => { const c = e.target.closest('.hm-card:not(.hm-ghost)'); if (c) select(items.get(c.dataset.k), true); });
  function open(it) {
    if (!it) return;
    if (it.kind === 'movie') onOpenFilm(it.id);
    else if (it.kind === 'album') onOpenAlbum(it.id);
    else if (it.kind === 'episode') onOpenShow(it.showId, it.id);
    else if (it.kind === 'show') onOpenShow(it.id);
  }
  async function markDone(it) {
    if (!it || it.row !== 'continue') return;
    if (it.partial || !it.lastViewed) { try { await getApi().markWatched(it.id); } catch { /* still take it off the list */ } }
    dismissed[it.id] = Date.now() / 1000; saveDismissed();
    if (Array.isArray(data.continue)) data.continue = data.continue.filter((x) => x.id !== it.id);
    if (selected === it) { selected = null; auto = true; }
    drawRow('continue'); pickDefault();
    if (onMarked) onMarked(it);
  }
  root.addEventListener('keydown', (e) => {
    const x = e.target.closest && e.target.closest('.hm-x');
    if (x && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); markDone(items.get(x.dataset.mark)); }
  });
  root.addEventListener('click', (e) => {
    const x = e.target.closest('.hm-x');
    if (x) { e.stopPropagation(); markDone(items.get(x.dataset.mark)); return; }
    if (e.target.closest('.hm-mark')) { markDone(selected); return; }
    const go = e.target.closest('.hm-go');
    if (go) { open(selected); return; }
    const see = e.target.closest('.hm-see');
    if (see) { onSee(see.dataset.see); return; }
    const arrow = e.target.closest('.hm-arrow');
    if (arrow) { const t = arrow.parentElement.querySelector('.hm-track'); t.scrollBy({ left: (arrow.classList.contains('r') ? 1 : -1) * t.clientWidth * 0.8, behavior: 'smooth' }); return; }
    const c = e.target.closest('.hm-card:not(.hm-ghost)');
    if (c) { const it = items.get(c.dataset.k); select(it, true); open(it); }
  });

  // The same tilt as the film tiles and album covers
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TILT = 5;
  root.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || calm) return;
    const c = e.target.closest('.hm-card');
    const st = c && c.querySelector('.mv-stage');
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
    const c = e.target.closest('.hm-card');
    const st = c && c.querySelector('.mv-stage');
    if (st && !c.contains(e.relatedTarget)) { st.style.removeProperty('--rx'); st.style.removeProperty('--ry'); }
  });

  return {
    show() {
      // let the banner run up behind the top bar: measure how far down the page it starts
      root.style.setProperty('--hm-pull', '0px');
      const top = root.getBoundingClientRect().top + window.scrollY;
      root.style.setProperty('--hm-pull', Math.max(0, Math.round(top)) + 'px');
      load(false);
    },
    hide() { clearTimeout(hoverTimer); trailToken++; stopTrailer(); },
    refreshMusic() { drawRow('music'); pickDefault(); },
    reset() { trailToken++; stopTrailer(); for (const k of Object.keys(data)) delete data[k]; items.clear(); selected = null; auto = true; stamp = 0; $('.hm-copy').innerHTML = ''; $('.hm-side').innerHTML = ''; $$('.hm-art').forEach((a) => { a.style.backgroundImage = 'none'; a.classList.remove('on'); }); $$('.hm-track').forEach((t) => { t.innerHTML = ''; }); },
  };
}
