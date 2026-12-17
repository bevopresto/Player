// "Collections" on the Movies page: your own groups of films, kept in Plex.
//   createCollections({ grid, esc, getApi, getFilms, getLibKey, cardOf, openFilm })
// Shows a wall of collections; click one to see its films; "Choose films…" adds and removes; Rename; Delete.
export function createCollections({ grid, esc, getApi, getFilms, getLibKey, cardOf, openFilm, find }) {
  const host = document.createElement('div');
  host.className = 'mv-collections';
  host.hidden = true;
  grid.before(host);
  let list = null, loadErr = '', openId = null, busy = false;

  const films = () => getFilms() || [];
  const inLib = () => films().filter((f) => !f.libKey || f.libKey === getLibKey());
  async function load() {
    loadErr = '';
    try { list = await getApi().collections(getLibKey()); } catch (e) { list = []; loadErr = e.message || 'Couldn’t read the collections from Plex.'; }
  }
  const sorted = () => (list || []).slice().sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));

  function drawList() {
    const q = (find.value || '').trim().toLowerCase();
    const items = sorted().filter((c) => !q || c.title.toLowerCase().includes(q));
    host.innerHTML = `<div class="col-bar"><button type="button" class="btn primary col-new">+ New collection</button><span class="col-note">${loadErr ? esc(loadErr) : `${(list || []).length} collection${(list || []).length === 1 ? '' : 's'}`}</span></div>
      <div class="mv-grid col-list">${items.map((c) => `<button type="button" class="mv-card col-card" data-col="${esc(c.id)}">
        <span class="mv-stage"${c.thumb ? ` style="--cover:url('${esc(getApi().posterUrl(c.thumb, 240))}')"` : ''}><i class="mv-glow"></i><span class="mv-poster">${c.thumb ? `<img loading="lazy" alt="" src="${esc(getApi().posterUrl(c.thumb, 480))}">` : ''}</span></span>
        <span class="mv-cap"><span class="mv-name" title="${esc(c.title)}">${esc(c.title)}</span><span class="mv-sub">${c.count} film${c.count === 1 ? '' : 's'}</span></span></button>`).join('')}</div>
      ${!items.length && !loadErr ? `<p class="e-note">${q ? 'No collection matches.' : 'No collections yet. Press “New collection” to make one.'}</p>` : ''}`;
  }

  async function drawOne(id) {
    const c = (list || []).find((x) => x.id === id);
    if (!c) { openId = null; return drawList(); }
    host.innerHTML = `<div class="col-bar"><button type="button" class="btn ghost back col-back">← Collections</button><h2 class="col-title">${esc(c.title)}</h2>
      <span class="col-acts"><button type="button" class="btn ghost back col-rename">Rename</button><button type="button" class="btn ghost back col-pick">Choose films…</button><button type="button" class="btn ghost back col-del">Delete</button></span></div>
      <p class="col-note col-msg" role="status">Loading…</p><div class="mv-grid col-films"></div>`;
    try {
      const ids = await getApi().collectionItems(id);
      if (openId !== id) return;
      const set = new Set(ids), have = films().filter((f) => set.has(f.id));
      host.querySelector('.col-msg').textContent = have.length ? `${have.length} film${have.length === 1 ? '' : 's'}` : 'This collection is empty. Press “Choose films…”.';
      host.querySelector('.col-films').style.setProperty('--mvmin', (grid.style.getPropertyValue('--mvmin') || '170px'));
      host.querySelector('.col-films').innerHTML = have.sort((a, b) => a.title.localeCompare(b.title)).map(cardOf).join('');
      host._ids = ids;
    } catch (e) { if (openId === id) host.querySelector('.col-msg').textContent = e.message || 'Couldn’t read this collection.'; }
  }

  /* ----- the film picker: used to make a collection and to change one ----- */
  function picker({ title, name, start, ask, onSave }) {
    const box = document.createElement('div');
    box.className = 'mv-edit col-pickbox';
    const sel = new Set(start);
    box.innerHTML = `<div class="mv-editcard"><header><h3>${esc(title)}</h3><button type="button" class="mv-editx" aria-label="Close">×</button></header>
      <div class="mv-editbody">
        ${ask ? `<label class="e-f e-wide">Name<input class="cp-name" type="text" autocomplete="off" value="${esc(name || '')}" placeholder="e.g. Christmas films"></label>` : ''}
        <label class="e-f e-wide">Find a film<input class="cp-find" type="search" autocomplete="off"></label>
        <p class="e-note cp-count"></p>
        <div class="cp-grid"></div>
        <div class="e-row"><button type="button" class="btn primary cp-save">Save</button><span class="e-msg cp-msg" role="status"></span></div>
      </div></div>`;
    document.body.appendChild(box);
    const q = (s) => box.querySelector(s);
    const all = inLib().slice().sort((a, b) => a.title.replace(/^the\s+/i, '').localeCompare(b.title.replace(/^the\s+/i, ''), undefined, { sensitivity: 'base' }));
    const draw = () => {
      const t = q('.cp-find').value.trim().toLowerCase();
      const shown = all.filter((f) => !t || f.title.toLowerCase().includes(t) || String(f.year).includes(t));
      q('.cp-grid').innerHTML = shown.slice(0, 300).map((f) => `<button type="button" class="cp-tile${sel.has(f.id) ? ' on' : ''}" data-id="${esc(f.id)}" aria-pressed="${sel.has(f.id)}"><span class="cp-img">${f.thumb ? `<img loading="lazy" alt="" src="${esc(getApi().posterUrl(f.thumb, 200))}">` : ''}<b>✓</b></span><span class="cp-name1">${esc(f.title)}</span><span class="cp-yr">${esc(f.year || '')}</span></button>`).join('');
      q('.cp-count').textContent = `${sel.size} chosen${shown.length > 300 ? ` · showing the first 300 of ${shown.length}, type to narrow it down` : ''}`;
    };
    draw();
    let alive = true;
    const close = () => { if (!alive) return; alive = false; box.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
    q('.mv-editx').addEventListener('click', close);
    q('.cp-find').addEventListener('input', draw);
    q('.cp-grid').addEventListener('click', (e) => {
      const b = e.target.closest('.cp-tile'); if (!b) return;
      const id = b.dataset.id;
      if (sel.has(id)) sel.delete(id); else sel.add(id);
      b.classList.toggle('on', sel.has(id)); b.setAttribute('aria-pressed', String(sel.has(id)));
      q('.cp-count').textContent = q('.cp-count').textContent.replace(/^\d+ chosen/, `${sel.size} chosen`);
    });
    q('.cp-save').addEventListener('click', async () => {
      const nm = ask ? q('.cp-name').value.trim() : '';
      if (ask && !nm) { q('.cp-msg').textContent = 'Give the collection a name.'; q('.cp-msg').classList.add('bad'); return; }
      if (ask && !sel.size) { q('.cp-msg').textContent = 'Choose at least one film.'; q('.cp-msg').classList.add('bad'); return; }
      const btn = q('.cp-save'); btn.disabled = true; q('.cp-msg').classList.remove('bad'); q('.cp-msg').textContent = 'Saving to Plex…';
      try { await onSave(nm, [...sel]); close(); }
      catch (err) { q('.cp-msg').textContent = err.message || 'Plex did not accept it.'; q('.cp-msg').classList.add('bad'); btn.disabled = false; }
    });
    (ask ? q('.cp-name') : q('.cp-find')).focus();
  }

  host.addEventListener('click', async (e) => {
    const card = e.target.closest('.col-card');
    if (card) { openId = card.dataset.col; return drawOne(openId); }
    if (e.target.closest('.col-back')) { openId = null; return drawList(); }
    const api = getApi(), lib = getLibKey();
    if (e.target.closest('.col-new')) {
      return picker({ title: 'New collection', ask: true, start: [], onSave: async (name, ids) => {
        await api.colCreate(lib, name, ids);
        await load(); drawList();
      } });
    }
    const c = (list || []).find((x) => x.id === openId);
    if (!c) return;
    if (e.target.closest('.col-pick')) {
      const had = new Set(host._ids || []);
      return picker({ title: `Films in “${c.title}”`, ask: false, start: [...had], onSave: async (_n, ids) => {
        const now = new Set(ids);
        const add = ids.filter((i) => !had.has(i)), rem = [...had].filter((i) => !now.has(i));
        if (add.length) await api.colAdd(c.id, lib, add);
        if (rem.length) await api.colRemove(c.id, lib, rem);
        await load(); drawOne(c.id);
      } });
    }
    if (e.target.closest('.col-rename')) {
      const nm = prompt('New name for this collection', c.title);
      if (nm && nm.trim() && nm.trim() !== c.title) {
        try { await api.colRename(c.id, lib, nm.trim()); await load(); drawOne(c.id); } catch (err) { host.querySelector('.col-msg').textContent = err.message || 'Plex did not accept the new name.'; }
      }
      return;
    }
    if (e.target.closest('.col-del')) {
      const b = e.target.closest('.col-del');
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Really delete?'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'Delete'; }, 5000); return; }
      try { await api.tidyCollection(c.id, lib); openId = null; await load(); drawList(); } catch (err) { host.querySelector('.col-msg').textContent = err.message || 'Plex did not accept that.'; }
    }
  });
  // a film opened from a collection: Back should return here
  host.addEventListener('click', (e) => {
    const f = e.target.closest('.col-films .mv-card'); if (!f) return;
    openFilm(f.dataset.id, () => { host.hidden = false; grid.hidden = true; if (openId) drawOne(openId); });
  });

  return {
    async show() { host.hidden = false; grid.hidden = true; if (list === null) { host.innerHTML = '<p class="e-note">Loading collections…</p>'; await load(); } if (openId) drawOne(openId); else drawList(); },
    hide() { host.hidden = true; },
    active() { return !host.hidden; },
    forget() { list = null; openId = null; },
    redraw() { if (!host.hidden && !openId && list) drawList(); },
  };
}
