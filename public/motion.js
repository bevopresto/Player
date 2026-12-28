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
