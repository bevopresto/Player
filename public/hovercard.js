// A bigger card that opens over the page when you rest the mouse on a film in the catalogue.
// It plays the film's trailer (muted) as a small banner and lists the title, year, length, picture and sound.
//
//   const hc = createHoverCard({ esc, getApi, getFilm, badges, onOpen })
//   hc.attach(gridElement)   -> watches that grid's .mv-card tiles
//   hc.hide()                -> close it now (call when the page changes)
import { trimBars } from './letterbox.js';
export function createHoverCard({ esc, getApi, getFilm, badges, onOpen, onShow }) {
  const el = document.createElement('div');
  el.className = 'mv-hc';
  el.hidden = true;
  document.body.appendChild(el);
  let timer = 0, hideTimer = 0, closeTimer = 0, cur = null, vid = null, token = 0;
  const trailersOn = () => { try { return localStorage.getItem('player.trailers') !== 'off'; } catch { return true; } };

  function stopVideo() {
    clearTimeout(vidTimer);
    if (!vid) return;
    const v = vid; vid = null;
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* already gone */ }
    v.remove();
  }
  let vidTimer = 0;
  async function playTrailer(f, my) {
    const urls = await getApi().trailerUrls(f.id, f.trailer);
    const media = el.querySelector('.hc-media');
    if (my !== token || !media) return;
    const tryAt = (i) => {
      if (my !== token || i >= urls.length) return;
      const v = document.createElement('video');
      v.className = 'hc-video'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('aria-hidden', 'true');
      v.addEventListener('playing', () => { if (vid === v && !v.dataset.trim) { v.dataset.trim = '1'; trimBars(v).then(() => { if (vid === v) { v.classList.add('on'); const b = el.querySelector('.hc-snd'); if (b) b.hidden = false; } }); } });
      v.addEventListener('ended', () => { if (vid === v) v.classList.remove('on'); });
      const fail = () => { if (vid !== v) return; vid = null; v.remove(); tryAt(i + 1); };
      v.addEventListener('error', fail);
      vid = v;
      media.insertBefore(v, media.firstChild);
      v.src = urls[i];
      v.play().catch(fail);
    };
    tryAt(0);
  }

  function hide() {
    clearTimeout(timer); clearTimeout(hideTimer);
    token++; cur = null;
    stopVideo();
    if (el.hidden) return;
    el.classList.remove('on');                 // fade and shrink away, then clear it out
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { el.hidden = true; el.innerHTML = ''; }, 260);
  }

  function show(cardEl, f) {
    const api = getApi();
    const my = ++token;
    cur = cardEl;
    clearTimeout(closeTimer);
    const glide = !el.hidden && el.classList.contains('on');   // moving from one film straight to another
    if (onShow) onShow();
    const best = f.versions && f.versions[0];
    const run = f.duration ? `${Math.floor(f.duration / 3600)} hr ${Math.round((f.duration % 3600) / 60)} min` : '';
    const meta = [f.year || '', run, f.rating].filter(Boolean).join('  ·  ');
    const art = f.art ? api.artUrl(f.art, 900) : '';
    const soft = !art && f.thumb ? api.posterUrl(f.thumb, 500) : '';
    const left = f.resumeAt && f.duration && f.resumeAt < f.duration * 0.95 ? Math.min(100, (f.resumeAt / f.duration) * 100) : 0;
    el.innerHTML = `<div class="hc-media${soft ? ' soft' : ''}" style="${art || soft ? `background-image:url('${esc(art || soft)}')` : ''}">
        <button type="button" class="hc-snd" aria-label="Sound on or off" hidden>🔇</button>
        ${left ? `<span class="hc-prog"><i style="width:${left.toFixed(1)}%"></i></span>` : ''}
      </div>
      <div class="hc-body">
        <h3 class="hc-title">${esc(f.title)}</h3>
        ${meta ? `<p class="hc-meta">${esc(meta)}</p>` : ''}
        ${best && best.width ? `<div class="mv-icons">${badges(best)}</div>` : ''}
        ${f.summary ? `<p class="hc-sum">${esc(f.summary)}</p>` : ''}
        <button type="button" class="btn primary hc-go">${left ? '▶ Continue' : 'View film'}</button>
      </div>`;
    // place it over the tile, kept fully on screen
    const r = (cardEl.querySelector('.mv-stage') || cardEl).getBoundingClientRect();
    const w = Math.round(Math.min(440, Math.max(320, r.width * 1.7)));
    el.style.width = w + 'px';
    el.hidden = false; el.classList.toggle('glide', glide);
    if (!glide) { el.style.visibility = 'hidden'; el.classList.remove('on'); }
    const h = el.offsetHeight;
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const x = Math.max(12, Math.min(vw - w - 12, r.left + r.width / 2 - w / 2));
    const y = Math.max(64, Math.min(vh - h - 12, r.top + r.height / 2 - h / 2));
    el.style.left = x + 'px'; el.style.top = y + 'px';
    el.style.transformOrigin = `${Math.round(r.left + r.width / 2 - x)}px ${Math.round(r.top + r.height / 2 - y)}px`;
    el.style.setProperty('--s0', Math.max(0.35, Math.min(0.95, r.width / w)).toFixed(3));   // starts the size of the tile, then blooms open
    el.style.visibility = '';
    void el.offsetWidth;   // let the starting size register, then grow
    if (!glide) setTimeout(() => { if (my === token) el.classList.add('on'); }, 30);
    if (f.trailer && trailersOn()) vidTimer = setTimeout(() => playTrailer(f, my), 600);
  }

  el.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  el.addEventListener('pointerleave', () => { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 120); });
  el.addEventListener('click', (e) => {
    const snd = e.target.closest('.hc-snd');
    if (snd) { e.stopPropagation(); if (vid) { vid.muted = !vid.muted; snd.textContent = vid.muted ? '🔇' : '🔊'; } return; }
    if (!cur) return;
    const id = cur.dataset.id; hide(); onOpen(id);
  });
  window.addEventListener('scroll', hide, { passive: true });
  window.addEventListener('blur', hide);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });

  function attach(grid) {
    grid.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse') return;
      const c = e.target.closest('.mv-card');
      if (!c || c === cur) { if (c) clearTimeout(hideTimer); return; }
      clearTimeout(timer); clearTimeout(hideTimer);
      timer = setTimeout(() => { const f = getFilm(c.dataset.id); if (f && c.isConnected) { stopVideo(); show(c, f); } }, cur ? 200 : 550);
    });
    grid.addEventListener('pointerleave', () => { clearTimeout(timer); clearTimeout(hideTimer); hideTimer = setTimeout(hide, 160); });
  }
  return { attach, hide };
}
