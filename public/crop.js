// The "Crop the picture" choice on a film's or episode's page. Remembered for each film separately.
const KEY = 'player.crop';
const OPTS = [['off', 'Off'], ['auto', 'Automatic (cut away black bars)'], ['2.39', '2.39:1 (widescreen)'], ['1.85', '1.85:1'], ['1.78', '16:9'], ['1.33', '4:3']];
function all() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } }
export function cropFor(id) { const v = all()[id]; return OPTS.some(([k]) => k === v) ? v : 'off'; }
export function cropHtml() {
  return `<label class="mv-pick mv-crop">Crop the picture <select>${OPTS.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
    <p class="mv-dim mv-cropnote">Cuts black bars that are part of the picture itself. Nothing is re-encoded. In the player, C changes it.</p>`;
}
export function wireCrop(el, id) {
  const s = el.querySelector('.mv-crop select'); if (!s) return;
  s.value = cropFor(id);
  s.addEventListener('change', () => {
    const m = all();
    if (s.value === 'off') delete m[id]; else m[id] = s.value;
    try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* fine */ }
  });
}
export function cropValue(el) { const s = el.querySelector('.mv-crop select'); return s ? s.value : 'off'; }
