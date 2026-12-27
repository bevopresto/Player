// "Sound to": choose where a film or episode's sound goes (for example the Powernode in the study), and how much to
// hold the picture back so the lips still match. The choice is remembered, and so is the delay for each place.
const KEY = 'player.videoSound';
const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return { device: v.device || '', delays: v.delays || {}, boost: !!v.boost, win: v.win || 'full', start: typeof v.start === 'string' ? v.start : 'last' }; } catch { return { device: '', delays: {}, boost: false, win: 'full' }; } };
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* fine */ } };

let devices = null, devicesAt = 0; // { pc: [{ id, name }], nodes: [{ id, name }] }, remembered for a few seconds only
function loadDevices(force = false) {
  if (devices && !force && Date.now() - devicesAt < 8000) return Promise.resolve(devices);
  return fetch('/video/devices').then((r) => r.json()).then((j) => { devicesAt = Date.now(); return (devices = { pc: j.devices || [], nodes: j.nodes || [], delays: j.delays || {} }); }).catch(() => devices || { pc: [], nodes: [] });
}

// Settings → "Film sound": where films start. 'last' (the last one used), '' (Default) or a particular output.
export function getSoundStart() { return load().start; }
export function setSoundStart(v) { const s = load(); s.start = v; save(s); }
export function soundDevices(force) { return loadDevices(force); }

// The film window choice (full screen / corner / normal), now set in Settings.
export function getWindowMode() { return load().win || 'full'; }
export function setWindowMode(v) { const s = load(); s.win = v; save(s); }

// What to send with a play request.
export function soundChoice() {
  const s = load();
  const base = s.device ? { audioDevice: s.device, audioDelay: Number(s.delays[s.device]) || 0, dialogueBoost: !!s.boost && s.device.startsWith('node:') } : { audioDevice: '', audioDelay: 0 };
  return { ...base, window: s.win };
}

export function soundHtml() {
  return `<div class="mv-snd">
    <label class="mv-pick">Sound to <select class="mv-snd-dev"><option value="">Default</option></select></label>
    <label class="mv-pick mv-snd-lag" hidden><span class="mv-snd-l">Sound lag</span><span class="mv-snd-in"><input class="mv-snd-delay" type="number" min="-5" max="15" step="0.1" inputmode="decimal"> <span>seconds</span></span></label>
    <label class="mv-pick mv-snd-boost" hidden title="Turns the centre speaker (voices) up in the stereo mix sent to the speaker. Takes effect next time you press play."><span class="mv-snd-l">Dialogue boost</span><span class="mv-snd-in"><input type="checkbox" class="mv-snd-boostbox"> <small class="mv-dim">clearer voices</small></span></label>
    <p class="mv-dim mv-snd-note" hidden>Network and AirPlay speakers play ordinary stereo, not “untouched” HD sound; an amplifier plugged into this computer can take it. A network speaker starts a few seconds after you press play, while it fills up. If the lips are behind or ahead, nudge the number — it changes live while the film plays.</p>
  </div>`;
}

// Fills in the list and keeps the choice. Call after the page above has been put on screen.
export async function wireSound(box, esc) {
  const wrap = box.querySelector('.mv-snd');
  if (!wrap) return;
  const boostL = wrap.querySelector('.mv-snd-boost'), boostBox = wrap.querySelector('.mv-snd-boostbox');
  const sel = wrap.querySelector('.mv-snd-dev'), lag = wrap.querySelector('.mv-snd-lag'), inp = wrap.querySelector('.mv-snd-delay'), note = wrap.querySelector('.mv-snd-note');
  const s = load();
  const show = () => {
    const on = !!sel.value;
    lag.hidden = !on; note.hidden = !on;
    boostL.hidden = !sel.value.startsWith('node:');
    lockPassthrough(box);
    if (on) inp.value = String(Number(s.delays[sel.value]) || 0);
  };
  let first_ = true;
  const fill = (list) => {
    const all = [...list.pc, ...list.nodes];
    let keep = sel.value || s.device || '';
    if (first_) {   // when the page opens: start where Settings says, and fall back to Default if that output isn't there now
      first_ = false;
      keep = s.start === 'last' ? (s.device || '') : s.start;
      if (keep && all.length && !all.some((d) => d.id === keep)) keep = '';   // (an empty list means the helper couldn't look: leave it)
      if (s.device !== keep) { s.device = keep; save(s); }
    }
    const known = all.some((d) => d.id === keep);
    const opts = (a) => a.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
    sel.innerHTML = '<option value="">Default</option>' +
      `<optgroup label="Network speakers">${list.nodes.length ? opts(list.nodes) : '<option disabled>None found yet — open this list again in a moment</option>'}</optgroup>` +
      (list.pc.length ? `<optgroup label="Other outputs on this computer">${opts(list.pc)}</optgroup>` : '') +
      (keep && !known ? `<option value="${esc(keep)}">${esc(keep.startsWith('node:') ? 'Saved speaker' : keep)} (not found right now)</option>` : '');
    sel.value = keep;
    lockPassthrough(box);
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

// "HD sound untouched" works on the PC's own outputs, including an amplifier on HDMI or optical. Network speakers and
// virtual outputs (AirPlay and the like) only take decoded sound, so the button is switched off for those.
export const VIRTUAL_OUT = /airplay|airfoil|airparrot|virtual|cable|voicemeeter|bluetooth|hands-free|steam streaming/i;
export function lockPassthrough(box) {
  const dev = load().device || '';
  const sel = box.querySelector('.mv-snd-dev'), opt = sel && sel.selectedOptions[0];
  const other = dev.startsWith('node:') || (!!dev && VIRTUAL_OUT.test(`${dev} ${opt ? opt.textContent : ''}`));
  box.querySelectorAll('.mv-play[data-mode="passthrough"]').forEach((b) => {
    if (other) { b.disabled = true; b.title = 'Not available on this speaker: it only takes decoded sound'; }
    else if (b.title.startsWith('Not available')) { b.removeAttribute('title'); b.disabled = false; }
  });
}
