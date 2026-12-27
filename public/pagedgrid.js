// Page-by-page browsing for a grid of poster tiles, side to side like Music's albums: as many rows as fit the
// window, arrows at each end, and the letter bar underneath with a pink thumb for where you are.
// Used by Movies and TV Shows when Settings → Browsing says "Pages".
//
//   const pager = createPager({ cardHtml, letterOf, tileMin: () => 170 });
//   grid.after(pager.el); pager.set(list); pager.relayout();
//   pager.el is shown only while the grid it replaces is (see .is-paged in styles.css).

const reduce = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createPager({ cardHtml, letterOf, tileMin, gapX = 21, gapY = 26, caption = 74, onDraw }) {
  const el = document.createElement('div');
  el.className = 'pgd';
  el.innerHTML = `
    <div class="pgd-view"></div>
    <div class="railrow pgd-rail">
      <button class="pgbtn pgd-prev" type="button" aria-label="Previous page"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
      <div class="rail pgd-bar" aria-label="Jump through the list"><div class="rail-thumb pgd-thumb"></div></div>
      <button class="pgbtn pgd-next" type="button" aria-label="Next page"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg></button>
    </div>`;
  const view = el.querySelector('.pgd-view'), bar = el.querySelector('.pgd-bar'), thumb = el.querySelector('.pgd-thumb');
  const prevB = el.querySelector('.pgd-prev'), nextB = el.querySelector('.pgd-next');
  let list = [], L = null, page = 0, cur = null, sliding = false, queued = null, capH = caption;

  const pages = () => (L ? Math.max(1, Math.ceil(list.length / L.per)) : 1);
  const slice = (p) => list.slice(p * L.per, (p + 1) * L.per);

  // how many tiles fit: columns from the tile size, rows from the window's height
  function measure() {
    const w = view.clientWidth;
    if (!w) return false;
    const min = Math.max(110, tileMin());
    const cols = Math.max(1, Math.floor((w + gapX) / (min + gapX)));
    const cw = (w - (cols - 1) * gapX) / cols, ch = cw * 1.5 + capH;
    const avail = window.innerHeight - 190;   // room for the top bar and the letter bar
    const rows = Math.max(1, Math.min(8, Math.floor((avail + gapY) / (ch + gapY))));
    L = { w, cols, rows, per: cols * rows, cw, ch };
    view.style.height = (rows * ch + (rows - 1) * gapY).toFixed(0) + 'px';
    return true;
  }

  function build(p) {
    const pg = document.createElement('div');
    pg.className = 'pgd-pg';
    pg.style.gridTemplateColumns = `repeat(${L.cols}, minmax(0, 1fr))`;
    pg.style.gap = `${gapY}px ${gapX}px`;
    pg.innerHTML = slice(p).map(cardHtml).join('');
    return pg;
  }

  function paint(showing = page) {
    const n = pages();
    prevB.disabled = showing <= 0;
    nextB.disabled = showing >= n - 1;
    const bw = bar.clientWidth;
    if (!bw) return;
    const tw = Math.max(12, bw / n);
    thumb.style.width = tw + 'px';
    thumb.style.left = (n > 1 ? (showing / (n - 1)) * (bw - tw) : 0) + 'px';
    let on = null;
    for (const s of bar.querySelectorAll('.rl')) if (Number(s.dataset.page) <= showing) on = s;
    bar.querySelectorAll('.rl').forEach((s) => s.classList.toggle('on', s === on));
  }

  function letters() {
    bar.querySelectorAll('.rl').forEach((n) => n.remove());
    const bw = bar.clientWidth, n = pages();
    if (!bw || !letterOf || !list.length) return;
    const seen = new Set(); let lastX = -99;
    list.forEach((it, i) => {
      const ch = letterOf(it);
      if (!ch || seen.has(ch)) return;
      seen.add(ch);
      const p = Math.floor(i / L.per), x = n > 1 ? 8 + (p / (n - 1)) * (bw - 16) : 8;
      if (x - lastX < 22) return;   // too close to the one before
      lastX = x;
      const s = document.createElement('span');
      s.className = 'rl'; s.dataset.page = p; s.textContent = ch; s.style.left = x + 'px';
      bar.appendChild(s);
    });
  }

  // Draws the page holding item number `anchor`.
  function relayout(anchor = page * (L ? L.per : 0)) {
    if (!measure()) return;
    page = Math.min(pages() - 1, Math.max(0, Math.floor(anchor / L.per)));
    for (const a of view.getAnimations({ subtree: true })) a.cancel();
    sliding = false; queued = null;
    view.replaceChildren(cur = build(page));
    // the real height of a tile (title, year and badges vary): if the guess was off, fit the rows again once
    const first = cur.firstElementChild, real = first && first.offsetHeight;
    if (real && Math.abs(real - L.ch) > 4) {
      capH = Math.max(30, real - L.cw * 1.5);
      measure();
      page = Math.min(pages() - 1, Math.max(0, Math.floor(anchor / L.per)));
      view.replaceChildren(cur = build(page));
    }
    letters(); paint();
    if (onDraw) onDraw(cur);
  }

  async function goTo(target) {
    if (!L) return;
    target = Math.max(0, Math.min(pages() - 1, target));
    if (sliding) { queued = target; return; }
    if (target === page) return;
    const dir = target > page ? 1 : -1, old = cur, next = build(target);
    view.appendChild(next);
    if (onDraw) onDraw(next);
    if (reduce()) { old.remove(); cur = next; page = target; paint(); return; }
    sliding = true;
    const dist = L.w + gapX, dur = 600, easing = 'cubic-bezier(.22,.8,.2,1)';
    paint(target);
    const anims = [
      old.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-dir * dist}px)` }], { duration: dur, easing, fill: 'forwards' }),
      next.animate([{ transform: `translateX(${dir * dist}px)` }, { transform: 'translateX(0)' }], { duration: dur, easing, fill: 'backwards' }),
    ];
    // columns trail the leading edge a little and catch up, like Music's pages
    [...next.children].forEach((c, i) => {
      const j = dir > 0 ? i % L.cols : L.cols - 1 - (i % L.cols);
      if (j) c.animate([{ transform: `translateX(${dir * j * 14}px)` }, { transform: 'none' }], { duration: dur, easing, fill: 'backwards' });
    });
    await Promise.all(anims.map((a) => a.finished.catch(() => {})));
    old.remove(); cur = next; page = target; sliding = false;
    paint();
    const q = queued; queued = null;
    if (q != null && q !== page) goTo(q);
  }

  prevB.addEventListener('click', () => goTo(page - 1));
  nextB.addEventListener('click', () => goTo(page + 1));
  // click or drag along the bar to jump; letters jump to their page
  const fromX = (x) => { const r = bar.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (x - r.left) / r.width)); return Math.round(f * (pages() - 1)); };
  let dragging = false;
  bar.addEventListener('pointerdown', (e) => { dragging = true; bar.setPointerCapture(e.pointerId); const s = e.target.closest('.rl'); goTo(s ? Number(s.dataset.page) : fromX(e.clientX)); });
  bar.addEventListener('pointermove', (e) => {
    const r = bar.getBoundingClientRect(); bar.style.setProperty('--hx', (e.clientX - r.left) + 'px');
    if (dragging) goTo(fromX(e.clientX));
  });
  bar.addEventListener('pointerup', () => { dragging = false; });
  // a sideways swipe on a trackpad, or the arrow keys, turn the page
  let wheelAt = 0;
  view.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.5 || Math.abs(e.deltaX) < 12) return;
    e.preventDefault();
    const now = performance.now(); if (now - wheelAt < 450) return; wheelAt = now;
    goTo(page + (e.deltaX > 0 ? 1 : -1));
  }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if (!el.offsetParent || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], .search, .settings:not([hidden])')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); goTo(page + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(page - 1); }
  });
  let rt = 0;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (el.offsetParent) relayout(); }, 150); });

  return {
    el,
    // new contents; keeps your place when `keep` is true (for example after a tile-size change)
    set(items, keep = false) { const at = keep && L ? page * L.per : 0; list = items || []; if (el.offsetParent) relayout(at); else { page = 0; L = null; view.replaceChildren(); } },
    relayout: () => relayout(),
    redrawIfNeeded() { if (el.offsetParent && (!L || !cur)) relayout(); },
    goToItem(i) { if (L) goTo(Math.floor(i / L.per)); },
  };
}

// Settings → Browsing: 'pages' (side to side) or 'scroll' (up and down) for each library.
const LAYOUT_DEFAULT = { music: 'pages', movies: 'scroll', tv: 'scroll' };
export function getLayout(lib) {
  try { const v = JSON.parse(localStorage.getItem('player.layout') || '{}'); return v[lib] === 'pages' || v[lib] === 'scroll' ? v[lib] : LAYOUT_DEFAULT[lib]; } catch { return LAYOUT_DEFAULT[lib]; }
}
export function setLayout(lib, mode) {
  let v = {}; try { v = JSON.parse(localStorage.getItem('player.layout') || '{}') || {}; } catch { /* start afresh */ }
  v[lib] = mode;
  try { localStorage.setItem('player.layout', JSON.stringify(v)); } catch { /* private window */ }
}
