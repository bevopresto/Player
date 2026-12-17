// Measures the real pixel size of the pictures Plex offers (posters, banners, covers), so small ones can be labelled and hidden.
// Plex's list doesn't say how big each picture is, so each one is loaded once in full and measured. Sizes are remembered.
const KEY = 'player.picSizes';
let store = null;
function load() {
  if (store) return store;
  try { store = new Map(Object.entries(JSON.parse(localStorage.getItem(KEY) || '{}'))); } catch { store = new Map(); }
  return store;
}
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const all = [...load().entries()];
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(all.slice(-3000))));   // keep the most recent 3,000
    } catch { /* storage full or blocked: sizes just aren't remembered */ }
  }, 400);
}
export function knownSize(thumb) { const v = load().get(thumb); return v ? { w: v[0], h: v[1] } : null; }

// The full picture, not Plex's shrunken copy: a picture Plex already has comes through the helper, an online one directly.
const fullUrl = (thumb) => (String(thumb).startsWith('/') ? '/plex' + thumb : thumb);

const queue = []; let active = 0;
const LIMIT = 4;
function pump() {
  while (active < LIMIT && queue.length) {
    const job = queue.shift();
    if (job.cancelled()) { job.done(null); continue; }
    active++;
    const img = new Image();
    let finished = false;
    const end = (v) => { if (finished) return; finished = true; active--; clearTimeout(t); img.src = ''; job.done(v); pump(); };
    const t = setTimeout(() => end(null), 20000);
    img.onload = () => end(img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : null);
    img.onerror = () => end(null);
    img.decoding = 'async';
    img.src = fullUrl(job.thumb);
  }
}
// Calls back with {w, h} (or null if it couldn't be measured). cancelled() lets a closed window skip what's still waiting.
export function measure(thumb, cancelled, cb) {
  const k = knownSize(thumb);
  if (k) { cb(k); return; }
  queue.push({ thumb, cancelled, done: (v) => { if (v) { load().set(thumb, [v.w, v.h]); save(); } cb(v); } });
  pump();
}
