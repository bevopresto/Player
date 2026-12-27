// Looks an album up on MusicBrainz (and its Wikipedia page, when MusicBrainz links one) so Player can show what it found.
// Nothing here changes Plex: the page shows the answer, and the person chooses what to apply.
const https = require('https');
const http = require('http');

const MB = process.env.MB_URL || 'https://musicbrainz.org';
const WIKI = process.env.WIKI_URL || 'https://en.wikipedia.org';
const WIKIDATA = process.env.WIKIDATA_URL || 'https://www.wikidata.org';
const UA = 'Player/1.0 (personal Plex front end)';
const ITUNES = process.env.ITUNES_URL || 'https://itunes.apple.com';
const CAA = process.env.CAA_URL || 'https://coverartarchive.org';
const TMDB = process.env.TMDB_URL || 'https://api.themoviedb.org';
const TMDB_IMG = 'https://image.tmdb.org/t/p';
const FANART = process.env.FANART_URL || 'https://webservice.fanart.tv';

// MusicBrainz asks for no more than about one request a second
let gate = Promise.resolve();
function slot() {
  const p = gate.then(() => new Promise((r) => setTimeout(r, process.env.MB_URL ? 0 : 1100)));
  gate = p;
  return p;
}
function getJson(url, wait) {
  return (wait ? slot() : Promise.resolve()).then(() => new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(u, { headers: { 'User-Agent': UA, Accept: 'application/json' } }, (r) => {
      let t = ''; r.setEncoding('utf8');
      r.on('data', (d) => { t += d; if (t.length > 3e6) req.destroy(new Error('Too big')); });
      r.on('end', () => {
        if (r.statusCode === 404) return resolve(null);
        if (r.statusCode === 503 || r.statusCode === 429) return reject(new Error('MusicBrainz is busy. Try again in a moment.'));
        if (r.statusCode < 200 || r.statusCode >= 300) return reject(new Error(`The lookup site answered ${r.statusCode}.`));
        try { resolve(JSON.parse(t)); } catch { reject(new Error('The lookup site gave an answer that could not be read.')); }
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('The lookup site did not answer in time.')));
    req.on('error', (e) => reject(new Error(e.message.startsWith('The lookup') || e.message.startsWith('MusicBrainz') ? e.message : `Could not reach the lookup site (${e.message}).`)));
  }));
}
const clean = (s) => String(s || '').replace(/["\\]/g, ' ').replace(/[+\-&|!(){}[\]^~*?:/]/g, ' ').replace(/\s+/g, ' ').trim();
const nice = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());

// Takes the extras off a title that MusicBrainz is unlikely to know: "(Remastered)", "[Deluxe]", "- 25th Anniversary Edition"...
function trimTitle(t) {
  let x = String(t || '').replace(/\s*[([][^)\]]*[)\]]/g, ' ');
  x = x.replace(/\s+[-–—:]\s+[^-–—:]*\b(deluxe|remaster(ed)?|edition|expanded|anniversary|bonus|version|mix|soundtrack|ost|score|dts|atmos|hi-?res|stereo|mono)\b.*$/i, ' ');
  x = x.replace(/\b(original (motion picture )?(soundtrack|score)|ost)\b/ig, ' ');
  return x.replace(/\s+/g, ' ').trim();
}
async function ask(title, artist) {
  title = clean(title); artist = clean(artist);
  if (!title) return [];
  const q = `releasegroup:"${title}"` + (artist && !/^various artists$/i.test(artist) ? ` AND artist:"${artist}"` : '');
  const j = await getJson(`${MB}/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=10`, true);
  return ((j && j['release-groups']) || []).map((g) => ({
    mbid: g.id,
    title: g.title || '',
    artist: (g['artist-credit'] || []).map((a) => (a.name || '') + (a.joinphrase || '')).join('') || '',
    year: /^\d{4}/.test(g['first-release-date'] || '') ? g['first-release-date'].slice(0, 4) : '',
    type: [g['primary-type'], ...(g['secondary-types'] || [])].filter(Boolean).join(' · '),
    score: Number(g.score) || 0,
  }));
}
// tries the title as typed, and if that finds nothing, a trimmed title, then without the artist
async function search(title, artist) {
  if (!clean(title)) throw new Error('Type an album title to look up.');
  const trimmed = trimTitle(title);
  const steps = [[title, artist, '']];
  if (trimmed && clean(trimmed) !== clean(title)) steps.push([trimmed, artist, `Nothing for “${title}”, so this is the result for “${trimmed}”.`]);
  steps.push([title, '', 'Nothing with that artist, so this ignores the artist.']);
  if (trimmed && clean(trimmed) !== clean(title)) steps.push([trimmed, '', `Nothing with that artist, so this ignores the artist and uses “${trimmed}”.`]);
  for (const [t, a, note] of steps) {
    if (!clean(a) && !clean(artist) && note) continue;   // there was no artist to drop
    const list = await ask(t, a);
    if (list.length) return { list, note };
  }
  return { list: [], note: '' };
}

