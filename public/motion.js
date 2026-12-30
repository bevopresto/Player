// Small shared movements.

const calm = () => (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

// Tiles arriving in a ripple: the first few dozen tiles in a box fade up one after another.
export function ripple(box, { max = 42, step = 24 } = {}) {
  if (!box || calm()) return;
  const tiles = [...box.children].filter((n) => n.classList && n.classList.contains('mv-card')).slice(0, max);
  tiles.forEach((t, i) => {
    t.style.setProperty('--ri', i);
    t.style.setProperty('--rstep', step + 'ms');
    t.classList.remove('rin'); void t.offsetWidth;   // start again if it was already running
    t.classList.add('rin');
    t.addEventListener('animationend', () => t.classList.remove('rin'), { once: true });
  });
}

// Grab and fling a sideways-scrolling row with the mouse: it follows the hand, then glides on and eases to a stop.
// A drag doesn't count as a click on whatever was under the mouse.
export function fling(strip) {
  if (!strip || strip.dataset.fling) return;
  strip.dataset.fling = '1';
  let down = null, glide = 0, justDragged = false;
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
    down.v = 0.8 * ((down.lastX - e.clientX) / dt) + 0.2 * down.v;
    down.lastX = e.clientX; down.t = now;
    strip.scrollLeft = down.left - dx;
  });
  const up = (e) => {
    if (!down || e.pointerId !== down.id) return;
    const d = down; down = null;
    strip.classList.remove('grabbing');
    if (!d.moved) return;
    justDragged = true; setTimeout(() => { justDragged = false; }, 0);
    if (calm() || performance.now() - d.t > 80) return;
    let v = d.v * 16, last = performance.now();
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
  strip.addEventListener('click', (e) => { if (justDragged) { e.stopPropagation(); e.preventDefault(); justDragged = false; } }, true);
  strip.addEventListener('dragstart', (e) => e.preventDefault());
}
