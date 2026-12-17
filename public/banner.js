// The big picture across the top of the Movies and TV Shows pages (the same look as Home's banner).
// It shows whichever tile you point at: that film's (or show's) background art, with its title and blurb over it.
//
//   const banner = createBanner({ root, esc, getApi })
//   banner.el          -> the element to place at the top of the page
//   banner.set(item)   -> { key, art, thumb, kicker, title, meta, extra (html), summary }
//   banner.measure()   -> call when the page is shown, so the picture can run up behind the top bar
//   banner.hidden = true/false
import { trimBars } from './letterbox.js';
export function createBanner({ root, esc, getApi }) {
  const el = document.createElement('div');
  el.className = 'hm-hero mv-banner';
  el.innerHTML = '<div class="hm-art a"></div><div class="hm-art b"></div><div class="hm-shade"></div><div class="hm-copy"></div>';
  let layer = 0, shown = null, token = 0, vid = null, trailTimer = 0;
  const trailersOn = () => { try { return localStorage.getItem('player.trailers') !== 'off'; } catch { return true; } };
  // A short, silent trailer fades in over the picture a moment after you settle on a film.
  function stopTrailer() {
    clearTimeout(trailTimer);
    if (!vid) return;
    const v = vid; vid = null;
    v.classList.remove('on'); el.classList.remove('trailing');
    setTimeout(() => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* gone already */ } v.remove(); }, 700);
  }
  async function playTrailer(item, my) {
    const urls = await getApi().trailerUrls(item.key, item.trailer);
    if (my !== token || !trailersOn()) return;
    const tryAt = (i) => {
      if (my !== token || i >= urls.length) return;          // nothing playable: the picture stays
      const v = document.createElement('video');
      v.className = 'hm-trailer'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('aria-hidden', 'true');
      v.addEventListener('playing', () => { if (vid === v) { v.classList.add('on'); el.classList.add('trailing'); trimBars(v); } });
      v.addEventListener('ended', () => { if (vid === v) stopTrailer(); });
      const fail = () => { if (vid !== v) return; vid = null; v.remove(); el.classList.remove('trailing'); tryAt(i + 1); };   // e.g. a local file the browser can't play: try the next one
      v.addEventListener('error', fail);
      vid = v;
      el.insertBefore(v, el.querySelector('.hm-shade'));
      v.src = urls[i];
      v.play().catch(fail);
    };
    tryAt(0);
  }
  const tbtn = document.createElement('button');
  tbtn.type = 'button'; tbtn.className = 'hm-trbtn';
  const paintBtn = () => { tbtn.textContent = trailersOn() ? 'Trailers: on' : 'Trailers: off'; tbtn.setAttribute('aria-pressed', String(trailersOn())); };
  tbtn.addEventListener('click', () => { try { localStorage.setItem('player.trailers', trailersOn() ? 'off' : 'on'); } catch { /* fine */ } paintBtn(); if (!trailersOn()) stopTrailer(); });
  paintBtn(); el.appendChild(tbtn);
  const art = (n) => el.querySelector(n ? '.hm-art.b' : '.hm-art.a');

  function set(item) {
    if (!item || item.key === shown) return;
    shown = item.key;
    stopTrailer();
    const my = ++token, api = getApi();
    if (item.trailer && trailersOn()) trailTimer = setTimeout(() => playTrailer(item, my), 1500);
    const wide = item.art ? api.artUrl(item.art, 1920) : '';
    const soft = !wide && item.thumb ? api.posterUrl(item.thumb, 500) : '';
    const url = wide || soft;
    const apply = () => {
      if (my !== token) return;
      const next = layer ^ 1, cur = art(next), prev = art(layer);
      cur.style.backgroundImage = url ? `url("${url}")` : 'none';
      cur.classList.toggle('cover', !wide && !!soft);
      cur.classList.add('on'); prev.classList.remove('on');
      layer = next;
      const copy = el.querySelector('.hm-copy');
      copy.innerHTML = `${item.kicker ? `<p class="hm-kicker">${esc(item.kicker)}</p>` : ''}<h1>${esc(item.title)}</h1>${item.meta ? `<p class="hm-meta">${esc(item.meta)}</p>` : ''}${item.extra || ''}${item.summary ? `<p class="hm-sum">${esc(item.summary)}</p>` : ''}`;
      copy.classList.remove('swap'); void copy.offsetWidth; copy.classList.add('swap');
    };
    if (url) { const im = new Image(); im.onload = im.onerror = apply; im.src = url; } else apply();
  }
  // Let the picture run up behind the top bar: measure how far down the page it starts.
  function measure() {
    root.style.setProperty('--hm-pull', '0px');
    const top = root.getBoundingClientRect().top + window.scrollY;
    root.style.setProperty('--hm-pull', Math.max(0, Math.round(top)) + 'px');
  }
  return { el, set, measure, reset() { shown = null; token++; stopTrailer(); }, quiet() { token++; shown = null; stopTrailer(); }, set hidden(v) { el.hidden = !!v; if (v) stopTrailer(); }, get hidden() { return el.hidden; } };
}