async function wikipediaText(rels) {
  let title = '';
  for (const r of rels) {
    const res = r.url && r.url.resource;
    if (!res) continue;
    if (r.type === 'wikipedia') { const m = /\/wiki\/([^#?]+)/.exec(res); if (m) { title = decodeURIComponent(m[1]); break; } }
  }
  if (!title) {
    const wd = rels.find((r) => r.type === 'wikidata' && r.url && /\/(Q\d+)/.test(r.url.resource));
    if (wd) {
      const q = /\/(Q\d+)/.exec(wd.url.resource)[1];
      const j = await getJson(`${WIKIDATA}/wiki/Special:EntityData/${q}.json`, false).catch(() => null);
      const ent = j && j.entities && j.entities[q];
      const s = ent && ent.sitelinks && ent.sitelinks.enwiki;
      if (s && s.title) title = s.title;
    }
  }
  if (!title) return '';
  const j = await getJson(`${WIKI}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, false).catch(() => null);
  if (!j || j.type === 'disambiguation') return '';
  return String(j.extract || '').trim();
}

async function detail(mbid) {
  if (!/^[0-9a-f-]{36}$/i.test(mbid)) throw new Error('Bad lookup number.');
  const g = await getJson(`${MB}/ws/2/release-group/${mbid}?inc=genres+tags+url-rels&fmt=json`, true);
  if (!g) throw new Error('MusicBrainz no longer has that entry.');
  const genres = (g.genres || []).slice().sort((a, b) => (b.count || 0) - (a.count || 0)).map((x) => nice(x.name)).slice(0, 6);
  const tags = genres.length ? [] : (g.tags || []).slice().sort((a, b) => (b.count || 0) - (a.count || 0)).map((x) => nice(x.name)).slice(0, 4);
  let summary = '';
  try { summary = await wikipediaText(g.relations || []); } catch { /* the text is a bonus */ }
  return {
    mbid, title: g.title || '',
    year: /^\d{4}/.test(g['first-release-date'] || '') ? g['first-release-date'].slice(0, 4) : '',
    genre: genres.length ? genres : tags,
    summary,
  };
}

/* ---------- better art: searches artwork libraries for an album cover or a film/show poster ---------- */
// Each result: { url (the full-size picture), thumb (a small copy to show), source, label }.
// Sources that need no sign-up: Apple's iTunes store (albums, films, TV) and the Cover Art Archive (albums).
const loose = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
function close(a, b) {   // do two titles name the same thing? (ignores case, punctuation, "the", bracketed extras)
  const x = loose(trimTitle(a)).replace(/^the /, ''), y = loose(trimTitle(b)).replace(/^the /, '');
  return !!x && !!y && (x === y || x.startsWith(y + ' ') || y.startsWith(x + ' '));
}
const big = (u, n) => String(u || '').replace(/\/\d+x\d+(bb|cc)?(-\d+)?\.(jpg|png|webp)$/i, `/${n}x${n}bb.jpg`);

async function itunes(kind, title, artist, year) {
  const media = kind === 'album' ? 'music' : kind === 'movie' ? 'movie' : 'tvShow';
  const entity = kind === 'album' ? 'album' : kind === 'movie' ? 'movie' : 'tvSeason';
  const term = kind === 'album' && artist && !/^various artists$/i.test(artist) ? `${artist} ${trimTitle(title) || title}` : (trimTitle(title) || title);
  // the Australian store first, then the US one (it often has more, and sometimes sharper, artwork)
  const results = [];
  for (const country of ['au', 'us']) {
    const j = await getJson(`${ITUNES}/search?term=${encodeURIComponent(term)}&media=${media}&entity=${entity}&limit=25&country=${country}`);
    results.push(...((j && j.results) || []));
  }
  const out = [], seenArt = new Set();
  for (const r of results) {
    if (!r.artworkUrl100 || seenArt.has(big(r.artworkUrl100, 3000))) continue;
    const name = kind === 'album' ? r.collectionName : kind === 'movie' ? r.trackName : String(r.collectionName || '').replace(/,?\s*(season|series)\s*\d+.*$/i, '');
    if (!name || !r.artworkUrl100 || !close(name, title)) continue;
    const y = Number(String(r.releaseDate || '').slice(0, 4)) || 0;
    if (kind === 'movie' && year && y && Math.abs(y - Number(year)) > 1) continue;
    seenArt.add(big(r.artworkUrl100, 3000));
    out.push({
      url: big(r.artworkUrl100, 3000), thumb: big(r.artworkUrl100, 600), source: 'Apple',
      label: [kind === 'album' ? r.artistName : '', r.collectionName && kind !== 'album' ? r.collectionName : (kind === 'movie' ? r.trackName : ''), y || ''].filter(Boolean).join(' · '),
    });
  }
  return out.slice(0, 8);
}
async function coverArtArchive(title, artist) {
  let groups = [];
  try { groups = await ask(title, artist); } catch { groups = []; }
  if (!groups.length && trimTitle(title) !== title) { try { groups = await ask(trimTitle(title), artist); } catch { /* fine */ } }
  const out = [];
  for (const g of groups.filter((x) => x.score >= 85).slice(0, 3)) {
    let j = null;
    try { j = await getJson(`${CAA}/release-group/${g.mbid}`); } catch { j = null; }
    for (const im of ((j && j.images) || []).filter((i) => i.front || (i.types || []).includes('Front')).slice(0, 2)) {
      const full = String(im.image || '').replace(/^http:/, 'https:');
      const th = (im.thumbnails && (im.thumbnails['500'] || im.thumbnails.large || im.thumbnails['250'])) || full;
      if (full) out.push({ url: full, thumb: String(th).replace(/^http:/, 'https:'), source: 'Cover Art Archive', label: [g.artist, g.year].filter(Boolean).join(' · ') });
    }
  }
  return out;
}
// TMDB (needs your free key): every poster and backdrop for the film or show, with their sizes.
// The TMDB number for a film or show: from Plex's own ids if it has them, otherwise by searching the title.
async function tmdbId(kind, title, year, ids, key) {
  const k = encodeURIComponent(key), type = kind === 'movie' ? 'movie' : 'tv';
  let id = ids.tmdb || '';
  if (!id && ids.imdb) {
    const f = await getJson(`${TMDB}/3/find/${encodeURIComponent(ids.imdb)}?api_key=${k}&external_source=imdb_id`);
    const hit = ((f && (kind === 'movie' ? f.movie_results : f.tv_results)) || [])[0];
    if (hit) id = String(hit.id);
  }
  if (!id && ids.tvdb && kind === 'show') {
    const f = await getJson(`${TMDB}/3/find/${encodeURIComponent(ids.tvdb)}?api_key=${k}&external_source=tvdb_id`);
    const hit = ((f && f.tv_results) || [])[0];
    if (hit) id = String(hit.id);
  }
  if (!id) {   // no id from Plex: search by title (and year)
    const yp = year ? (kind === 'movie' ? `&year=${encodeURIComponent(year)}` : `&first_air_date_year=${encodeURIComponent(year)}`) : '';
    let s = await getJson(`${TMDB}/3/search/${type}?api_key=${k}&query=${encodeURIComponent(trimTitle(title) || title)}${yp}`);
    if (!(s && s.results && s.results.length) && yp) s = await getJson(`${TMDB}/3/search/${type}?api_key=${k}&query=${encodeURIComponent(trimTitle(title) || title)}`);
    const hit = ((s && s.results) || []).find((r) => close(r.title || r.name, title)) || ((s && s.results) || [])[0];
    if (hit) id = String(hit.id);
  }
  return id;
}
async function tmdb(kind, pic, title, year, ids, key) {
  const k = encodeURIComponent(key), type = kind === 'movie' ? 'movie' : 'tv';
  const id = await tmdbId(kind, title, year, ids, key);
  if (!id) return [];
  const j = await getJson(`${TMDB}/3/${type}/${id}/images?api_key=${k}&include_image_language=en,null`);
  // English or no writing only (asked for above); banners put the ones with no writing first, posters put English first
  const rank = (im) => (im.iso_639_1 ? (pic === 'art' ? 1 : 0) : (pic === 'art' ? 0 : 1));
  const list = ((j && (pic === 'art' ? j.backdrops : j.posters)) || []).filter((im) => !im.iso_639_1 || im.iso_639_1 === 'en').sort((a, b) => rank(a) - rank(b));
  return list.map((im) => ({
    url: `${TMDB_IMG}/original${im.file_path}`, thumb: `${TMDB_IMG}/${pic === 'art' ? 'w780' : 'w342'}${im.file_path}`,
    w: im.width || 0, h: im.height || 0, source: 'TMDB',
    label: [im.iso_639_1 ? im.iso_639_1.toUpperCase() : 'No text', im.vote_count ? `${im.vote_count} votes` : ''].filter(Boolean).join(' · '),
  })).slice(0, 40);
}
// fanart.tv (needs your free key): hand-picked HD posters and backgrounds, found by the film's TMDB/IMDb id or the show's TVDB id.
async function fanart(kind, pic, ids, key) {
  const k = encodeURIComponent(key);
  let j = null;
  if (kind === 'movie' && (ids.tmdb || ids.imdb)) j = await getJson(`${FANART}/v3/movies/${encodeURIComponent(ids.tmdb || ids.imdb)}?api_key=${k}`);
  else if (kind === 'show' && ids.tvdb) j = await getJson(`${FANART}/v3/tv/${encodeURIComponent(ids.tvdb)}?api_key=${k}`);
  else return [];
  const groups = kind === 'movie' ? (pic === 'art' ? ['moviebackground'] : ['movieposter']) : (pic === 'art' ? ['showbackground'] : ['tvposter']);
  const out = [];
  for (const g of groups) for (const im of ((j && j[g]) || [])) {
    const url = String(im.url || '').replace(/^http:/, 'https:');
    if (!url) continue;
    const lang = String(im.lang || '').toLowerCase();
    if (lang && lang !== 'en' && lang !== '00') continue;   // English or no writing only
    out.push({ url, thumb: url.replace('/fanart/', '/preview/'), w: pic === 'art' ? 1920 : 1000, h: pic === 'art' ? 1080 : 1426, source: 'fanart.tv',
      label: [im.lang && im.lang !== '00' ? im.lang.toUpperCase() : 'No text', im.likes ? `${im.likes} likes` : ''].filter(Boolean).join(' · ') });
  }
  // banners: pictures with no writing first; posters: English first
  const rank = (x) => (x.label.startsWith('No text') ? (pic === 'art' ? 0 : 1) : (pic === 'art' ? 1 : 0));
  return out.sort((a, b) => rank(a) - rank(b)).slice(0, 30);
}

async function findArt(kind, title, artist, year, opts = {}) {
  if (!['album', 'movie', 'show'].includes(kind)) throw new Error('Unknown kind of picture.');
  if (!String(title || '').trim()) throw new Error('Needs a title to search for.');
  const pic = opts.pic === 'art' ? 'art' : 'poster', ids = opts.ids || {}, keys = opts.keys || {};
  // each source reports what went wrong instead of failing quietly, so the page can say why nothing turned up
  const notes = [];
  const tryIt = (name, p) => p.then((l) => { if (!l.length) notes.push(`${name}: nothing matching "${title}"`); return l; },
    (e) => { notes.push(`${name}: ${e.message || 'failed'}`); return []; });
  const jobs = [];
  if (kind === 'album') {
    jobs.push(tryIt('Apple', itunes(kind, title, artist, year)));
    jobs.push(tryIt('Cover Art Archive', coverArtArchive(title, artist)));
  } else {
    // Apple's film search stopped answering in late 2026, so films and shows use TMDB and fanart.tv (free keys)
    if (keys.tmdb) jobs.push(tryIt('TMDB', tmdb(kind, pic, title, year, ids, keys.tmdb)));
    else notes.push('TMDB: add your free TMDB key in Settings → Artwork');
    if (keys.fanart) jobs.push(tryIt('fanart.tv', fanart(kind, pic, ids, keys.fanart)));
    else notes.push('fanart.tv: add a key in Settings → Artwork for more');
  }
  const all = (await Promise.all(jobs)).flat();
  const seen = new Set();
  return { list: all.filter((r) => (seen.has(r.url) ? false : seen.add(r.url))), notes };
}

function route(req, res, json) {
  const u = new URL(req.url, 'http://localhost');
  if (req.method !== 'GET' || req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  const fail = (e) => json(res, 502, { ok: false, error: e.message || 'Lookup failed' });
  if (u.pathname === '/lookup/search') return search(u.searchParams.get('title') || '', u.searchParams.get('artist') || '').then((r) => json(res, 200, { ok: true, list: r.list, note: r.note }), fail);
  if (u.pathname === '/lookup/detail') return detail(u.searchParams.get('mbid') || '').then((d) => json(res, 200, { ok: true, ...d }), fail);
  json(res, 404, { ok: false, error: 'Not found' });
}
// Facts for a film page from TMDB: box office and budget (US dollars, worldwide), and the Australian classification
// and release date where TMDB has them. Returns null when there's no key or TMDB doesn't know the film.
async function filmFacts(title, year, ids, key) {
  if (!key) return null;
  const id = await tmdbId('movie', title, year, ids, key);
  if (!id) return null;
  const j = await getJson(`${TMDB}/3/movie/${id}?api_key=${encodeURIComponent(key)}&append_to_response=release_dates`);
  if (!j || !j.id) return null;
  const pick = (cc) => {
    const r = ((j.release_dates && j.release_dates.results) || []).find((x) => x.iso_3166_1 === cc);
    const list = (r && r.release_dates) || [];
    const cert = (list.find((d) => d.certification && (d.type === 3 || d.type === 4)) || list.find((d) => d.certification) || {}).certification || '';
    const theatrical = list.filter((d) => d.type === 3 || d.type === 2).map((d) => d.release_date).sort()[0] || '';
    return { cert: cert.trim(), date: theatrical ? theatrical.slice(0, 10) : '' };
  };
  const au = pick('AU');
  return {
    tmdb: String(j.id), revenue: Number(j.revenue) || 0, budget: Number(j.budget) || 0,
    certAU: au.cert, releasedAU: au.date, released: j.release_date || '', tagline: j.tagline || '',
    studios: (j.production_companies || []).slice(0, 2).map((c) => c.name).filter(Boolean),
  };
}

// For a TV show: just the Australian classification, where TMDB has one.
async function showFacts(title, year, ids, key) {
  if (!key) return null;
  const id = await tmdbId('show', title, year, ids, key);
  if (!id) return null;
  const j = await getJson(`${TMDB}/3/tv/${id}/content_ratings?api_key=${encodeURIComponent(key)}`);
  const au = ((j && j.results) || []).find((r) => r.iso_3166_1 === 'AU');
  return { tmdb: String(id), certAU: (au && au.rating ? String(au.rating).trim() : '') };
}

module.exports = { findArt, filmFacts, showFacts, route };
