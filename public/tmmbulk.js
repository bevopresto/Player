// "Import from TinyMediaManager" for a whole library at once (films or TV shows).
//   openTmmBulk({ root, esc, api, items, type, noun, where })
//     items -> [{ id, title, libKey }]   type -> 1 film, 2 show
const FIELDS = [
  ['title', 'Title'], ['year', 'Year'], ['summary', 'Summary'], ['tagline', 'Tagline'], ['titleSort', 'Sort title'],
  ['originallyAvailableAt', 'Release date'], ['contentRating', 'Rating (M, R…)'], ['studio', 'Studio'],
  ['genre', 'Genres'], ['director', 'Directors'], ['collection', 'Collections'],
];
const PIC = [['poster', 'Poster'], ['art', 'Banner (fanart)']];
const KEY = 'player.tmmBulk2';

export function openTmmBulk({ root, esc, api, items, type = 1, noun = 'film', where = '', onClose }) {
  let total = 0;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* fine */ }
  const on = (k, d = true) => (k in saved ? !!saved[k] : (k === 'collection' ? false : d));
  const list = type === 2 ? FIELDS.filter(([k]) => k !== 'director' && k !== 'collection') : FIELDS;
  const box = document.createElement('div');
  box.className = 'mv-edit tmm-bulk';
  const n = items.length;
  box.innerHTML = `<div class="mv-editcard">
    <header><h3>Import from TinyMediaManager</h3><button type="button" class="mv-editx" aria-label="Close">×</button></header>
    <div class="mv-editbody">
      <section>
        <p class="e-note">This goes through <b>${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}</b>${where ? ` in <b>${esc(where)}</b>` : ''}, reads the file TinyMediaManager saved beside each one, and puts the ticked details into Plex. They are locked, so Plex won’t change them back. ${noun[0].toUpperCase() + noun.slice(1)}s with no TinyMediaManager file are left alone.</p>
        <h4 class="tb-h">Details to bring in</h4>
        <div class="tb-grid">${list.map(([k, l]) => `<label><input type="checkbox" data-k="${k}" ${on(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
        <p class="e-note">Collections are off by default: TinyMediaManager gives nearly every film a “set” of its own, and Plex turns each into a collection with one film in it.</p>
        <h4 class="tb-h">Pictures</h4>
        <div class="tb-grid">${PIC.map(([k, l]) => `<label><input type="checkbox" data-a="${k}" ${on('pic_' + k, false) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
        <p class="e-note">Details are safe to repeat. Pictures are added to Plex’s list and chosen each time, so only tick them if you want TinyMediaManager’s pictures to win.</p>
        <div class="tb-all"><button type="button" class="btn ghost back tb-none">Untick all</button><button type="button" class="btn ghost back tb-every">Tick all details</button></div>
        <div class="e-row"><button type="button" class="btn primary tb-go">Start</button><button type="button" class="btn ghost back tb-stop" hidden>Stop</button><span class="tb-msg e-msg" role="status"></span></div>
        <div class="tb-bar" hidden><i></i></div>
        <div class="tb-log"></div>
      </section>
      ${type === 1 ? `<section class="tb-coll">
        <h4 class="tb-h">Tidy up collections</h4>
        <p class="e-note">Lists every collection in this library. Nothing is removed until you tick them and press Remove. Your films are not deleted, only the collections and the collection label on each film.</p>
        <div class="e-row"><button type="button" class="btn ghost back tb-find">Find collections</button><span class="tb-cmsg e-msg" role="status"></span></div>
        <div class="tb-clist"></div>
      </section>` : ''}
    </div></div>`;
  root.appendChild(box);
  const q = (s) => box.querySelector(s);
  let open = true, running = false, stop = false;
  const close = () => { if (!open || running) { if (running) q('.tb-msg').textContent = 'Press Stop first.'; return; } open = false; box.remove(); if (onClose) onClose(total); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  q('.mv-editx').addEventListener('click', close);
  box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
  q('.tb-none').addEventListener('click', () => box.querySelectorAll('input[data-k]').forEach((c) => { c.checked = false; }));
  q('.tb-every').addEventListener('click', () => box.querySelectorAll('input[data-k]').forEach((c) => { c.checked = true; }));
  q('.tb-go').addEventListener('click', async () => {
    const keys = [...box.querySelectorAll('input[data-k]:checked')].map((c) => c.dataset.k);
    const pics = [...box.querySelectorAll('input[data-a]:checked')].map((c) => c.dataset.a);
    if (!keys.length && !pics.length) { q('.tb-msg').textContent = 'Tick at least one thing to bring in.'; return; }
    const st = {}; box.querySelectorAll('input[data-k]').forEach((c) => { st[c.dataset.k] = c.checked; }); box.querySelectorAll('input[data-a]').forEach((c) => { st['pic_' + c.dataset.a] = c.checked; });
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* fine */ }
    running = true; stop = false;
    box.querySelectorAll('input,.tb-go,.tb-none,.tb-every').forEach((x) => { x.disabled = true; });
    q('.tb-stop').hidden = false; q('.tb-bar').hidden = false;
    const bar = q('.tb-bar i'), msg = q('.tb-msg'), log = q('.tb-log');
    let done = 0, none = 0, failed = 0, skipped = 0; const missing = [], bad = [];
    for (let i = 0; i < items.length && !stop; i++) {
      const it = items[i];
      msg.textContent = `${i + 1} of ${n}: ${it.title}`;
      bar.style.width = `${(i / n) * 100}%`;
      try {
        const r = await api.tmmRead(it.id, type);
        if (!r.found) { none++; missing.push(it.title); continue; }
        const fields = {};
        for (const k of keys) if (k in r.fields) fields[k] = r.fields[k];
        let touched = false;
        if (Object.keys(fields).length) {
          if (!it.libKey) throw new Error('no library');
          const d = await api.saveDetails(it.id, it.libKey, fields, type);
          if (d && d.skipped && d.skipped.length) skipped += d.skipped.length;
          touched = true;
        }
        for (const a of pics) if (r.art[a]) { await api.tmmArt(it.id, a, type); touched = true; }
        if (touched) done++; else none++;
      } catch (err) { failed++; bad.push(`${it.title} (${err.message || 'failed'})`); }
    }
    bar.style.width = '100%';
    running = false; q('.tb-stop').hidden = true;
    msg.textContent = `${stop ? 'Stopped. ' : 'Finished. '}Updated ${done}, no file ${none}, failed ${failed}${skipped ? `, ${skipped} single details Plex wouldn’t take` : ''}.`;
    const part = (t, a) => (a.length ? `<details><summary>${t} (${a.length})</summary><p>${a.slice(0, 300).map(esc).join('<br>')}${a.length > 300 ? '<br>…' : ''}</p></details>` : '');
    log.innerHTML = part('No TinyMediaManager file', missing) + part('Failed', bad);
    box.querySelectorAll('input').forEach((x) => { x.disabled = false; });
    q('.tb-none').disabled = false; q('.tb-every').disabled = false; q('.tb-go').disabled = false;
    total += done;
  });
  if (type === 1) {
    const cmsg = (m, bad) => { const e = q('.tb-cmsg'); e.textContent = m; e.classList.toggle('bad', !!bad); };
    const lib = (items.find((i) => i.libKey) || {}).libKey || '';
    q('.tb-find').addEventListener('click', async () => {
      if (!lib) { cmsg('Couldn’t tell which library this is.', true); return; }
      cmsg('Looking…'); q('.tb-clist').innerHTML = '';
      try {
        const all = await api.collections(lib);
        const small = all.slice().sort((a, b) => a.count - b.count || a.title.localeCompare(b.title));
        const solo = all.filter((c) => c.count <= 1).length;
        cmsg(`${all.length} collections found, ${solo} of them with one film or none.`);
        if (!small.length) return;
        q('.tb-clist').innerHTML = `<div class="tb-grid">${small.map((c) => `<label><input type="checkbox" data-c="${esc(c.id)}" data-t="${esc(c.title)}" checked> ${esc(c.title)} <small>(${c.count})</small></label>`).join('')}</div><div class="e-row"><button type="button" class="btn ghost back tb-cnone">Untick all</button><button type="button" class="btn ghost back tb-conly">Tick one-film only</button><button type="button" class="btn primary tb-rm">Remove ticked collections</button></div>`;
      } catch (err) { cmsg(err.message || 'Couldn’t read the collections.', true); }
    });
    q('.tb-clist').addEventListener('click', async (ev) => {
      if (ev.target.closest('.tb-cnone')) { box.querySelectorAll('input[data-c]').forEach((c) => { c.checked = false; }); return; }
      if (ev.target.closest('.tb-conly')) { box.querySelectorAll('input[data-c]').forEach((c) => { c.checked = /\((0|1)\)/.test(c.closest('label').textContent); }); return; }
      if (!ev.target.closest('.tb-rm')) return;
      const picked = [...box.querySelectorAll('input[data-c]:checked')];
      if (!picked.length) { cmsg('Tick at least one.', true); return; }
      const btn = ev.target.closest('.tb-rm'); btn.disabled = true; running = true;
      let ok = 0, bad = 0;
      for (let i = 0; i < picked.length; i++) {
        cmsg(`Removing ${i + 1} of ${picked.length}: ${picked[i].dataset.t}`);
        try { await api.tidyCollection(picked[i].dataset.c, lib); ok++; picked[i].closest('label').remove(); } catch { bad++; }
      }
      running = false; btn.disabled = false; total += ok;
      cmsg(`Removed ${ok}${bad ? `, ${bad} failed` : ''}.`, !!bad);
    });
  }
  q('.tb-stop').addEventListener('click', () => { stop = true; q('.tb-msg').textContent = 'Stopping after this one…'; });
  return { close };
}
