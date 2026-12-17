// Finds films that Plex has nested together (one entry holding several files) and splits them into separate entries.
//   openSplit({ root, esc, api, films, where, onClose })   films -> films with their `versions`
import { revealBtn, wireReveal } from './reveal.js';
const gb = (n) => (n ? `${(n / 1073741824).toFixed(1)} GB` : '');
const base = (p) => String(p || '').split(/[\\/]/).pop();

export function openSplit({ root, esc, api, films, where = '', onClose }) {
  const nested = films.filter((f) => f.versions && f.versions.length > 1).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  const box = document.createElement('div');
  box.className = 'mv-edit split-box';
  box.innerHTML = `<div class="mv-editcard"><header><h3>Split nested versions</h3><button type="button" class="mv-editx" aria-label="Close">×</button></header>
    <div class="mv-editbody"><section>
      <p class="e-note">${nested.length ? `<b>${nested.length}</b> film${nested.length === 1 ? ' has' : 's have'} several files nested inside one entry${where ? ` in <b>${esc(where)}</b>` : ''}. ` : `No film in ${where ? `<b>${esc(where)}</b>` : 'this library'} has more than one version nested inside it.`}Tick the ones to split. Each file then gets its own entry in Plex, with its own poster, details and watched mark. Edition names show after the year when the file name carries one, for example <i>{edition-Remux}</i>.</p>
      ${nested.length ? `<div class="sp-all"><button type="button" class="btn ghost back sp-every">Tick all</button><button type="button" class="btn ghost back sp-none">Untick all</button></div>
      <div class="sp-list">${nested.map((f) => `<label class="sp-row"><input type="checkbox" data-id="${esc(f.id)}"><span class="sp-t"><b>${esc(f.title)}</b> <small>${esc([f.year || '', f.edition].filter(Boolean).join(' · '))}</small>
        ${f.versions.map((v, i) => `<span class="sp-v"><span class="sp-p">${esc(v.file || 'file')}</span> <small>${esc([v.resolution && v.resolution.toUpperCase(), v.dolbyVision ? 'Dolby Vision' : v.hdr ? 'HDR' : '', gb(v.size)].filter(Boolean).join(' · '))}</small> ${revealBtn(esc(f.id), i, v.file)}</span>`).join('')}</span></label>`).join('')}</div>
      <div class="e-row"><button type="button" class="btn primary sp-go">Split ticked films</button><button type="button" class="btn ghost back sp-stop" hidden>Stop</button><span class="sp-msg e-msg" role="status"></span></div>
      <div class="tb-bar" hidden><i></i></div><div class="tb-log"></div>` : ''}
    </section></div></div>`;
  root.appendChild(box);
  const q = (s) => box.querySelector(s);
  let open = true, running = false, stop = false, total = 0;
  const close = () => { if (!open) return; if (running) { q('.sp-msg').textContent = 'Press Stop first.'; return; } open = false; box.remove(); document.removeEventListener('keydown', onKey, true); if (onClose) onClose(total); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  q('.mv-editx').addEventListener('click', close);
  box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
  wireReveal(box);
  if (!nested.length) return { close };
  const boxes = () => [...box.querySelectorAll('input[data-id]')];
  q('.sp-every').addEventListener('click', () => boxes().forEach((c) => { c.checked = true; }));
  q('.sp-none').addEventListener('click', () => boxes().forEach((c) => { c.checked = false; }));
  q('.sp-stop').addEventListener('click', () => { stop = true; q('.sp-msg').textContent = 'Stopping after this one…'; });
  q('.sp-go').addEventListener('click', async () => {
    const picked = boxes().filter((c) => c.checked);
    if (!picked.length) { q('.sp-msg').textContent = 'Tick at least one film.'; return; }
    running = true; stop = false; boxes().forEach((c) => { c.disabled = true; }); q('.sp-go').disabled = true; q('.sp-stop').hidden = false; q('.tb-bar').hidden = false;
    const bar = q('.tb-bar i'), msg = q('.sp-msg'); let ok = 0; const bad = [];
    for (let i = 0; i < picked.length && !stop; i++) {
      const c = picked[i], f = nested.find((x) => x.id === c.dataset.id);
      msg.textContent = `${i + 1} of ${picked.length}: ${f.title}`; bar.style.width = `${(i / picked.length) * 100}%`;
      try { await api.splitMovie(f.id); ok++; c.closest('.sp-row').classList.add('done'); } catch (err) { bad.push(`${f.title} (${err.message || 'failed'})`); }
    }
    bar.style.width = '100%'; running = false; total += ok; q('.sp-stop').hidden = true;
    msg.textContent = `${stop ? 'Stopped. ' : 'Finished. '}Split ${ok}${bad.length ? `, ${bad.length} failed` : ''}. Plex can take a moment to show the new entries.`;
    q('.tb-log').innerHTML = bad.length ? `<details open><summary>Failed (${bad.length})</summary><p>${bad.map(esc).join('<br>')}</p></details>` : '';
  });
  return { close };
}
