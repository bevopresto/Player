// The classification badge and review-score row shared by film and TV show pages.
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const certText = (c) => String(c || '').replace(/^[a-z]{2}\//i, '').trim();
function certHtml(c) { const t = certText(c); return t ? `<b class="mv-cert" title="Classification">${esc(t)}</b>` : ''; }
const SCORE = {
  imdb: () => '<i class="sc-imdb">IMDb</i>',
  critics: (bad) => bad ? '<svg class="sc-ic" viewBox="0 0 20 20" aria-hidden="true"><path fill="#7cb342" d="M10 2l1.6 3.6 3.9-.8-1.9 3.4 3.4 1.9-3.6 1.4 1 3.8-3.5-1.8L8 17l-.6-3.9L3.5 13l2.6-2.9L3 7.6l3.9-.2L7.5 3.6z"/></svg>'
    : '<svg class="sc-ic" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="11.5" r="7" fill="#fa320a"/><path fill="#00912d" d="M7 3.5c1.2.6 2.2.6 3 0 .8.6 1.8.6 3 0-.4 1.4-1.6 2.2-3 2.2S7.4 4.9 7 3.5z"/></svg>',
  audience: (bad) => bad ? '<svg class="sc-ic" viewBox="0 0 20 20" aria-hidden="true"><path fill="#7cb342" d="M3 13l10-6 2 3.5-10 6z"/><circle cx="16" cy="6" r="2" fill="#f5e6b8"/><circle cx="17.5" cy="9" r="1.6" fill="#f5e6b8"/></svg>'
    : '<svg class="sc-ic" viewBox="0 0 20 20" aria-hidden="true"><path fill="#fa320a" d="M5 8h10l-1.4 10H6.4z"/><path fill="#fff" d="M7.6 8h1.4l.3 10H8.1zM11 8h1.4l-.5 10h-1.2z"/><circle cx="7" cy="6.5" r="2.2" fill="#f5e6b8"/><circle cx="10" cy="5.2" r="2.4" fill="#f5e6b8"/><circle cx="13" cy="6.5" r="2.2" fill="#f5e6b8"/></svg>',
  tmdb: () => '<i class="sc-tmdb">TMDB</i>',
};
const SCORE_NAME = { imdb: 'IMDb rating', critics: 'Rotten Tomatoes critics', audience: 'Rotten Tomatoes audience', tmdb: 'TMDB users' };
function scoresHtml(list) {
  if (!list || !list.length) return '';
  return `<p class="mv-scores">${list.map((s) => `<span title="${SCORE_NAME[s.k]}">${SCORE[s.k](s.bad)}${esc(s.text)}</span>`).join('')}</p>`;
}

export { certHtml, scoresHtml, certText };
