// Settings: a panel that slides in from the right (the gear button in the top bar).
// Most choices are remembered in this window's storage, as before; the art keys are saved by the helper.
// Changing something sends a 'player:settings' event so open pages can react (for example, stop a trailer).
import { continueLibs } from './plex.js';
import { getLayout, setLayout } from './pagedgrid.js';
import { getWindowMode, setWindowMode, getSoundStart, setSoundStart, soundDevices } from './soundto.js';

const get = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };
const changed = (key) => window.dispatchEvent(new CustomEvent('player:settings', { detail: { key } }));

export function initSettings({ getApi, getServer, esc, engineBox, signOutBtn, onContinueChange }) {
  const root = document.getElementById('settings');
  const btn = document.getElementById('settingsBtn');
  const body = root.querySelector('.st-body');
  const $ = (s) => body.querySelector(s);

  const seg = (name, opts, value) => `<div class="seg st-seg" role="radiogroup" data-seg="${name}" style="grid-template-columns:repeat(${opts.length},1fr)">${
    opts.map(([v, l]) => `<button type="button" role="radio" data-v="${v}" aria-checked="${v === value}">${l}</button>`).join('')}</div>`;
  const sw = (name, on) => `<button type="button" class="st-sw" role="switch" data-sw="${name}" aria-checked="${on}"><span></span></button>`;
  const row = (title, note, control, cls = '') => `<div class="st-row ${cls}"><div class="st-txt"><b>${title}</b>${note ? `<span>${note}</span>` : ''}</div><div class="st-ctl">${control}</div></div>`;

  body.innerHTML = `
    <section class="st-sec" data-sec="plex"><h3>Plex</h3>
      ${row('Server', '<span class="st-server"></span>', '<span class="st-signout"></span>')}
    </section>
    <section class="st-sec"><h3>Browsing</h3>
      <p class="st-note">Pages moves through a library side to side, a screenful at a time, with the letter bar underneath. Scroll runs it down the page, with the letters down the side.</p>
      ${row('Music', '', seg('layout-music', [['pages', 'Pages'], ['scroll', 'Scroll']], getLayout('music')))}
      ${row('Movies', '', seg('layout-movies', [['pages', 'Pages'], ['scroll', 'Scroll']], getLayout('movies')))}
      ${row('TV Shows', '', seg('layout-tv', [['pages', 'Pages'], ['scroll', 'Scroll']], getLayout('tv')))}
    </section>
    <section class="st-sec"><h3>Films and TV</h3>
      ${row('Film window', 'Where films and episodes open. In the player, F is full screen and T keeps it on top.', seg('win', [['full', 'Full screen'], ['corner', 'Corner'], ['window', 'Window']], getWindowMode()), 'wide')}
      ${row('Film sound', 'Where films and episodes send their sound when you open them. You can still change it on each film’s page. If the chosen output isn’t found, Default is used.', '<select class="st-select st-sound"><option value="last">Last used</option><option value="">Default</option></select>', 'wide')}
      ${row('Live diagnostics', 'The details shown over a film while it plays.', seg('diag', [['full', 'Full'], ['compact', 'Compact'], ['off', 'Off']], get('player.diag', 'full')), 'wide')}
      ${row('Trailers', 'Play trailers on the banners and when you hover over a film.', sw('trailers', get('player.trailers', 'on') !== 'off'))}
      ${row('TV theme music', 'Play a show’s theme tune softly on its page.', sw('themeMusic', get('player.themeMusic', 'on') !== 'off'))}
      <div class="st-row wide st-cw"><div class="st-txt"><b>Continue watching</b><span>Which libraries appear in Continue watching on Home.</span></div><div class="st-ctl st-libs"><p class="st-note">Loading your libraries…</p></div></div>
    </section>
    <section class="st-sec"><h3>Music sound</h3>
      <p class="st-note">How music plays on this computer. The speaker and volume stay in the volume button by the player.</p>
      <div class="st-eng"></div>
    </section>
    <section class="st-sec"><h3>Look and feel</h3>
      ${row('Theme', '', seg('theme', [['dark', 'Dark'], ['light', 'Light']], document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'))}
      ${row('Motion', 'Follow computer uses fewer animations if the computer is set to reduce motion. Applies next time Player opens.', seg('motion', [['full', 'Full'], ['system', 'Follow computer']], get('player.motion', 'full') === 'system' ? 'system' : 'full'), 'wide')}
    </section>
    <section class="st-sec"><h3>Artwork</h3>
      ${row('Hide small pictures', 'Start the Edit window with pictures too small to look sharp hidden.', sw('hideSmall', get('player.hideSmallPics', 'on') !== 'off'))}
      <div class="st-row wide"><div class="st-txt"><b>Art sources</b><span>Free keys used by “Find better art” for films and shows: TMDB (themoviedb.org → Settings → API) and fanart.tv (your profile → API). They stay on this computer.</span></div>
        <div class="st-ctl st-keys">
          <label>TMDB key <input class="st-k-tmdb" type="password" autocomplete="off" placeholder="paste to add or replace"></label>
          <label>fanart.tv key <input class="st-k-fanart" type="password" autocomplete="off" placeholder="paste to add or replace"></label>
          <div class="st-keysbar"><span class="st-keysstate"></span><button type="button" class="btn primary st-keyssave">Save keys</button></div>
        </div></div>
    </section>
    <section class="st-sec"><h3>About</h3>
      ${row('Player', '<span class="st-ver">Running in a web browser</span>', '<button type="button" class="btn ghost st-check" hidden>Check for updates</button>')}
      <p class="st-note st-upd" hidden></p>
      ${row('Data folder', 'Settings, sign-in and diary files (handy when something goes wrong).', '<button type="button" class="btn ghost st-data" hidden>Open</button>')}
    </section>`;

  // the existing pieces move in: Sign out, and the music playback engine from the volume pop-up
  if (signOutBtn) $('.st-signout').appendChild(signOutBtn);
  if (engineBox) $('.st-eng').appendChild(engineBox);

  // segmented choices
  body.querySelectorAll('.st-seg').forEach((g) => g.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    g.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    const v = b.dataset.v, name = g.dataset.seg;
    if (name.startsWith('layout-')) { setLayout(name.slice(7), v); changed('layout'); return; }
    if (name === 'win') setWindowMode(v);
    else if (name === 'diag') set('player.diag', v);
    else if (name === 'motion') { set('player.motion', v); document.documentElement.dataset.motion = v; }
    else if (name === 'theme') {
      if ((document.documentElement.getAttribute('data-theme') || 'dark') !== v) document.getElementById('themeBtn').click();
    }
    changed(name);
  }));
  // film sound: where films start
  const soundSel = $('.st-sound');
  soundSel.addEventListener('change', () => { setSoundStart(soundSel.value); changed('soundStart'); });
  async function fillSound() {
    const cur = getSoundStart();
    let list = { pc: [], nodes: [] };
    try { list = await soundDevices(true); } catch { /* the two basic choices still work */ }
    const opt = (d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`;
    soundSel.innerHTML = '<option value="last">Last used</option><option value="">Default</option>' +
      (list.nodes.length ? `<optgroup label="Network speakers">${list.nodes.map(opt).join('')}</optgroup>` : '') +
      (list.pc.length ? `<optgroup label="Outputs on this computer">${list.pc.map(opt).join('')}</optgroup>` : '');
    if (cur && cur !== 'last' && ![...list.pc, ...list.nodes].some((d) => d.id === cur)) soundSel.insertAdjacentHTML('beforeend', `<option value="${esc(cur)}">${esc(cur.startsWith('node:') ? 'Saved speaker' : cur)} (not found right now)</option>`);
    soundSel.value = cur;
  }

  // on/off switches
  const KEYS = { trailers: 'player.trailers', themeMusic: 'player.themeMusic', hideSmall: 'player.hideSmallPics' };
  body.querySelectorAll('.st-sw').forEach((s) => s.addEventListener('click', () => {
    const on = s.getAttribute('aria-checked') !== 'true';
    s.setAttribute('aria-checked', String(on));
    set(KEYS[s.dataset.sw], on ? 'on' : 'off');
    changed(s.dataset.sw);
  }));

  // Continue watching: tick the film and TV libraries to include
  async function fillLibs() {
    const box = $('.st-libs'), api = getApi();
    if (!api) { box.innerHTML = '<p class="st-note">Sign in to Plex first.</p>'; return; }
    try {
      const all = (await api.videoSections()).filter((d) => d.type === 'movie' || d.type === 'show');
      const { mainMovies, tv } = await api.homeSections();
      const chosen = continueLibs();
      const on = new Set(chosen.length ? chosen : [mainMovies, tv].filter(Boolean).map((d) => String(d.key)));
      box.innerHTML = all.map((d) => `<label class="st-lib"><input type="checkbox" value="${esc(String(d.key))}"${on.has(String(d.key)) ? ' checked' : ''}> ${esc(d.title)} <i>${d.type === 'show' ? 'TV' : 'Films'}</i></label>`).join('') || '<p class="st-note">No film or TV libraries found.</p>';
      box.querySelectorAll('input').forEach((cb) => cb.addEventListener('change', () => {
        const keys = [...box.querySelectorAll('input:checked')].map((x) => x.value);
        set('player.continueLibs', JSON.stringify(keys));
        changed('continueLibs'); onContinueChange && onContinueChange();
      }));
    } catch { box.innerHTML = '<p class="st-note">Couldn’t read your libraries from Plex.</p>'; }
  }

  // Art sources
  const keyState = (k) => { $('.st-keysstate').textContent = [k.tmdb ? 'TMDB key saved ✓' : 'No TMDB key yet', k.fanart ? 'fanart.tv key saved ✓' : 'no fanart.tv key yet'].join(' · '); };
  async function fillKeys() { const api = getApi(); if (!api || !api.artKeys) return; try { keyState(await api.artKeys()); } catch { /* helper too old */ } }
  $('.st-keyssave').addEventListener('click', async () => {
    const api = getApi(); if (!api) return;
    const tk = $('.st-k-tmdb').value.trim(), fk = $('.st-k-fanart').value.trim();
    if (!tk && !fk) { $('.st-keysstate').textContent = 'Paste a key first.'; return; }
    const b = {}; if (tk) b.tmdb = tk; if (fk) b.fanart = fk;
    try { const k = await api.saveArtKeys(b); $('.st-k-tmdb').value = ''; $('.st-k-fanart').value = ''; keyState(k); }
    catch (err) { $('.st-keysstate').textContent = err.message; }
  });

  // About (only the installed app can check for updates or open its folder)
  const app = window.playerApp;
  if (app) {
    app.version().then((v) => { $('.st-ver').textContent = `Version ${v}`; }).catch(() => {});
    $('.st-check').hidden = false; $('.st-data').hidden = false;
    $('.st-data').addEventListener('click', () => app.openData());
    $('.st-check').addEventListener('click', async () => {
      const b = $('.st-check'), note = $('.st-upd');
      b.disabled = true; b.textContent = 'Checking…';
      let r; try { r = await app.checkNow(); } catch { r = { state: 'error' }; }
      b.disabled = false; b.textContent = 'Check for updates';
      note.hidden = false;
      note.textContent = {
        latest: 'You have the latest version.',
        downloading: `Version ${r.version} is downloading. A pink “Restart to update” button appears when it’s ready.`,
        ready: `Version ${r.version} is ready. Use the pink button at the bottom right to restart into it.`,
        available: `Version ${r.version} is available. Use the pink button at the bottom right to download it.`,
        dev: 'This copy isn’t the installed app, so it doesn’t update itself.',
      }[r.state] || 'Couldn’t reach GitHub just now. Try again later.';
    });
  }

  // open and close
  let lastFocus = null;
  function open() {
    $('.st-server').textContent = getServer() ? `Connected to ${getServer()}` : 'Not connected';
    fillLibs(); fillKeys(); fillSound();
    const th = body.querySelector('[data-seg="theme"]'), cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    th.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.v === cur)));
    lastFocus = document.activeElement;
    root.hidden = false;
    requestAnimationFrame(() => root.classList.add('open'));
    btn.setAttribute('aria-expanded', 'true');
    root.querySelector('.st-close').focus({ preventScroll: true });
  }
  function close() {
    if (root.hidden) return;
    root.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    setTimeout(() => { if (!root.classList.contains('open')) root.hidden = true; }, 260);
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }
  btn.addEventListener('click', () => (root.hidden ? open() : close()));
  root.querySelector('.st-close').addEventListener('click', close);
  root.querySelector('.st-scrim').addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !root.hidden) { e.stopPropagation(); close(); } }, true);
  if (signOutBtn) signOutBtn.addEventListener('click', close);
  return { open, close, get isOpen() { return !root.hidden; } };
}
