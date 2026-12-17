// A "Show in folder" button next to a film file's path. The helper opens Explorer on the computer it runs on.
const attr = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
export const revealBtn = (id, i, file) => `<button type="button" class="mv-reveal" data-id="${id}" data-i="${i}" title="Open the folder with this file selected">Show in folder</button>${file ? `<button type="button" class="mv-reveal mv-copy" data-path="${attr(file)}" title="Copy the full path so you can paste it into Explorer">Copy path</button>` : ''}`;

// copies text; falls back to the old way when the page isn't on a secure address (such as http://mediaserver:5173)
async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* try the old way */ }
  const t = document.createElement('textarea');
  t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:-1000px;opacity:0';
  document.body.appendChild(t); t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* no */ }
  t.remove();
  return ok;
}

export function wireReveal(container) {
  container.addEventListener('click', async (e) => {
    const b = e.target.closest('.mv-reveal');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    if (b.classList.contains('mv-copy')) {
      const was = b.textContent, ok = await copyText(b.dataset.path || '');
      b.textContent = ok ? 'Copied' : 'Couldn’t copy';
      setTimeout(() => { b.textContent = was; }, 1800);
      return;
    }
    const was = b.textContent; b.disabled = true; b.textContent = 'Opening…';
    let r;
    try { r = await (await fetch('/local/reveal-film', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify({ id: b.dataset.id, index: Number(b.dataset.i) || 0 }) })).json(); }
    catch { r = { ok: false, error: 'Couldn’t reach the Player helper.' }; }
    let note = b.parentElement.querySelector('.mv-revnote');
    if (r.ok) { if (note) note.remove(); }
    else {
      if (!note) { note = document.createElement('span'); note.className = 'mv-revnote'; b.parentElement.append(note); }   // after both buttons, never between them
      note.textContent = r.error || 'Couldn’t open it.';
    }
    b.textContent = r.ok ? 'Opened' : was; b.disabled = false;
    if (r.ok) setTimeout(() => { b.textContent = was; }, 2000);
  });
}
