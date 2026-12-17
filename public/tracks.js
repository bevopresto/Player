// The Tracks page: every track in the library as one vertical list, a window-sized page at a time.
// Pages keep the screen light (only a dozen or so rows exist at once), and a rail down the right-hand side jumps about.

const ROW = 56; // px per row

const COLS = [
  { key: 'title', label: 'Title', first: 1 },
  { key: 'artist', label: 'Artist', first: 1 },
  { key: 'album', label: 'Album', first: 1 },
  { key: 'year', label: 'Year', first: 1 },
  { key: 'format', label: 'Format', first: -1 },
  { key: 'time', label: 'Time', first: 1 },
  { key: 'added', label: 'Added', first: -1 },
];

// A sort key that ignores case, accents, a leading "The" and punctuation, and counts numbers as numbers.
const keyOf = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/^(the|a|an)\s+/, '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\d+/g, (d) => d.padStart(6, '0'));
const LOSSLESS = new Set(['flac', 'alac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'dsf', 'dff', 'tta']);
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function prepare(t) {
  const depth = t.bitDepth || 0, rate = t.samplingRate || 0;
  const lossless = !!depth || LOSSLESS.has(String(t.suffix || '').toLowerCase());
  t._title = keyOf(t.title);
  t._artist = keyOf(t.artist);
  t._album = keyOf(t.album);
  t._year = +t.year || 0;
  t._time = +t.duration || 0;
  t._added = Date.parse(t.created || '') || 0;
  t._tier = lossless ? ((depth > 16 || rate > 48000) ? 2 : 1) : 0;
  t._fmt = (t._tier * 1e12) + (lossless ? depth * 1e6 + rate : (t.bitRate || 0));
  t._hay = `${t._title} ${t._artist} ${t._album}`;
  return t;
}

export function initTracks(h) {
  const root = h.root;
  const body = root.querySelector('#tkBody');
  const head = root.querySelector('#tkHead');
  const rail = root.querySelector('#tkRail');
  const filterEl = root.querySelector('#tkFilter');
  const prevBtn = root.querySelector('#tkPrev');
  const nextBtn = root.querySelector('#tkNext');
  const totalEl = root.querySelector('#tkTotal');
  const rangeEl = root.querySelector('#tkRange');

  let all = [];            // every track, once loaded
  let list = [];           // the tracks shown now: filtered and sorted
  let loading = null;      // the promise while tracks are being fetched
  let state = 'idle';      // idle | loading | ready | error
  let sortKey = 'title', sortDir = 1;
  let text = '';
  let page = 0, per = 10;
  let labels = [];         // [{ label, index }] for the rail
  let pageEl = null;
  let sliding = false;

  try {
    const s = JSON.parse(localStorage.getItem('player.tracksort') || 'null');
    if (s && COLS.some((c) => c.key === s.key)) { sortKey = s.key; sortDir = s.dir === -1 ? -1 : 1; }
  } catch { /* private window */ }

  const esc = h.esc;
  const pages = () => Math.max(1, Math.ceil(list.length / per));

  /* ---------- loading ---------- */
  function loadingView(done, total) {
    const pct = total ? Math.min(100, Math.round(done / total * 100)) : 0;
    body.innerHTML = `<div class="tk-note"><b>Gathering your tracks…</b><span>${done.toLocaleString()}${total ? ` of ${total.toLocaleString()}` : ''}</span>` +
      `<div class="tk-bar"><i style="width:${pct}%"></i></div><p>This only happens once while the app is open.</p></div>`;
  }
  function errorView(msg) {
    body.innerHTML = `<div class="tk-note"><b>Couldn't load the tracks</b><span>${esc(msg)}</span><button class="btn ghost" id="tkRetry" type="button">Try again</button></div>`;
    body.querySelector('#tkRetry').addEventListener('click', () => { state = 'idle'; ensure(); });
  }
  async function ensure() {
    if (state === 'ready') return;
    if (state === 'loading') return loading;
    state = 'loading';
    pageEl = null;
    let total = h.expected();
    loadingView(0, total);
    loading = h.fetchAll((done) => loadingView(done, total)).then((songs) => {
      all = songs.map(prepare);
      state = 'ready';
      apply(0);
    }).catch((err) => {
      state = 'error';
      errorView(err && err.message ? err.message : 'Something went wrong.');
    });
    return loading;
  }

  /* ---------- sorting and filtering ---------- */
  function compare() {
    const d = sortDir;
    const tail = (a, b) => (a._artist < b._artist ? -1 : a._artist > b._artist ? 1 : 0) ||
      (a._album < b._album ? -1 : a._album > b._album ? 1 : 0) ||
      (String(a.albumId) < String(b.albumId) ? -1 : String(a.albumId) > String(b.albumId) ? 1 : 0) ||
      ((a.discNumber || 1) - (b.discNumber || 1)) || ((a.track || 0) - (b.track || 0));
    const str = (f) => (a, b) => { const x = a[f], y = b[f]; return (x < y ? -d : x > y ? d : 0) || tail(a, b); };
    const num = (f, zeroLast) => (a, b) => {
      const x = a[f], y = b[f];
      if (zeroLast && (!x || !y) && x !== y) return !x ? 1 : -1; // tracks with no year always sit at the end
      return ((x - y) * d) || tail(a, b);
    };
    switch (sortKey) {
      case 'artist': return str('_artist');
      case 'album': return (a, b) => (a._album < b._album ? -d : a._album > b._album ? d : 0) || (String(a.albumId) < String(b.albumId) ? -1 : String(a.albumId) > String(b.albumId) ? 1 : 0) || ((a.discNumber || 1) - (b.discNumber || 1)) || ((a.track || 0) - (b.track || 0));
      case 'year': return num('_year', true);
      case 'format': return num('_fmt');
      case 'time': return num('_time');
      case 'added': return num('_added');
      default: return str('_title');
    }
  }
  function labelOf(t) {
    switch (sortKey) {
      case 'title': case 'artist': case 'album': {
        const c = (t['_' + sortKey] || '')[0] || '#';
        return /[a-z]/.test(c) ? c.toUpperCase() : '#';
      }
      case 'year': return t._year ? `${Math.floor(t._year / 10) * 10}s` : '—';
      case 'format': return ['Lossy', 'Lossless', 'Hi-res'][t._tier];
      case 'time': { const m = t._time / 60; return m < 2 ? '<2m' : m < 3 ? '2m' : m < 4 ? '3m' : m < 5 ? '4m' : m < 7 ? '5m' : m < 10 ? '7m' : '10m+'; }
      case 'added': { if (!t._added) return '—'; const d = new Date(t._added); return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`; }
      default: return '';
    }
  }
  function apply(keepIndex) {
    const q = text.trim().toLowerCase();
    list = q ? all.filter((t) => q.split(/\s+/).every((w) => t._hay.includes(w) || String(t.genre || '').toLowerCase().includes(w))) : all.slice();
    list.sort(compare());
    labels = [];
    let last = null;
    list.forEach((t, i) => { const l = labelOf(t); if (l !== last) { labels.push({ label: l, index: i }); last = l; } });
    measure();
    page = Math.min(Math.max(0, Math.floor(keepIndex / per)), pages() - 1);
    paintHead();
    totalEl.textContent = (q ? `${list.length.toLocaleString()} of ${all.length.toLocaleString()}` : all.length.toLocaleString());
    render(0);
    paintRail();
  }

  /* ---------- the header row ---------- */
  function paintHead() {
    head.innerHTML = COLS.map((c) => {
      const on = c.key === sortKey;
      const arrow = on ? `<svg class="tk-arrow${sortDir === -1 ? ' down' : ''}" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8V2M2 5l3-3 3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>` : '';
      return `<button type="button" class="tk-h c-${c.key}${on ? ' on' : ''}" data-key="${c.key}" aria-sort="${on ? (sortDir === 1 ? 'ascending' : 'descending') : 'none'}">${c.label}${arrow}</button>`;
    }).join('');
  }
  head.addEventListener('click', (e) => {
    const b = e.target.closest('.tk-h');
    if (!b || state !== 'ready') return;
    const key = b.dataset.key, col = COLS.find((c) => c.key === key);
    if (key === sortKey) sortDir = -sortDir; else { sortKey = key; sortDir = col.first; }
    try { localStorage.setItem('player.tracksort', JSON.stringify({ key: sortKey, dir: sortDir })); } catch { /* fine */ }
    apply(0);
  });

  /* ---------- measuring: how many rows fit the window ---------- */
  function measure() {
    const top = body.getBoundingClientRect().top + window.scrollY;
    const player = h.playerTop(); // top edge of the player bar when it is showing, else 0
    const bottom = player ? player - 12 : window.innerHeight - 16;
    const room = bottom - top - 8;
    const n = Math.max(4, Math.floor(room / ROW));
    const changed = n !== per;
    per = n;
    body.style.height = per * ROW + 'px';
    return changed;
  }

  /* ---------- rows ---------- */
  function rowHtml(t, i) {
    const art = h.cover(t);
    const q = h.qual(t);
    const cur = h.current();
    const on = cur.id !== null && String(t.id) === String(cur.id);
    const added = t._added ? new Date(t._added).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: '2-digit' }) : '';
    return `<div class="tk${on ? ' is-current' : ''}${on && cur.playing ? ' is-playing' : ''}" role="row" data-i="${i}" data-id="${esc(t.id)}" style="top:${(i - page * per) * ROW}px">` +
      `<span class="c-title"><span class="tk-img">${art ? `<img src="${art}" alt="" decoding="async">` : ''}<span class="tk-play" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z"/></svg></span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span><b>${esc(t.title)}</b></span>` +
      `<span class="c-artist">${esc(t.artist || '')}</span>` +
      `<span class="c-album">${t.albumId ? `<button type="button" class="tk-link" data-album="${esc(t.albumId)}">${esc(t.album || '')}</button>` : esc(t.album || '')}</span>` +
      `<span class="c-year">${t._year || ''}</span>` +
      `<span class="c-format">${q ? `<i class="qual ${q.cls}" title="${esc(q.tip)}">${esc(q.short)}</i>` : ''}</span>` +
      `<span class="c-time">${h.fmt(t.duration)}</span>` +
      `<span class="c-added">${added}</span></div>`;
  }
  function fillPage(el) {
    const from = page * per, to = Math.min(list.length, from + per);
    let html = '';
    for (let i = from; i < to; i++) html += rowHtml(list[i], i);
    el.innerHTML = html || `<div class="tk-note"><b>${text ? 'No tracks match' : 'No tracks yet'}</b></div>`;
  }
  // dir: 1 = the next page arrives from below, -1 = from above, 0 = no movement
  function render(dir) {
    const old = pageEl;
    body.querySelectorAll(':scope > .tk-note').forEach((n) => n.remove());
    const el = document.createElement('div');
    el.className = 'tk-pg';
    fillPage(el);
    body.append(el);
    pageEl = el;
    const to = Math.min(list.length, page * per + per);
    rangeEl.textContent = list.length ? `${(page * per + 1).toLocaleString()}–${to.toLocaleString()} of ${list.length.toLocaleString()}` : '';
    prevBtn.disabled = page <= 0;
    nextBtn.disabled = page >= pages() - 1;
    paintActive();
    if (!old) return;
    if (!dir || h.reduce) { old.remove(); return; }
    const shift = 26 * dir;
    sliding = true;
    old.classList.add('leaving');
    old.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${-shift}px)` }], { duration: 200, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' });
    const a = el.animate([{ opacity: 0, transform: `translateY(${shift}px)` }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.22,1,.36,1)' });
    a.finished.catch(() => {}).then(() => { old.remove(); sliding = false; });
  }
  function goTo(p, opts = {}) {
    if (state !== 'ready') return;
    p = Math.max(0, Math.min(pages() - 1, p));
    if (p === page) return;
    const dir = p > page ? 1 : -1;
    page = p;
    if (opts.instant) { pageEl && pageEl.remove(); pageEl = null; }
    // quickly flicking: drop any page still on its way out
    body.querySelectorAll('.tk-pg.leaving').forEach((n) => { if (n !== pageEl) n.remove(); });
    render(opts.instant ? 0 : dir);
  }

  /* ---------- the rail ---------- */
  let railItems = [];
  function paintRail() {
    railItems = [];
    rail.innerHTML = '<div class="tk-thumb" id="tkThumb"></div>';
    if (!labels.length || list.length <= per) { rail.classList.add('off'); return; }
    rail.classList.remove('off');
    const H = rail.clientHeight || 300;
    let lastY = -99;
    for (const l of labels) {
      const y = l.index / list.length * H;
      if (y - lastY < 22) continue;
      lastY = y;
      const b = document.createElement('span');
      b.className = 'tk-rl';
      b.textContent = l.label;
      b.style.top = y + 'px';
      b.dataset.index = l.index;
      rail.append(b);
      railItems.push(b);
    }
    paintActive();
  }
  function paintActive() {
    const thumb = rail.querySelector('#tkThumb');
    if (!thumb || !list.length) return;
    const H = rail.clientHeight || 300;
    thumb.style.top = (page * per / list.length * H) + 'px';
    thumb.style.height = Math.max(14, per / list.length * H) + 'px';
    let on = null;
    for (const b of railItems) if (+b.dataset.index <= page * per) on = b;
    railItems.forEach((b) => b.classList.toggle('on', b === on));
  }
  function railTo(e, instant) {
    const r = rail.getBoundingClientRect();
    const f = Math.max(0, Math.min(0.9999, (e.clientY - r.top) / r.height));
    // snap to the label under the pointer, so a click on "M" lands on the first M
    let idx = Math.floor(f * list.length);
    goTo(Math.floor(idx / per), { instant });
  }
  let scrub = false;
  rail.addEventListener('pointerdown', (e) => {
    if (state !== 'ready' || rail.classList.contains('off')) return;
    scrub = true; rail.setPointerCapture(e.pointerId);
    const l = e.target.closest('.tk-rl');
    if (l) goTo(Math.floor(+l.dataset.index / per)); else railTo(e, false);
  });
  rail.addEventListener('pointermove', (e) => { if (scrub) railTo(e, true); });
  const endScrub = () => { scrub = false; };
  rail.addEventListener('pointerup', endScrub);
  rail.addEventListener('pointercancel', endScrub);

  prevBtn.addEventListener('click', () => goTo(page - 1));
  nextBtn.addEventListener('click', () => goTo(page + 1));

  /* ---------- moving between pages: wheel, keys, swipe ---------- */
  let acc = 0, lockUntil = 0, lastWheel = 0, lastAbs = 0;
  root.addEventListener('wheel', (e) => {
    if (e.ctrlKey || state !== 'ready') return;
    e.preventDefault();
    const now = performance.now();
    const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    const gap = now - lastWheel; lastWheel = now;
    const fresh = gap > 140 || Math.abs(dy) > lastAbs * 1.35; // a new flick, not the tail of the last one
    lastAbs = Math.abs(dy);
    if (now < lockUntil && !(fresh && gap > 140)) { return; }
    if (gap > 140 || Math.sign(dy) !== Math.sign(acc)) acc = 0;
    acc += dy;
    if (Math.abs(acc) > 40) {
      goTo(page + (acc > 0 ? 1 : -1));
      acc = 0; lockUntil = now + 420;
    }
  }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if (root.hidden || state !== 'ready') return;
    if (/^(input|textarea|select)$/i.test((e.target.tagName || '')) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'PageDown') { goTo(page + 1); e.preventDefault(); }
    else if (e.key === 'PageUp') { goTo(page - 1); e.preventDefault(); }
    else if (e.key === 'Home') { goTo(0); e.preventDefault(); }
    else if (e.key === 'End') { goTo(pages() - 1); e.preventDefault(); }
  });
  let touchY = null;
  body.addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; }, { passive: true });
  body.addEventListener('touchend', (e) => {
    if (touchY === null) return;
    const dy = touchY - e.changedTouches[0].clientY; touchY = null;
    if (Math.abs(dy) > 60) goTo(page + (dy > 0 ? 1 : -1));
  });

  /* ---------- playing and opening ---------- */
  body.addEventListener('click', (e) => {
    const link = e.target.closest('.tk-link');
    if (link) { e.stopPropagation(); h.openAlbum(link.dataset.album, page * per); return; }
    const row = e.target.closest('.tk');
    if (!row) return;
    const i = +row.dataset.i;
    const cur = h.current();
    if (cur.id !== null && String(list[i].id) === String(cur.id)) h.toggle();
    else h.play(list, i);
  });

  body.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.tk'); if (!row || !h.playTo) return;
    e.preventDefault();
    h.playTo(e.clientX, e.clientY, list, +row.dataset.i);
  });

  let ft = 0;
  filterEl.addEventListener('input', () => {
    clearTimeout(ft);
    ft = setTimeout(() => { text = filterEl.value; if (state === 'ready') apply(0); }, 160);
  });

  let rz = 0;
  window.addEventListener('resize', () => {
    if (root.hidden || state !== 'ready') return;
    cancelAnimationFrame(rz);
    rz = requestAnimationFrame(() => { const first = page * per; measure(); page = Math.min(Math.floor(first / per), pages() - 1); render(0); paintRail(); });
  });

  return {
    // Called whenever the page is shown (or the player bar appears/disappears, which changes the room).
    async show(opts = {}) {
      await ensure();
      if (state !== 'ready' || root.hidden) return;
      const first = opts.keep ? page * per : 0;
      if (measure() || !opts.keep) { page = Math.min(Math.floor(first / per), pages() - 1); }
      pageEl && pageEl.remove(); pageEl = null;
      render(0); paintRail();
    },
    relayout() {
      if (root.hidden || state !== 'ready') return;
      const first = page * per; measure();
      page = Math.min(Math.floor(first / per), pages() - 1);
      pageEl && pageEl.remove(); pageEl = null;
      render(0); paintRail();
    },
    // The playing track or play/pause changed.
    refresh() {
      if (state !== 'ready' || !pageEl) return;
      const cur = h.current();
      pageEl.querySelectorAll('.tk').forEach((r) => {
        const on = cur.id !== null && r.dataset.id === String(cur.id);
        r.classList.toggle('is-current', on);
        r.classList.toggle('is-playing', on && cur.playing);
      });
    },
    reset() { all = []; list = []; state = 'idle'; loading = null; pageEl = null; page = 0; body.innerHTML = ''; },
    first() { goTo(0); },
    get ready() { return state === 'ready'; },
  };
}
