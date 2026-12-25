import { measure, knownSize } from './picsize.js';
// The Edit window, shared by the film page and the show page.
// Changes a title, year and summary in Plex, and lets you pick or upload a poster and a banner.
//
//   openEditor({ root, esc, api, getItem, type, noun, refresh, onClose })
//     getItem()  -> the film or show being edited ({ id, title, year, summary, libKey })
//     type       -> Plex's number for it: 1 = film, 2 = show
//     refresh()  -> called after every change, so the page behind can re-read and redraw itself
//     onClose(changed) -> called when the window closes
// Returns { close }.
//     music: true -> an album: the picture is a square cover, there is no banner
import { revealBtn, wireReveal } from './reveal.js';

export function openEditor({ root, esc, api, getItem, type = 1, noun = 'film', music = false, refresh, onClose }) {
  let hideSmall = true;
  try { hideSmall = localStorage.getItem('player.hideSmallPics') !== 'off'; } catch { /* fine */ }
  const item = getItem();
  if (!item) return null;
  let changed = false;
  const box = document.createElement('div');
  box.className = 'mv-edit' + (music ? ' music' : '');
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', `Edit ${noun}`);
  box.innerHTML = `<div class="mv-editcard">
      <header><h3>Edit ${noun}</h3><button type="button" class="mv-editx" aria-label="Close">×</button></header>
      <div class="mv-editbody">
        ${music ? '' : `<section class="mv-prev" aria-label="Preview">
          <div class="mv-prevbox"><div class="pv-art"></div><div class="pv-shade"></div><div class="pv-row"><div class="pv-poster"></div><div class="pv-text"><b class="pv-title"></b><span class="pv-sub"></span><i></i><i></i></div></div></div>
          <div class="mv-prevbar"><span class="pv-state"></span><button type="button" class="btn ghost back pv-reset" hidden>Undo</button><button type="button" class="btn primary pv-save" disabled>Save pictures</button></div>
        </section>`}
        ${(item.versions && item.versions.length) ? `<section class="mv-fileinfo"><span class="e-note">${item.versions.length > 1 ? 'Files in this entry' : 'File'}</span>${item.versions.map((v, i) => `<p class="mv-path">${esc(v.file || 'unknown')} ${v.file ? revealBtn(esc(item.id), i, v.file) : ''}</p>`).join('')}</section>` : ''}
        <section class="mv-editfields">
          <label class="e-f">Title<input class="e-title" type="text" autocomplete="off"></label>
          <label class="e-f e-yr">Year<input class="e-year" type="text" inputmode="numeric" maxlength="4" autocomplete="off"></label>
          <label class="e-f e-wide">Summary<textarea class="e-sum" rows="4"></textarea></label>
          <div class="e-row"><button type="button" class="btn primary e-save">Save details</button><span class="e-msg" role="status"></span></div>
        </section>
        <section class="mv-match">
          <header><h4>Plex match</h4></header>
          <p class="e-note">Plex looks up this ${noun} online. If it picked the wrong one, choose the right one here. Anything you haven’t edited yourself is replaced by the match.</p>
          <div class="e-row"><button type="button" class="btn ghost back e-matchbtn">Match…</button><button type="button" class="btn ghost back e-unmatch">Unmatch</button><span class="e-mmsg e-msg" role="status"></span></div>
          <div class="e-mpanel" hidden>
            <div class="e-mq"><input class="e-mtitle" type="text" autocomplete="off" aria-label="Title to search for">${music ? '<input class="e-martist" type="text" autocomplete="off" aria-label="Artist" placeholder="Artist">' : '<input class="e-myear" type="text" inputmode="numeric" maxlength="4" autocomplete="off" aria-label="Year" placeholder="Year">'}<button type="button" class="btn primary e-msearch">Search</button></div>
            <div class="e-mlist"></div>
          </div>
        </section>
        ${((type === 1 || type === 2) && !music) ? `<section class="mv-tmm">
          <header><h4>TinyMediaManager</h4></header>
          <p class="e-note">Reads the details TinyMediaManager saved beside this ${noun} and puts them into Plex. They are locked, so Plex won’t change them back.</p>
          <div class="e-row"><button type="button" class="btn ghost back e-tmmread">Read from TinyMediaManager</button><span class="e-tmsg e-msg" role="status"></span></div>
          <div class="e-tpanel" hidden></div>
        </section>` : ''}
        ${music ? `<section class="mv-mb">
          <header><h4>MusicBrainz lookup</h4></header>
          <p class="e-note">Searches MusicBrainz, a free online music database. You see what it found first, and choose what to copy into Plex.</p>
          <div class="e-mq"><input class="e-bt" type="text" autocomplete="off" aria-label="Album title" placeholder="Album"><input class="e-ba" type="text" autocomplete="off" aria-label="Artist" placeholder="Artist"><button type="button" class="btn primary e-bsearch">Look up</button></div>
          <span class="e-bmsg e-msg" role="status"></span>
          <div class="e-blist"></div>
          <div class="e-bpanel" hidden></div>
        </section>` : ''}
        <section class="mv-pics" data-kind="poster"><header><h4>${music ? 'Cover' : 'Poster'}</h4><button type="button" class="btn ghost back pv-find" data-pic="poster" title="Search ${music ? 'Apple and the Cover Art Archive' : 'TMDB and fanart.tv'} for sharper pictures">Find better art</button>${music ? '' : '<button type="button" class="pv-keysbtn" title="Your TMDB and fanart.tv keys">Art sources</button>'}<label class="pv-small" title="Hide pictures too small to look sharp"><input type="checkbox" class="pv-hide"${hideSmall ? ' checked' : ''}> Hide small <span class="pv-sn"></span></label><label class="btn ghost back mv-up">Upload your own…<input type="file" accept="image/*" hidden></label></header><p class="pv-findmsg" hidden></p>${music ? '' : `<div class="pv-keys" hidden>
            <p class="e-note">Free keys from TMDB (themoviedb.org → Settings → API) and fanart.tv (your profile → API). They stay on this computer, in Player’s settings.</p>
            <label class="e-f">TMDB key <input class="pv-k-tmdb" type="password" autocomplete="off" placeholder="paste your TMDB API key"></label>
            <label class="e-f">fanart.tv key <input class="pv-k-fanart" type="password" autocomplete="off" placeholder="paste your fanart.tv API key"></label>
            <div class="pv-keysbar"><span class="pv-keysstate"></span><button type="button" class="btn primary pv-keyssave">Save keys</button></div>
          </div>`}<div class="mv-picgrid ${music ? 'sq' : 'tall'}"><p class="e-note">Loading from Plex…</p></div></section>
        ${music ? '' : `<section class="mv-pics" data-kind="art"><header><h4>Banner</h4><button type="button" class="btn ghost back pv-find" data-pic="art" title="Search TMDB and fanart.tv for sharper banners">Find better art</button><label class="pv-small" title="Hide pictures too small to look sharp"><input type="checkbox" class="pv-hide"${hideSmall ? ' checked' : ''}> Hide small <span class="pv-sn"></span></label><label class="btn ghost back mv-up">Upload your own…<input type="file" accept="image/*" hidden></label></header><p class="pv-findmsg" hidden></p><div class="mv-picgrid wide"><p class="e-note">Loading from Plex…</p></div></section>`}
      </div></div>`;
  root.appendChild(box);
  wireReveal(box);
  const q = (s) => box.querySelector(s);
  q('.e-title').value = item.title; q('.e-year').value = item.year || ''; q('.e-sum').value = item.summary || '';
  const say = (t, bad) => { const e = q('.e-msg'); e.textContent = t; e.classList.toggle('bad', !!bad); };
  let open = true;
  function close() {
    if (!open) return;
    open = false;
    box.remove();
    document.removeEventListener('keydown', onKey, true);
    if (onClose) onClose(changed);
  }
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
  q('.mv-editx').addEventListener('click', close);

  // Small pictures: banners under 1920 pixels wide, posters and covers under 1000 pixels tall.
  const tooSmall = (kind, s) => (kind === 'art' ? s.w < 1920 : s.h < (music ? 600 : 1000));   // album covers are usually smaller, so they get a lower bar
  const sizeText = (s) => `${s.w} × ${s.h}`;
  function paintSizes(kind) {
    const sec = box.querySelector(`[data-kind="${kind}"]`); if (!sec) return;
    const grid = sec.querySelector('.mv-picgrid'), list = grid._list || [];
    let small = 0;
    grid.querySelectorAll('.mv-pic').forEach((b) => {
      const c = list[Number(b.dataset.i)]; if (!c) return;
      const s = c.size;
      const tag = b.querySelector('.pv-sz');
      if (tag) { tag.textContent = s ? sizeText(s) : (c.sizeFailed ? '?' : '…'); }
      const isSmall = !!(s && tooSmall(kind, s));
      if (isSmall) small++;
      b.classList.toggle('small', isSmall);
      b.hidden = isSmall && hideSmall && !b.classList.contains('on') && !b.classList.contains('pick');
    });
    const sn = sec.querySelector('.pv-sn');
    if (sn) sn.textContent = small ? `(${small})` : '';
    // Largest first; pictures not measured yet keep their place at the end. Only move what is out of order, so nothing flickers.
    const btns = [...grid.querySelectorAll('.mv-pic')];
    const area = (b) => { const c = list[Number(b.dataset.i)]; return c && c.size ? c.size.w * c.size.h : -1; };
    const sorted = btns.slice().sort((a, b) => (area(b) - area(a)) || (Number(a.dataset.i) - Number(b.dataset.i)));
    if (sorted.some((b, i) => b !== btns[i])) {
      const top = grid.scrollTop;
      for (const b of sorted) grid.appendChild(b);
      grid.scrollTop = top;
    }
  }
  // The picture choices for one kind: Plex's own, plus any found online with "Find better art".
  function picSrc(kind, c) { return c.ext ? c.thumb : (kind === 'art' ? api.artUrl(c.thumb, 520) : api.posterUrl(c.thumb, 320)); }
  function drawGrid(kind, grid, list) {
    grid._list = list;
    grid.innerHTML = list.length
      ? list.map((c, i) => `<button type="button" class="mv-pic${c.selected ? ' on' : ''}${c.ext ? ' ext' : ''}" data-i="${i}" aria-pressed="${!!c.selected}"${c.ext ? ` title="${esc([c.source, c.label].filter(Boolean).join(' · '))}"` : ''}><img loading="lazy" alt="" src="${esc(picSrc(kind, c))}"><span class="pv-sz">…</span>${c.ext ? `<span class="pv-src">${esc(c.source)}</span>` : ''}</button>`).join('')
      : `<p class="e-note">Plex has nothing else to offer for this ${noun}. Use “Upload your own” or “Find better art”.</p>`;
    markPending(kind); renderPrev();
    for (const c of list) c.size = c.size || knownSize(c.full || c.thumb);
    paintSizes(kind);
    let raf = 0;
    for (const c of list) {
      if (c.size || c.sizeFailed) continue;
      measure(c.full || c.thumb, () => !open || grid._list !== list, (s) => {
        if (s) c.size = s; else c.sizeFailed = true;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (open && grid._list === list) paintSizes(kind); });
      });
    }
  }
  async function fillPics(kind) {
    const grid = box.querySelector(`[data-kind="${kind}"] .mv-picgrid`);
    try {
      const list = await api.imageChoices(item.id, kind);
      if (!open) return;
      const sel = list.find((c) => c.selected); cur[kind] = sel ? sel.thumb : '';
      drawGrid(kind, grid, list);
    } catch { if (open) grid.innerHTML = '<p class="e-note">Couldn’t get the list from Plex.</p>'; }
  }
  // "Find better art": searches artwork libraries online (Apple's iTunes store; for albums also the Cover Art Archive)
  // and adds what it finds to the choices. Picking one and saving hands Plex the picture's address; Plex fetches it.
  async function findArt(btn) {
    const pic = btn.dataset.pic === 'art' ? 'art' : 'poster';
    const sec = box.querySelector(`[data-kind="${pic}"]`), grid = sec.querySelector('.mv-picgrid');
    const t = nowItem();
    const title = (q('.e-title') && q('.e-title').value.trim()) || t.title || item.title || '';
    const kind = music ? 'album' : (type === 2 ? 'show' : 'movie');
    btn.disabled = true; const was = btn.textContent; btn.textContent = 'Searching…';
    const tell = (msg, bad) => { const n = sec.querySelector('.pv-findmsg'); n.textContent = msg; n.classList.toggle('bad', !!bad); n.hidden = !msg; };
    tell(`Searching online for “${title}”…`);
    try {
      const { list: found, notes } = await api.lookupArt(kind, title, item.artist || '', (q('.e-year') && q('.e-year').value.trim()) || t.year || item.year || '', pic, item.id);
      if (!open) return;
      const list = (grid._list || []).filter((c) => !c.ext);
      const have = new Set(list.map((c) => c.key));
      const add = found.filter((r) => !have.has(r.url)).map((r) => ({ key: r.url, thumb: r.thumb, full: r.url, ext: true, source: r.source, label: r.label, selected: false, size: r.w && r.h ? { w: r.w, h: r.h } : null }));
      drawGrid(pic, grid, list.concat(add));
      const extra = notes.filter((n) => /Art sources/.test(n));
      if (add.length) tell(`Found ${add.length} ${add.length === 1 ? 'picture' : 'pictures'} online (pink label), mixed in largest first.${hideSmall ? ' Small ones stay hidden while “Hide small” is ticked.' : ''}${extra.length ? ' ' + extra.join('. ') + '.' : ''}`);
      else tell(`Nothing found online. ${notes.join('. ')}.${notes.some((n) => /Art sources/.test(n)) ? '' : ' If the title above isn’t exactly right, correct it and search again.'}`, true);
    } catch (err) { tell(err.message || 'Couldn’t search online.', true); }
    if (open) { btn.disabled = false; btn.textContent = was; }
  }

  /* ----- picture preview: hover to look, click to choose, then Save pictures ----- */
  const cur = { poster: '', art: '' }, pend = { poster: null, art: null };
  let hov = null;
  const fromArtSite = (t) => /^https:\/\/[^/]*(mzstatic\.com|coverartarchive\.org|archive\.org|tmdb\.org|fanart\.tv)\//i.test(String(t || ''));   // found with "Find better art": shown straight from the site
  const prevUrl = (kind, t) => (fromArtSite(t) ? t : kind === 'art' ? api.artUrl(t, 900) : api.posterUrl(t, 320));
  function renderPrev() {
    if (music) return;
    const pick = (kind) => {
      if (hov && hov.kind === kind) return prevUrl(kind, hov.thumb);
      if (pend[kind]) return pend[kind].url || prevUrl(kind, pend[kind].thumb);
      return cur[kind] ? prevUrl(kind, cur[kind]) : '';
    };
    const a = pick('art'), p = pick('poster');
    q('.pv-art').style.backgroundImage = a ? `url("${a}")` : 'none';
    q('.pv-poster').style.backgroundImage = p ? `url("${p}")` : 'none';
    const t = nowItem();
    q('.pv-title').textContent = t.title || ''; q('.pv-sub').textContent = [t.year, t.edition].filter(Boolean).join(' · ');
    const n = (pend.poster ? 1 : 0) + (pend.art ? 1 : 0);
    q('.pv-save').disabled = !n; q('.pv-reset').hidden = !n;
    q('.pv-state').textContent = hov ? 'Previewing. Click to choose it.' : n ? 'Not saved yet. Press Save pictures when you like how it looks.' : 'Hover a picture to preview it, click to choose it.';
  }
  function markPending(kind) {
    const grid = box.querySelector(`[data-kind="${kind}"] .mv-picgrid`); if (!grid || !grid._list) return;
    grid.querySelectorAll('.mv-pic').forEach((b) => { const c = grid._list[Number(b.dataset.i)]; b.classList.toggle('pick', !!(pend[kind] && pend[kind].key && c && c.key === pend[kind].key)); });
  }
  const after = async () => { changed = true; if (refresh) await refresh(); };

  q('.e-save').addEventListener('click', async () => {
    const title = q('.e-title').value.trim(), year = q('.e-year').value.trim();
    if (!title) return say(`A ${noun} needs a title.`, true);
    if (year && !/^\d{4}$/.test(year)) return say('The year should be four digits, like 1998.', true);
    if (!item.libKey) return say(`Couldn’t tell which Plex library this ${noun} is in.`, true);
    const btn = q('.e-save'); btn.disabled = true; say('Saving…');
    try {
      const fields = { title, summary: q('.e-sum').value };
      if (year) fields.year = year;
      await api.saveDetails(item.id, item.libKey, fields, type);
      await after();
      if (open) say('Saved to Plex.');
    } catch (err) { say(err.message || 'Couldn’t save.', true); }
    if (open) btn.disabled = false;
  });
  box.addEventListener('click', async (e) => {
    const pic = e.target.closest('.mv-pic');
    if (!pic) return;
    const sec = pic.closest('.mv-pics'), kind = sec.dataset.kind, grid = sec.querySelector('.mv-picgrid');
    const c = grid._list && grid._list[Number(pic.dataset.i)];
    if (!c) return;
    if (!music) {   // films and shows: choose it for the preview, saved later with "Save pictures"
      pend[kind] = (c.thumb === cur[kind] || (pend[kind] && pend[kind].key === c.key)) ? null : { key: c.key, thumb: c.thumb, ext: !!c.ext };
      markPending(kind); hov = null; renderPrev();
      return;
    }
    if (pic.classList.contains('on')) return;
    grid.classList.add('busy');
    try {
      if (c.ext) await api.imageFromUrl(item.id, kind, c.key); else await api.chooseImage(item.id, kind, c.key);
      grid.querySelectorAll('.mv-pic').forEach((b) => { b.classList.toggle('on', b === pic); b.setAttribute('aria-pressed', String(b === pic)); });
      await after();
    } catch (err) { say(err.message || 'Couldn’t change the picture.', true); }
    grid.classList.remove('busy');
  });
  box.querySelectorAll('.pv-find').forEach((b) => b.addEventListener('click', (e) => findArt(e.currentTarget)));
  // "Art sources": paste your TMDB / fanart.tv keys (saved in the helper's settings on this computer)
  const kb = q('.pv-keysbtn');
  if (kb) {
    const panel = q('.pv-keys'), state = q('.pv-keysstate');
    const show = (k) => { state.textContent = [k.tmdb ? 'TMDB key saved ✓' : 'No TMDB key yet', k.fanart ? 'fanart.tv key saved ✓' : 'no fanart.tv key yet'].join(' · '); };
    kb.addEventListener('click', async () => {
      panel.hidden = !panel.hidden;
      if (!panel.hidden) { try { show(await api.artKeys()); } catch { state.textContent = ''; } q('.pv-k-tmdb').focus(); }
    });
    q('.pv-keyssave').addEventListener('click', async () => {
      const body = {};
      const tk = q('.pv-k-tmdb').value.trim(), fk = q('.pv-k-fanart').value.trim();
      if (tk) body.tmdb = tk; if (fk) body.fanart = fk;
      if (!tk && !fk) { state.textContent = 'Paste a key first.'; return; }
      try { const k = await api.saveArtKeys(body); q('.pv-k-tmdb').value = ''; q('.pv-k-fanart').value = ''; show(k); state.textContent += ' — now press Find better art.'; }
      catch (err) { state.textContent = err.message; }
    });
  }
  box.querySelectorAll('.pv-hide').forEach((cb) => cb.addEventListener('change', () => {
    hideSmall = cb.checked;
    try { localStorage.setItem('player.hideSmallPics', hideSmall ? 'on' : 'off'); } catch { /* fine */ }
    box.querySelectorAll('.pv-hide').forEach((o) => { o.checked = hideSmall; });
    paintSizes('poster'); if (!music) paintSizes('art');
  }));
  box.querySelectorAll('.mv-up input').forEach((inp) => inp.addEventListener('change', async () => {
    const file = inp.files && inp.files[0]; inp.value = '';
    if (!file) return;
    const kind = inp.closest('.mv-pics').dataset.kind;
    if (!/^image\//.test(file.type)) return say('That isn’t a picture file.', true);
    if (file.size > 24 * 1024 * 1024) return say('That picture is over 24 MB. Please use a smaller one.', true);
    if (!music) {
      if (pend[kind] && pend[kind].url) URL.revokeObjectURL(pend[kind].url);
      pend[kind] = { file, url: URL.createObjectURL(file) };
      markPending(kind); renderPrev(); say('Your picture is in the preview. Press Save pictures to use it.');
      return;
    }
    const grid = inp.closest('.mv-pics').querySelector('.mv-picgrid');
    grid.classList.add('busy'); say('Uploading…');
    try {
      await api.uploadImage(item.id, kind, file);
      await after();
      await fillPics(kind);
      if (open) say('Uploaded and chosen.');
    } catch (err) { say(err.message || 'Couldn’t upload.', true); }
    grid.classList.remove('busy');
  }));
  if (!music) {
    box.addEventListener('mouseover', (ev) => {
      const pic = ev.target.closest('.mv-pic'); if (!pic) return;
      const sec = pic.closest('.mv-pics'), grid = sec.querySelector('.mv-picgrid');
      const c = grid._list && grid._list[Number(pic.dataset.i)]; if (!c) return;
      hov = { kind: sec.dataset.kind, thumb: c.thumb }; renderPrev();
    });
    box.addEventListener('mouseout', (ev) => {
      if (!hov || !ev.target.closest || !ev.target.closest('.mv-pic')) return;
      const to = ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('.mv-pic');
      if (to) return;
      hov = null; renderPrev();
    });
    q('.pv-reset').addEventListener('click', () => {
      for (const k of ['poster', 'art']) { if (pend[k] && pend[k].url) URL.revokeObjectURL(pend[k].url); pend[k] = null; markPending(k); }
      renderPrev(); say('');
    });
    q('.pv-save').addEventListener('click', async () => {
      const btn = q('.pv-save'); btn.disabled = true; say('Saving the pictures…');
      try {
        for (const k of ['poster', 'art']) {
          const p = pend[k]; if (!p) continue;
          if (p.file) await api.uploadImage(item.id, k, p.file); else if (p.ext) await api.imageFromUrl(item.id, k, p.key); else await api.chooseImage(item.id, k, p.key);
          if (p.url) URL.revokeObjectURL(p.url);
          pend[k] = null;
        }
        await after();
        await Promise.all([fillPics('poster'), fillPics('art')]);
        if (open) say('Pictures saved to Plex.');
      } catch (err) { say(err.message || 'Couldn’t save the pictures.', true); renderPrev(); }
    });
  }
  /* ----- match / unmatch ----- */
  const mmsg = (t, bad) => { const e = q('.e-mmsg'); e.textContent = t; e.classList.toggle('bad', !!bad); };
  const mpanel = q('.e-mpanel'), mlist = q('.e-mlist');
  const nowItem = () => getItem() || item;
  // after Plex changed the details or pictures: re-read and show them in the window
  async function reloadAll() {
    await after();
    if (!open) return;
    const it = nowItem();
    q('.e-title').value = it.title || ''; q('.e-year').value = it.year || ''; q('.e-sum').value = it.summary || '';
    fillPics('poster'); if (!music) fillPics('art');
  }
  async function runSearch() {
    const title = q('.e-mtitle').value.trim();
    if (!title) { mlist.innerHTML = '<p class="e-note">Type a title to search for.</p>'; return; }
    const btn = q('.e-msearch'); btn.disabled = true; mlist.innerHTML = '<p class="e-note">Asking Plex…</p>';
    try {
      const list = await api.matchCandidates(item.id, music ? { title, artist: q('.e-martist').value.trim() } : { title, year: q('.e-myear').value.trim() });
      if (!open) return;
      mlist._list = list;
      mlist.innerHTML = list.length ? list.map((c, i) => `<button type="button" class="e-mc" data-i="${i}">` +
        `<span class="e-mthumb">${c.thumb && /^https?:/.test(c.thumb) ? `<img loading="lazy" alt="" referrerpolicy="no-referrer" src="${esc(c.thumb)}">` : ''}</span>` +
        `<span class="e-mtext"><b>${esc(c.name)}</b><em>${esc([c.year, c.artist].filter(Boolean).join(' · '))}</em>${c.summary ? `<small>${esc(c.summary.slice(0, 140))}</small>` : ''}</span>` +
        `<span class="e-mscore">${c.score ? c.score + '%' : ''}</span></button>`).join('')
        : '<p class="e-note">Plex found nothing for that. Try fewer words, or leave the year out.</p>';
    } catch (err) { if (open) mlist.innerHTML = `<p class="e-note">${esc(err.message || 'Plex could not search.')}</p>`; }
    if (open) btn.disabled = false;
  }
  q('.e-matchbtn').addEventListener('click', () => {
    mpanel.hidden = !mpanel.hidden;
    if (mpanel.hidden) return;
    const it = nowItem();
    q('.e-mtitle').value = it.title || '';
    if (music) q('.e-martist').value = it.artist || ''; else q('.e-myear').value = it.year || '';
    mlist.innerHTML = '';
    runSearch();
  });
  q('.e-msearch').addEventListener('click', runSearch);
  box.querySelectorAll('.e-mq input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(); } }));
  mlist.addEventListener('click', async (e) => {
    const b = e.target.closest('.e-mc'); if (!b) return;
    const c = mlist._list && mlist._list[Number(b.dataset.i)]; if (!c) return;
    if (b.dataset.sure !== '1') {   // first click asks, second click does it
      mlist.querySelectorAll('.e-mc').forEach((x) => { delete x.dataset.sure; x.classList.remove('sure'); });
      b.dataset.sure = '1'; b.classList.add('sure'); mmsg(`Click it again to match this ${noun} to “${c.name}”.`);
      return;
    }
    mlist.classList.add('busy'); mmsg('Asking Plex to match…');
    try {
      await api.applyMatch(item.id, c);
      mpanel.hidden = true;
      await reloadAll();
      if (open) mmsg('Matched. Plex may take a moment to finish filling in the details.');
    } catch (err) { mmsg(err.message || 'Plex did not accept the match.', true); }
    mlist.classList.remove('busy');
  });
  let unTimer = 0;
  q('.e-unmatch').addEventListener('click', async () => {
    const btn = q('.e-unmatch');
    if (!btn.dataset.sure) {
      btn.dataset.sure = '1'; btn.textContent = 'Really unmatch?';
      mmsg(`Plex will forget what it knew about this ${noun} and fall back to what is in the file.`);
      unTimer = setTimeout(() => { delete btn.dataset.sure; btn.textContent = 'Unmatch'; mmsg(''); }, 6000);
      return;
    }
    clearTimeout(unTimer); delete btn.dataset.sure; btn.textContent = 'Unmatch'; btn.disabled = true; mmsg('Asking Plex to unmatch…');
    try {
      await api.unmatch(item.id);
      mpanel.hidden = true;
      await reloadAll();
      if (open) mmsg('Unmatched.');
    } catch (err) { mmsg(err.message || 'Plex did not accept that.', true); }
    if (open) btn.disabled = false;
  });
  /* ----- TinyMediaManager ----- */
  if ((type === 1 || type === 2) && !music) {
    const tmsg = (t, bad) => { const el = q('.e-tmsg'); el.textContent = t; el.classList.toggle('bad', !!bad); };
    const tp = q('.e-tpanel');
    const LABEL = { title: 'Title', year: 'Year', summary: 'Summary', tagline: 'Tagline', titleSort: 'Sort title', originallyAvailableAt: 'Release date', contentRating: 'Rating', studio: 'Studio', genre: 'Genres', director: 'Directors', collection: 'Collection' };
    let found = null;
    q('.e-tmmread').addEventListener('click', async () => {
      tmsg('Looking for the file…'); tp.hidden = true;
      try {
        const r = await api.tmmRead(item.id, type);
        if (!r.found) { tmsg(`No TinyMediaManager file found beside this ${noun}.`, true); return; }
        found = r; tmsg('');
        const rows = Object.entries(r.fields).map(([k, v]) => {
          const t = Array.isArray(v) ? v.join(', ') : String(v);
          return `<label class="e-tr"><input type="checkbox" data-k="${k}" ${k === 'collection' ? '' : 'checked'}><span class="e-tk">${esc(LABEL[k] || k)}</span><span class="e-tv">${esc(t.length > 140 ? t.slice(0, 140) + '…' : t)}</span></label>`;
        }).join('');
        const art = (r.art.poster ? '<label class="e-tr"><input type="checkbox" data-a="poster" checked><span class="e-tk">Poster</span><span class="e-tv">use TinyMediaManager’s poster</span></label>' : '')
          + (r.art.art ? '<label class="e-tr"><input type="checkbox" data-a="art" checked><span class="e-tk">Banner</span><span class="e-tv">use TinyMediaManager’s fanart</span></label>' : '');
        tp.innerHTML = `<p class="e-note">Found ${esc(r.file)}. Untick anything you don’t want.</p>${rows}${art}<div class="e-row"><button type="button" class="btn primary e-tapply">Apply to Plex</button></div>`;
        tp.hidden = false;
      } catch (err) { tmsg(err.message || 'Couldn’t read it.', true); }
    });
    tp.addEventListener('click', async (ev) => {
      if (!ev.target.closest('.e-tapply') || !found) return;
      if (!item.libKey) { tmsg('Couldn’t tell which Plex library this film is in.', true); return; }
      const fields = {};
      tp.querySelectorAll('input[data-k]:checked').forEach((c) => { fields[c.dataset.k] = found.fields[c.dataset.k]; });
      const arts = [...tp.querySelectorAll('input[data-a]:checked')].map((c) => c.dataset.a);
      const btn = tp.querySelector('.e-tapply'); btn.disabled = true; tmsg('Sending to Plex…');
      try {
        const r = await api.saveDetails(item.id, item.libKey, fields, type);
        const bad = [];
        for (const a of arts) { try { await api.tmmArt(item.id, a, type); } catch { bad.push(a === 'art' ? 'banner' : 'poster'); } }
        tp.hidden = true;
        await reloadAll();
        const skipped = ((r && r.skipped) || []).map((k) => LABEL[k] || k).concat(bad);
        if (open) tmsg(skipped.length ? `Applied. Plex wouldn’t take: ${skipped.join(', ')}.` : 'Applied to Plex.', false);
      } catch (err) { tmsg(err.message || 'Plex did not accept it.', true); btn.disabled = false; }
    });
  }
  /* ----- MusicBrainz lookup (albums) ----- */
  if (music) {
    const bmsg = (t, bad) => { const el = q('.e-bmsg'); el.textContent = t; el.classList.toggle('bad', !!bad); };
    const blist = q('.e-blist'), bpanel = q('.e-bpanel');
    q('.e-bt').value = item.title || ''; q('.e-ba').value = item.artist || '';
    let found = [];
    async function bsearch() {
      const title = q('.e-bt').value.trim();
      if (!title) { bmsg('Type an album title first.', true); return; }
      bmsg('Searching MusicBrainz…'); blist.innerHTML = ''; bpanel.hidden = true;
      try {
        const r = await api.lookupSearch(title, q('.e-ba').value.trim());
        found = r.list;
        bmsg(found.length ? `${r.note ? r.note + ' ' : ''}Click the one that matches.` : 'Nothing found. Try a shorter title.', !found.length);
        blist.innerHTML = found.map((c, i) => `<button type="button" class="e-bc" data-i="${i}"><span class="e-bt1">${esc(c.title)}</span><span class="e-bt2">${esc(c.artist)}${c.year ? ` · ${esc(c.year)}` : ''}${c.type ? ` · ${esc(c.type)}` : ''}</span><span class="e-mscore">${c.score}</span></button>`).join('');
      } catch (err) { bmsg(err.message || 'The lookup did not work.', true); }
    }
    q('.e-bsearch').addEventListener('click', bsearch);
    for (const s of ['.e-bt', '.e-ba']) q(s).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); bsearch(); } });
    blist.addEventListener('click', async (ev) => {
      const b = ev.target.closest('.e-bc'); if (!b) return;
      const c = found[Number(b.dataset.i)]; if (!c) return;
      blist.querySelectorAll('.e-bc').forEach((x) => x.classList.toggle('on', x === b));
      bmsg('Getting the details…'); bpanel.hidden = true;
      try {
        const d = await api.lookupDetail(c.mbid);
        const rows = [['title', 'Title', d.title], ['year', 'Year', d.year], ['genre', 'Genres', (d.genre || []).join(', ')], ['summary', 'About', d.summary]].filter((r) => r[2]);
        if (!rows.length) { bmsg('MusicBrainz has nothing to copy for that one.', true); return; }
        bmsg('');
        bpanel.innerHTML = rows.map(([k, l, v]) => `<label class="e-tr"><input type="checkbox" data-k="${k}" ${k === 'title' ? '' : 'checked'}><span class="e-tk">${l}</span><span class="e-tv">${esc(v.length > 200 ? v.slice(0, 200) + '…' : v)}</span></label>`).join('')
          + '<p class="e-note">Title is left unticked, in case yours is spelt differently on purpose.</p><div class="e-row"><button type="button" class="btn primary e-bapply">Apply to Plex</button></div>';
        bpanel._d = d; bpanel.hidden = false;
      } catch (err) { bmsg(err.message || 'The lookup did not work.', true); }
    });
    bpanel.addEventListener('click', async (ev) => {
      if (!ev.target.closest('.e-bapply')) return;
      if (!item.libKey) { bmsg('Couldn’t tell which Plex library this album is in.', true); return; }
      const d = bpanel._d, fields = {};
      bpanel.querySelectorAll('input[data-k]:checked').forEach((c) => { fields[c.dataset.k] = d[c.dataset.k]; });
      if (!Object.keys(fields).length) { bmsg('Tick at least one thing.', true); return; }
      const btn = bpanel.querySelector('.e-bapply'); btn.disabled = true; bmsg('Sending to Plex…');
      try {
        const r = await api.saveDetails(item.id, item.libKey, fields, type);
        bpanel.hidden = true;
        await reloadAll();
        const sk = ((r && r.skipped) || []).join(', ');
        if (open) bmsg(sk ? `Applied. Plex wouldn’t take: ${sk}.` : 'Applied to Plex.');
      } catch (err) { bmsg(err.message || 'Plex did not accept it.', true); btn.disabled = false; }
    });
  }
  fillPics('poster'); if (!music) fillPics('art');
  q('.e-title').focus();
  return { close };
}
