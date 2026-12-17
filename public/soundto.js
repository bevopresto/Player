// "Sound to": choose where a film or episode's sound goes (for example the Powernode in the study), and how much to
// hold the picture back so the lips still match. The choice is remembered, and so is the delay for each place.
const KEY = 'player.videoSound';
const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return { device: v.device || '', delays: v.delays || {}, boost: !!v.boost, win: v.win || 'full' }; } catch { return { device: '', delays: {}, boost: false, win: 'full' }; } };
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* fine */ } };

let devices = null, devicesAt = 0; // { pc: [{ id, name }], nodes: [{ id, name }] }, remembered for a few seconds only
function loadDevices(force = false) {
  if (devices && !force && Date.now() - devicesAt < 8000) return Promise.resolve(devices);
  return fetch('/video/devices').then((r) => r.json()).then((j) => { devicesAt = Date.now(); return (devices = { pc: j.devices || [], nodes: j.nodes || [], delays: j.delays || {} }); }).catch(() => devices || { pc: [], nodes: [] });
}

// What to send with a play request.
export function soundChoice() {
  const s = load();
  const base = s.device ? { audioDevice: s.device, audioDelay: Number(s.delays[s.device]) || 0, dialogueBoost: !!s.boost && s.device.startsWith('node:') } : { audioDevice: '', audioDelay: 0 };
  return { ...base, window: s.win };
}

export function soundHtml() {
  return `<div class="mv-snd">
    <label class="mv-pick mv-snd-winrow">Window <select class="mv-snd-win"><option value="full">Full screen</option><option value="corner">Small corner, on top</option><option value="window">Normal window</option></select></label>
    <p class="mv-dim mv-snd-winnote" hidden>In the player: F = full screen, T = keep on top. Drag the edges to resize.</p>
    <label class="mv-pick">Sound to <select class="mv-snd-dev"><option value="">PC speakers (usual)</option></select></label>
    <label class="mv-pick mv-snd-lag" hidden><span class="mv-snd-l">Sound lag</span><span class="mv-snd-in"><input class="mv-snd-delay" type="number" min="-5" max="15" step="0.1" inputmode="decimal"> <span>seconds</span></span></label>
    <label class="mv-pick mv-snd-boost" hidden title="Turns the centre speaker (voices) up in the stereo mix sent to the speaker. Takes effect next time you press play."><span class="mv-snd-l">Dialogue boost</span><span class="mv-snd-in"><input type="checkbox" class="mv-snd-boostbox"> <small class="mv-dim">clearer voices</small></span></label>
    <p class="mv-dim mv-snd-note" hidden>Other places play ordinary stereo, not “untouched” HD sound. A network speaker starts a few seconds after you press play, while it fills up. If the lips are behind or ahead, nudge the number — it changes live while the film plays.</p>
  </div>`;
}

// Fills in the list and keeps the choice. Call after the page above has been put on screen.
export async function wireSound(box, esc) {
  const wrap = box.querySelector('.mv-snd');
  if (!wrap) return;
  const boostL = wrap.querySelector('.mv-snd-boost'), boostBox = wrap.querySelector('.mv-snd-boostbox');
  const sel = wrap.querySelector('.mv-snd-dev'), lag = wrap.querySelector('.mv-snd-lag'), inp = wrap.querySelector('.mv-snd-delay'), note = wrap.querySelector('.mv-snd-note');
  const s = load();
  const winSel = wrap.querySelector('.mv-snd-win'), winNote = wrap.querySelector('.mv-snd-winnote');
  winSel.value = s.win || 'full'; winNote.hidden = winSel.value === 'full';
  winSel.addEventListener('change', () => { s.win = winSel.value; winNote.hidden = s.win === 'full'; save(s); });
  const show = () => {
    const on = !!sel.value;
    lag.hidden = !on; note.hidden = !on;
    boostL.hidden = !sel.value.startsWith('node:');
    lockPassthrough(box);
    if (on) inp.value = String(Number(s.delays[sel.value]) || 0);
  };
  const fill = (list) => {
    const keep = sel.value || s.device || '';
    const known = [...list.pc, ...list.nodes].some((d) => d.id === keep);
    const opts = (a) => a.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
    sel.innerHTML = '<option value="">PC speakers (usual)</option>' +
      `<optgroup label="Network speakers">${list.nodes.length ? opts(list.nodes) : '<option disabled>None found yet — open this list again in a moment</option>'}</optgroup>` +
      (list.pc.length ? `<optgroup label="Other outputs on this PC">${opts(list.pc)}</optgroup>` : '') +
      (keep && !known ? `<option value="${esc(keep)}">${esc(keep.startsWith('node:') ? 'Saved speaker' : keep)} (not found right now)</option>` : '');
    sel.value = keep;
  };
  boostBox.checked = !!s.boost;
  boostBox.addEventListener('change', () => { s.boost = boostBox.checked; save(s); });
  const first = await loadDevices();
  Object.assign(s.delays, first.delays || {}); save(s);   // the helper's saved lag (changed on screen) wins
  fill(first);
  show();
  // while a film plays, follow the lag changed with the on-screen buttons
  const follow = setInterval(async () => {
    if (!document.body.contains(wrap)) return clearInterval(follow);
    if (document.activeElement === inp) return;
    try {
      const st = await (await fetch('/video/status')).json();
      if (st.playing && st.sound && st.sound === sel.value && typeof st.lag === 'number' && Number(inp.value) !== st.lag) { inp.value = String(st.lag); s.delays[st.sound] = st.lag; save(s); }
    } catch { /* fine */ }
  }, 1500);
  // look again whenever the list is opened, so speakers that turn up later (or after a restart) appear
  sel.addEventListener('mousedown', () => { loadDevices(true).then(fill); });
  sel.addEventListener('change', () => { s.device = sel.value; save(s); show(); });
  inp.addEventListener('change', () => {
    const n = Math.max(-5, Math.min(15, Number(inp.value) || 0));
    inp.value = String(n);
    if (s.device) { s.delays[s.device] = n; save(s); }
    // if a film is playing right now, apply it at once
    fetch('/video/delay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify({ seconds: n }) }).catch(() => {});
  });
}

// While the sound goes somewhere other than the PC's usual speakers it is always decoded, so "HD sound untouched" is switched off.
export function lockPassthrough(box) {
  const other = !!load().device;
  box.querySelectorAll('.mv-play[data-mode="passthrough"]').forEach((b) => {
    if (other) { b.disabled = true; b.title = 'Not available while the sound goes to another speaker'; }
    else if (b.title.startsWith('Not available')) { b.removeAttribute('title'); b.disabled = false; }
  });
}
