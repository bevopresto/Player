// Search across the whole library: artists, albums and tracks.
// It is its own piece of the app (not part of the Albums page), opened from the top bar, "/" or Ctrl+K.

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mmss = (n) => { n = Math.round(n || 0); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };

// Wraps the matching letters in <mark> (works on the original text, ignoring accents and case).
function lit(text, tokens) {
  const t = String(text || ''), low = norm(t);
  if (low.length !== t.length) return esc(t);
  const hit = new Array(t.length).fill(false);
  for (const tok of tokens) { let i = low.indexOf(tok); while (i >= 0) { for (let k = i; k < i + tok.length; k++) hit[k] = true; i = low.indexOf(tok, i + tok.length); } }
  let out = '', open = false;
  for (let i = 0; i < t.length; i++) {
    if (hit[i] && !open) { out += '<mark>'; open = true; }
    if (!hit[i] && open) { out += '</mark>'; open = false; }
    out += esc(t[i]);
  }
  return out + (open ? '</mark>' : '');
}

export function initSearch({ api, getCards, getVideo, onAlbum, onArtist, onTrack, onAllAlbums, onFilm, onShow }) {
  const root = document.getElementById('search');
  const input = document.getElementById('searchInput');
  const results = document.getElementById('searchResults');
  const openers = [document.getElementById('searchBtn')].filter(Boolean);
  let shownKeys = new Set();
  let isOpen = false, seq = 0, timer = 0, people = [], person = null, works = null, pinned = null, tracks = [], tracksState = 'idle', video = { films: [], shows: [] }, videoLoaded = false, rows = [], sel = -1, lastFocus = null;

  const tokensOf = (q) => norm(q).split(/\s+/).filter(Boolean);

  function find(q) {
    const tokens = tokensOf(q);
    const albums = [], artists = new Map();
    for (const c of getCards().values()) {
      const a = c.album;
      const name = norm(a.name), artist = norm(a.artist);
      if (tokens.every((t) => artist.includes(t))) {
        const e = artists.get(a.artist) || { name: a.artist, count: 0, cover: a.coverArt, rank: artist.startsWith(tokens[0]) ? 0 : 1 };
        e.count++; artists.set(a.artist, e);
      }
      const hay = name + ' ' + artist;
      if (tokens.every((t) => hay.includes(t))) albums.push({ a, rank: name.startsWith(tokens[0]) ? 0 : name.includes(tokens[0]) ? 1 : 2 });
    }
    albums.sort((x, y) => x.rank - y.rank || String(x.a.name).localeCompare(String(y.a.name)));
    const art = [...artists.values()].filter((e) => e.name).sort((x, y) => x.rank - y.rank || y.count - x.count || x.name.localeCompare(y.name));
    return { tokens, albums, artists: art };
  }

  // Films and TV shows: the lists are fetched once (the first time search opens) and then searched in memory.
  function findVideo(q) {
    const tokens = tokensOf(q);
    const hit = (list) => list.map((x) => ({ x, n: norm(x.title) })).filter(({ n }) => tokens.every((t) => n.includes(t)))
      .sort((a, b) => (a.n.startsWith(tokens[0]) ? 0 : 1) - (b.n.startsWith(tokens[0]) ? 0 : 1) || a.n.localeCompare(b.n)).map(({ x }) => x);
    return { films: hit(video.films), shows: hit(video.shows) };
  }
  function loadVideo() {
    if (videoLoaded || !getVideo) return;
    videoLoaded = true;
    getVideo().then((v) => { video = v || video; if (isOpen && input.value.trim()) { const keep = sel; render(); if (keep > 0 && keep < rows.length) select(keep, false); } }, () => { videoLoaded = false; });
  }

  function render() {
    // (renders albums, artists, films, shows and tracks)
    const q = input.value.trim();
    rows = []; sel = -1;
    if (!q) { results.innerHTML = '<p class="s-hint">Search your music, films and TV shows.</p>'; return; }
    const { tokens, albums, artists } = find(q);
    let html = '';
    const row = (kind, attrs, img, title, sub, meta, round) => {
      rows.push({ kind, ...attrs });
      return `<button type="button" class="sr" role="option" aria-selected="false" data-r="${rows.length - 1}">` +
        `<span class="sr-art${kind === 'artist' || kind === 'person' ? ' round' : ''}">${img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async">` : ''}</span>` +
        `<span class="sr-text"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>${meta ? `<span class="sr-meta">${esc(meta)}</span>` : ''}</button>`;
    };
    // an actor whose name is the search: everything of theirs on the server, first
    if (person && works) {
      const lib = (x) => (x.lib && !/^(movies|tv shows)$/i.test(x.lib) ? esc(x.lib) : '');
      if (works.films.length) { html += `<section class="sg"><h3>Films with ${esc(person.name)} (${works.films.length})</h3>`; for (const f of works.films) html += row('film', { id: f.id }, f.thumb ? api.posterUrl(f.thumb, 96) : '', esc(f.title), lib(f), f.year || ''); html += '</section>'; }
      if (works.shows.length) { html += `<section class="sg"><h3>TV shows with ${esc(person.name)} (${works.shows.length})</h3>`; for (const f of works.shows) html += row('show', { id: f.id }, f.thumb ? api.posterUrl(f.thumb, 96) : '', esc(f.title), lib(f), f.year || ''); html += '</section>'; }
    } else if (person && !works) html += `<section class="sg"><h3>${esc(person.name)}</h3><p class="s-note">Finding their films and shows…</p></section>`;
    const others = people.filter((p) => !person || p.name !== person.name);
    if (others.length) {
      html += '<section class="sg"><h3>People</h3>';
      for (const p of others.slice(0, 4)) html += row('person', { person: p }, p.thumb ? api.posterUrl(p.thumb, 96) : '', lit(p.name, tokens), 'Films and shows on your server', '');
      html += '</section>';
    }
    if (artists.length) {
      html += '<section class="sg"><h3>Artists</h3>';
      for (const e of artists.slice(0, 4)) html += row('artist', { name: e.name }, e.cover ? api.coverUrl(e.cover, 96) : '', lit(e.name, tokens), `${e.count} ${e.count === 1 ? 'album' : 'albums'}`, '');
      html += '</section>';
    }
    if (albums.length) {
      html += '<section class="sg"><h3>Albums</h3>';
      for (const { a } of albums.slice(0, 6)) html += row('album', { id: a.id }, a.coverArt ? api.coverUrl(a.coverArt, 96) : '', lit(a.name, tokens), lit(a.artist || '', tokens), a.year || '');
      if (albums.length > 6) html += row('all', { q }, '', `See all ${albums.length.toLocaleString()} albums`, '', '');
      html += '</section>';
    }
    const vid = findVideo(q);
    if (vid.films.length) {
      html += '<section class="sg"><h3>Films</h3>';
      for (const f of vid.films.slice(0, 6)) html += row('film', { id: f.id }, f.thumb ? api.posterUrl(f.thumb, 96) : '', lit(f.title, tokens), f.edition ? esc(f.edition) : '', f.year || '');
      html += '</section>';
    }
    if (vid.shows.length) {
      html += '<section class="sg"><h3>TV shows</h3>';
      for (const f of vid.shows.slice(0, 6)) html += row('show', { id: f.id }, f.thumb ? api.posterUrl(f.thumb, 96) : '', lit(f.title, tokens), f.seasons ? `${f.seasons} ${f.seasons === 1 ? 'season' : 'seasons'}` : '', f.year || '');
      html += '</section>';
    }
    if (tracks.length) {
      html += '<section class="sg"><h3>Tracks</h3>';
      for (const t of tracks) html += row('track', { song: t }, t.coverArt ? api.coverUrl(t.coverArt, 96) : '', lit(t.title, tokens), `${lit(t.artist || '', tokens)}${t.album ? ' · ' + esc(t.album) : ''}`, t.duration ? mmss(t.duration) : '');
      html += '</section>';
    } else if (tracksState === 'loading') html += '<section class="sg"><h3>Tracks</h3><p class="s-note">Searching tracks…</p></section>';
    else if (tracksState === 'error') html += '<section class="sg"><h3>Tracks</h3><p class="s-note">Tracks couldn’t be searched just now.</p></section>';
    if (!html) html = `<p class="s-hint">${tracksState === 'loading' ? 'Searching…' : 'Nothing found for “' + esc(q) + '”.'}</p>`;
    results.innerHTML = html;
    // results that weren't there a moment ago float up one after another (ones already showing stay still)
    const keyOf = (r) => `${r.kind}:${r.id || (r.person && r.person.name) || ''}`;
    const was = shownKeys; shownKeys = new Set(rows.map(keyOf));
    if (!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      let n = 0;
      results.querySelectorAll('.sr').forEach((b) => { const r = rows[Number(b.dataset.r)]; if (r && !was.has(keyOf(r)) && n < 14) { b.style.setProperty('--si', n++); b.classList.add('sr-in'); } });
    }
    if (rows.length) select(0);
  }

  function select(i, scroll = true) {
    const nodes = results.querySelectorAll('.sr');
    if (!nodes.length) return;
    sel = (i + nodes.length) % nodes.length;
    nodes.forEach((n, k) => { n.classList.toggle('on', k === sel); n.setAttribute('aria-selected', String(k === sel)); });
    if (scroll) nodes[sel].scrollIntoView({ block: 'nearest' });
  }

  function activate(i) {
    const r = rows[i]; if (!r) return;
    if (r.kind === 'person') { pinned = r.person; input.value = r.person.name; input.focus(); run(); return; }   // stays open: fills in the search
    close();
    if (r.kind === 'artist') onArtist(r.name);
    else if (r.kind === 'album') onAlbum(r.id);
    else if (r.kind === 'all') onAllAlbums(r.q);
    else if (r.kind === 'track') onTrack(r.song);
    else if (r.kind === 'film') onFilm && onFilm(r.id);
    else if (r.kind === 'show') onShow && onShow(r.id);
  }

  function run() {
    const q = input.value.trim(), mine = ++seq;
    clearTimeout(timer);
    tracks = [];
    if (pinned && norm(pinned.name) !== norm(q)) pinned = null;   // typed something else: no longer that person
    person = pinned; works = null; people = [];
    if (!q) { tracksState = 'idle'; return render(); }
    tracksState = 'loading'; render();
    // people: Plex's search for actors; an exact name match (or a clicked actor) also lists their films and shows
    if (api.searchPeople && q.length >= 3) {
      setTimeout(async () => {
        if (mine !== seq) return;
        try { people = await api.searchPeople(q); } catch { people = []; }
        if (mine !== seq) return;
        if (!person) person = people.find((p) => norm(p.name) === norm(q)) || null;
        render();
        if (person && api.withActor) {
          try { works = await api.withActor(person); } catch { works = { films: [], shows: [] }; }
          if (mine !== seq) return;
          const keep = sel; render(); if (keep > 0 && keep < rows.length) select(keep, false);
        }
      }, 220);
    }
    timer = setTimeout(async () => {
      try { const list = await api.searchTracks(q); if (mine !== seq) return; tracks = list; tracksState = 'done'; }
      catch { if (mine !== seq) return; tracksState = 'error'; }
      const keep = sel; render(); if (keep > 0 && keep < rows.length) select(keep, false);
    }, 180);
  }

  function open() {
    if (isOpen) return;
    isOpen = true; lastFocus = document.activeElement;
    root.hidden = false; document.body.classList.add('searching');
    requestAnimationFrame(() => root.classList.add('open'));
    input.value = ''; tracks = []; tracksState = 'idle'; render(); loadVideo();
    input.focus();
  }
  function close() {
    if (!isOpen) return;
    isOpen = false; seq++; clearTimeout(timer);
    root.classList.remove('open'); document.body.classList.remove('searching');
    setTimeout(() => { if (!isOpen) root.hidden = true; }, 260);
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); select(sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(sel - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (sel >= 0) activate(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') e.preventDefault();
  });
  results.addEventListener('mousemove', (e) => { const n = e.target.closest('.sr'); if (n && +n.dataset.r !== sel) select(+n.dataset.r, false); });
  results.addEventListener('click', (e) => { const n = e.target.closest('.sr'); if (n) activate(+n.dataset.r); });
  root.querySelector('.search-scrim').addEventListener('pointerdown', close);
  openers.forEach((b) => b.addEventListener('click', open));
  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName || '') || e.target.isContentEditable;
    if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); isOpen ? close() : open(); }
    else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !isOpen) { e.preventDefault(); open(); }
  });
  // Clicking an actor on a film's or show's page: opens search with their name filled in.
  function openPerson(p) {
    if (!p) return;
    open();
    pinned = p; input.value = p.name; run();
  }

  return { open, close, openPerson, get isOpen() { return isOpen; } };
}
