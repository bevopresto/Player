// The cast row on a film's or show's page: a photo, the actor's name and the character they play.
// Clicking someone lists everything else of theirs on the Plex server (see search.js openPerson).
export function castHtml(cast, esc, api) {
  if (!cast || !cast.length) return '';
  const face = (c) => (c.thumb
    ? `<img loading="lazy" alt="" src="${esc(api.posterUrl(c.thumb, 160))}" data-direct="${esc(c.thumb)}">`
    : `<span class="cr-initial">${esc((c.name || '?').trim().charAt(0))}</span>`);
  return `<section class="cr" aria-label="Cast"><h3 class="cr-h">Cast</h3><div class="cr-row">${cast.slice(0, 30).map((c, i) =>
    `<button type="button" class="cr-p" data-i="${i}" title="Other films and shows with ${esc(c.name)}"><span class="cr-face">${face(c)}</span>`
    + `<b>${esc(c.name)}</b>${c.role ? `<small>${esc(c.role)}</small>` : ''}</button>`).join('')}</div></section>`;
}
export function wireCast(container, cast, onPerson) {
  const row = container.querySelector('.cr'); if (!row) return;
  // if Plex can't resize an actor's photo, load it straight from where it lives
  row.querySelectorAll('img[data-direct]').forEach((img) => img.addEventListener('error', () => {
    const d = img.dataset.direct; img.removeAttribute('data-direct');
    if (d && /^https?:/.test(d)) img.src = d; else img.replaceWith(Object.assign(document.createElement('span'), { className: 'cr-initial', textContent: '·' }));
  }, { once: true }));
  row.addEventListener('click', (e) => { const b = e.target.closest('.cr-p'); if (b && onPerson) onPerson(cast[Number(b.dataset.i)]); });
}
