// The cast row on a film's or show's page: a photo, the actor's name and the character they play.
// Clicking someone lists everything else of theirs on the Plex server (see search.js openPerson).
export function castHtml(cast, esc, api) {
  if (!cast || !cast.length) return '';
  const face = (c) => (c.thumb
    ? `<img loading="lazy" alt="" src="${esc(api.posterUrl(c.thumb, 160))}" data-direct="${esc(c.thumb)}">`
    : `<span class="cr-initial">${esc((c.name || '?').trim().charAt(0))}</span>`);
  return `<section class="cr" aria-label="Cast"><h3 class="cr-h">Cast</h3><div class="cr-wrap"><button type="button" class="cr-arrow prev" aria-label="Earlier cast" hidden>‹</button><div class="cr-row">${cast.slice(0, 30).map((c, i) =>
    `<button type="button" class="cr-p" data-i="${i}" title="Other films and shows with ${esc(c.name)}"><span class="cr-face">${face(c)}</span>`
    + `<b>${esc(c.name)}</b>${c.role ? `<small>${esc(c.role)}</small>` : ''}</button>`).join('')}</div><button type="button" class="cr-arrow next" aria-label="More cast" hidden>›</button></div></section>`;
}
export function wireCast(container, cast, onPerson) {
  const row = container.querySelector('.cr'); if (!row) return;
  // if Plex can't resize an actor's photo, load it straight from where it lives
  row.querySelectorAll('img[data-direct]').forEach((img) => img.addEventListener('error', () => {
    const d = img.dataset.direct; img.removeAttribute('data-direct');
    if (d && /^https?:/.test(d)) img.src = d; else img.replaceWith(Object.assign(document.createElement('span'), { className: 'cr-initial', textContent: '·' }));
  }, { once: true }));
  let dragged = false;
  row.addEventListener('click', (e) => { if (dragged) { dragged = false; return; } const b = e.target.closest('.cr-p'); if (b && onPerson) onPerson(cast[Number(b.dataset.i)]); });
  // the little arrows at each end: shown only when there is more to see that way
  const strip = row.querySelector('.cr-row'), prev = row.querySelector('.cr-arrow.prev'), next = row.querySelector('.cr-arrow.next');
  const paint = () => {
    prev.hidden = strip.scrollLeft < 4;
    next.hidden = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;
  };
  const step = (dir) => strip.scrollBy({ left: dir * Math.max(200, strip.clientWidth * 0.8), behavior: 'smooth' });
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  strip.addEventListener('scroll', paint, { passive: true });
  window.addEventListener('resize', paint);
  requestAnimationFrame(paint);
  row.querySelectorAll('img').forEach((img) => img.addEventListener('load', paint, { once: true }));

  // Grab and fling with the mouse: the row follows the hand, then glides on and eases to a stop.
  const calm = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let down = null, glide = 0;
  strip.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    cancelAnimationFrame(glide); strip.classList.remove('gliding');
    down = { x: e.clientX, left: strip.scrollLeft, t: performance.now(), v: 0, lastX: e.clientX, moved: false, id: e.pointerId };
  });
  strip.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x;
    if (!down.moved && Math.abs(dx) < 6) return;
    if (!down.moved) { down.moved = true; strip.setPointerCapture(e.pointerId); strip.classList.add('grabbing'); }
    const now = performance.now(), dt = Math.max(1, now - down.t);
    down.v = 0.8 * ((down.lastX - e.clientX) / dt) + 0.2 * down.v;   // pixels per millisecond, smoothed
    down.lastX = e.clientX; down.t = now;
    strip.scrollLeft = down.left - dx;
  });
  const up = (e) => {
    if (!down || e.pointerId !== down.id) return;
    const d = down; down = null;
    strip.classList.remove('grabbing');
    if (!d.moved) return;
    dragged = true; setTimeout(() => { dragged = false; }, 0);   // the release isn't a click on a face
    if (calm() || performance.now() - d.t > 80) return;           // held still before letting go: no glide
    let v = d.v * 16, last = performance.now();                   // pixels per frame
    strip.classList.add('gliding');
    const run = (now) => {
      const f = Math.min(3, (now - last) / 16); last = now;
      strip.scrollLeft += v * f; v *= Math.pow(0.94, f);
      if (Math.abs(v) > 0.3) glide = requestAnimationFrame(run); else strip.classList.remove('gliding');
    };
    glide = requestAnimationFrame(run);
  };
  strip.addEventListener('pointerup', up);
  strip.addEventListener('pointercancel', up);
  strip.addEventListener('dragstart', (e) => e.preventDefault());
}
