// Talks to Plex. This replaces subsonic.js: it answers the same questions (albums, tracks, search, art, streams)
// but in Plex's "language", and hands the app the same kind of album and track objects it already knows.
//
// Your Plex password is never seen here. You sign in with a short link code (like signing in on a TV), and the
// sign-in token stays in plex-auth.json next to server.js. The helper adds it to every request, so this page never holds it.

// The libraries chosen in Settings for "Continue watching" (their Plex keys); empty means the usual two.
export function continueLibs() { try { const v = JSON.parse(localStorage.getItem('player.continueLibs') || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } }

export class AuthError extends Error {}
export class NetworkError extends Error {}

const SESSION_KEY = 'player.plex.session';

// The browser only remembers "this PC has signed in"; the real token lives with the helper.
export function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY));
    return s && s.plex ? s : null;
  } catch {
    return null;
  }
}
export function saveSession(session) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* private window: sign in again next time */ }
}
export function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing to clear */ }
  post('/plex-auth/signout').catch(() => {});
}

function post(path, body) {
  return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
}

// When something goes wrong, leave a note in plex-trace.txt (next to server.js) so it can be read later.
export function trace(message) {
  post('/plex-trace', { message: String(message).slice(0, 2000) }).catch(() => {});
}

/* ---------- signing in with a link code ---------- */
export async function startLink() {
  const r = await post('/plex-auth/start');
  if (!r.ok) throw new Error(r.error || 'Could not get a code from Plex.');
  return { id: r.id, code: r.code };
}
// true once the code has been entered at plex.tv/link
export async function checkLink(pin) {
  const r = await post('/plex-auth/check', pin);
  if (!r.ok) { const e = new Error(r.error || 'Could not check the code.'); e.expired = !!r.expired; throw e; }
  return !!r.signedIn;
}

/* ---------- turning Plex's details into what the app expects ---------- */
const LOSSLESS = new Set(['flac', 'alac', 'wav', 'aiff', 'ape', 'wavpack', 'tta', 'dsd']);

// The app decides "lossless", "hi-res" and the file type from a short suffix, so work out the best one.
function suffixOf(codec, container) {
  const c = String(codec || '').toLowerCase();
  const k = String(container || '').toLowerCase();
  if (c === 'flac') return 'flac';
  if (c === 'alac') return 'alac';
  if (c === 'aac') return 'm4a';
  if (c === 'mp3') return 'mp3';
  if (c === 'opus') return 'opus';
  if (c === 'vorbis') return 'ogg';
  if (c === 'wavpack') return 'wv';
  if (c === 'ape') return 'ape';
  if (c === 'tta') return 'tta';
  if (c.startsWith('dsd')) return 'dsf';
  if (c.startsWith('pcm')) return k === 'aiff' || k === 'aif' ? 'aiff' : 'wav';
  if (c === 'wmav2' || c === 'wmapro' || c === 'wmalossless') return 'wma';
  return k || c;
}
function isLossless(codec) {
  const c = String(codec || '').toLowerCase();
  return LOSSLESS.has(c) || c.startsWith('pcm') || c.startsWith('dsd');
}

const iso = (unix) => (unix ? new Date(unix * 1000).toISOString() : '');
const str = (v) => (v === undefined || v === null ? '' : String(v));

function toAlbum(m) {
  const genres = (m.Genre || []).map((g) => ({ name: g.tag })).filter((g) => g.name);
  return {
    id: str(m.ratingKey),
    // some files carry no tags at all (a bare .dts file, say): Plex then keeps the title empty and shows its sort title instead
    name: m.title || m.titleSort || '',
    artist: m.parentTitle || '',
    artistId: str(m.parentRatingKey),
    coverArt: m.thumb || '',
    // Plex says how many tracks an album has in leafCount (or childCount). If it says nothing, leave it unknown:
    // the app hides albums that claim 0 tracks, so a missing number must never turn into 0.
    songCount: Number.isFinite(Number(m.leafCount)) ? Number(m.leafCount) : (Number.isFinite(Number(m.childCount)) ? Number(m.childCount) : undefined),
    duration: Math.round((m.duration || 0) / 1000),
    year: m.year || 0,
    released: m.originallyAvailableAt || '',
    genre: genres.length ? genres[0].name : '',
    genres,
    created: iso(m.addedAt),
    summary: m.summary || '',
    libKey: m.librarySectionID ? str(m.librarySectionID) : '',
  };
}

// A film as the app uses it. `versions` holds each file Plex has for it (a 4K copy and a 1080p copy, say).
// The cast, in Plex's billing order: { id, name, role, thumb }
function castOf(m) {
  return (m.Role || []).filter((r) => r && r.tag).map((r) => ({ id: str(r.id || ''), name: r.tag, role: r.role || '', thumb: r.thumb || '' }));
}
function toMovie(m) {
  const versions = (m.Media || []).map((x) => {
    const part = (x.Part || [])[0] || {};
    const streams = part.Stream || [];
    const v = streams.find((s) => s.streamType === 1) || {};
    // `n` is the track's place among its kind (1st sound track, 2nd...). mpv numbers its tracks the same way.
    const audio = streams.filter((s) => s.streamType === 2).map((s, i) => ({
      n: i + 1, codec: String(s.codec || '').toLowerCase(), profile: String(s.profile || '').toLowerCase(), channels: s.channels || 0,
      title: s.displayTitle || '', language: s.languageTag || s.language || '', isDefault: !!s.default, selected: !!s.selected,
    }));
    // Subtitles stored inside the film file (the ones mpv can pick by number). Separate subtitle files are left out.
    const subs = streams.filter((s) => s.streamType === 3 && !s.key).map((s, i) => ({
      n: i + 1, codec: String(s.codec || '').toLowerCase(), title: s.displayTitle || '', language: s.language || s.languageTag || '',
      forced: !!s.forced, isDefault: !!s.default, selected: !!s.selected, sdh: /sdh|hearing/i.test(s.displayTitle || s.title || ''),
    }));
    return {
      partKey: part.key || '', file: part.file || '', size: part.size || 0, container: x.container || '',
      width: x.width || v.width || 0, height: x.height || v.height || 0, resolution: x.videoResolution || '',
      bitrate: x.bitrate || 0, fps: Number(v.frameRate) || parseFloat(x.videoFrameRate) || 0,
      codec: x.videoCodec || v.codec || '', hdr: v.colorTrc === 'smpte2084' || v.colorTrc === 'arib-std-b67' || !!v.DOVIPresent,
      dolbyVision: !!v.DOVIPresent, hlg: v.colorTrc === 'arib-std-b67', bitDepth: v.bitDepth || 0, audio, subs,
    };
  }).filter((v) => v.partKey);
  versions.sort((a, b) => (b.width * b.height - a.width * a.height) || (b.bitrate - a.bitrate));
  return {
    id: str(m.ratingKey), title: m.title || '', year: m.year || 0, thumb: m.thumb || '', art: m.art || '', libKey: m.librarySectionID ? str(m.librarySectionID) : '',
    duration: Math.round((m.duration || 0) / 1000), summary: m.summary || '', versions, edition: m.editionTitle || '',
    resumeAt: Math.round((Number(m.viewOffset) || 0) / 1000), watched: (Number(m.viewCount) || 0) > 0,
    added: Number(m.addedAt) || 0, rating: m.contentRating || '', trailer: m.primaryExtraKey || '',
  };
}



// The film page's extra details from Plex: director, genres, studio, release date and the review scores.
function filmExtras(m) {
  return {
    directors: (m.Director || []).map((d) => d.tag).filter(Boolean),
    genres: (m.Genre || []).map((g) => g.tag).filter(Boolean),
    studio: m.studio || '', released: m.originallyAvailableAt || '',
    scores: scoresOf(m),
  };
}
// Review scores Plex keeps for a film: IMDb (out of 10), Rotten Tomatoes critics and audience, and TMDB (as percentages).
function scoresOf(m) {
  const out = new Map();
  const add = (image, value) => {
    const img = String(image || ''), v = Number(value);
    if (!img || !(v > 0)) return;
    let k, text;
    if (/^imdb:/.test(img)) { k = 'imdb'; text = v.toFixed(1); }
    else if (/rottentomatoes:\/\/image\.rating\.(ripe|rotten)/.test(img)) { k = 'critics'; text = Math.round(v * 10) + '%'; }
    else if (/rottentomatoes:\/\/image\.rating\.(upright|spilled)/.test(img)) { k = 'audience'; text = Math.round(v * 10) + '%'; }
    else if (/^themoviedb:/.test(img)) { k = 'tmdb'; text = Math.round(v * 10) + '%'; }
    else return;
    if (!out.has(k)) out.set(k, { k, text, bad: /rotten|spilled/.test(img) });
  };
  for (const r of m.Rating || []) add(r.image, r.value);
  add(m.ratingImage, m.rating); add(m.audienceRatingImage, m.audienceRating);
  return ['imdb', 'critics', 'audience', 'tmdb'].map((k) => out.get(k)).filter(Boolean);
}

// A TV show as the app uses it.
function toShow(m) {
  return {
    id: str(m.ratingKey), title: m.title || '', year: m.year || 0, thumb: m.thumb || '', art: m.art || '',
    libKey: m.librarySectionID ? str(m.librarySectionID) : '', summary: m.summary || '',
    seasons: Number(m.childCount) || 0, episodes: Number(m.leafCount) || 0, watched: Number(m.viewedLeafCount) || 0,
    added: Number(m.addedAt) || 0, lastViewed: Number(m.lastViewedAt) || 0,
    rating: m.contentRating || '', trailer: m.primaryExtraKey || '', studio: m.studio || '', network: m.network || '',
    genres: (m.Genre || []).map((g) => g.tag).filter(Boolean),
    theme: m.theme || '',
  };
}
// One episode: everything a film has (files, sound tracks, subtitles, resume point) plus where it sits in the show.
function toEpisode(m) {
  const e = toMovie(m);
  return Object.assign(e, {
    kind: 'episode', still: m.thumb || '', season: Number(m.parentIndex) || 0, number: Number(m.index) || 0,
    showId: str(m.grandparentRatingKey), showTitle: m.grandparentTitle || '', seasonId: str(m.parentRatingKey),
    aired: m.originallyAvailableAt || '', lastViewed: Number(m.lastViewedAt) || 0,
    art: m.grandparentArt || m.art || '', poster: m.grandparentThumb || '',
    watched: (Number(m.viewCount) || 0) > 0,
  });
}

// An item on the Home page: a film, a TV episode, a TV show. (Albums come from the album list the app already holds.)
function toHome(m) {
  const kind = m.type === 'episode' ? 'episode' : m.type === 'show' ? 'show' : 'movie';
  const duration = Math.round((m.duration || 0) / 1000);
  const resumeAt = Math.round((Number(m.viewOffset) || 0) / 1000);
  const base = {
    kind, id: str(m.ratingKey), title: m.title || '', year: m.year || 0, duration, resumeAt,
    partial: resumeAt > 0 && (!duration || resumeAt < duration * 0.95),
    summary: m.summary || '', added: Number(m.addedAt) || 0, lastViewed: Number(m.lastViewedAt) || 0,
    thumb: m.thumb || '', art: m.art || '',
  };
  if (kind === 'movie') { base.versions = toMovie(m).versions; base.edition = m.editionTitle || ''; base.trailer = m.primaryExtraKey || ''; } // versions: for the format and HDR icons
  if (kind === 'episode') {
    base.showId = str(m.grandparentRatingKey); base.show = m.grandparentTitle || ''; base.season = m.parentIndex || 0; base.episode = m.index || 0;
    base.poster = m.grandparentThumb || ''; base.art = m.grandparentArt || m.art || '';
    base.still = m.thumb || '';
  }
  if (kind === 'show') { base.trailer = m.primaryExtraKey || 'local'; base.seasons = Number(m.childCount) || 0; base.episodes = Number(m.leafCount) || 0; base.updated = Number(m.updatedAt) || 0; }
  return base;
}

export class Api {
  constructor(session) {
    this.session = session;
    this.parts = new Map();     // track id -> { key } (where Plex keeps the audio file)
    this.albumById = new Map(); // album id -> album (kept so tracks can borrow the album's cover and artist)
    this.sectionList = null;
  }

  // Asks Plex and returns its "MediaContainer" (every answer is wrapped in one).
  async call(path, params = {}) {
    const u = new URL('/plex' + path, location.origin);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    let res;
    try {
      res = await fetch(u, { headers: { Accept: 'application/json' } });
    } catch (err) {
      throw new NetworkError(err.message);
    }
    if (res.status === 401 || res.status === 403) throw new AuthError('Plex did not accept the sign-in.');
    if (!res.ok) {
      let why = '';
      try { why = (await res.text()).slice(0, 200); } catch { /* ignore */ }
      trace(`Plex answered ${res.status} for ${path}: ${why}`);
      throw new NetworkError(res.status === 502 ? (why || 'Could not reach Plex.') : `Plex answered with an error (${res.status}).`);
    }
    let body;
    try {
      body = await res.json();
    } catch {
      trace(`Plex sent a reply that is not JSON for ${path}`);
      throw new NetworkError('Plex sent a reply Player could not read.');
    }
    return (body && body.MediaContainer) || {};
  }

  ping() { return this.call('/identity'); }

  // Every music library on the server (an app may have several: HD, Lossless, Classical…).
  async sections() {
    if (this.sectionList) return this.sectionList;
    const mc = await this.call('/library/sections');
    const list = (mc.Directory || []).filter((d) => d.type === 'artist');
    trace(`music libraries: ${list.map((d) => `${d.title} (#${d.key})`).join(', ') || 'none found'}`);
    this.sectionList = list;
    return list;
  }

  // Every album in every music library.
  async allAlbums(onProgress) {
    const size = 500;
    const out = [];
    for (const sec of await this.sections()) {
      // Plex often leaves an album's genre blank but knows its artist's genre, so keep those as a fallback.
      const artistGenres = new Map();
      try {
        for (let off = 0; ; off += 2000) {
          const am = await this.call(`/library/sections/${sec.key}/all`, { type: 8, 'X-Plex-Container-Start': off, 'X-Plex-Container-Size': 2000 });
          const arr = am.Metadata || [];
          for (const x of arr) { const g = (x.Genre || []).map((t) => t.tag).filter(Boolean); if (g.length) artistGenres.set(str(x.ratingKey), g); }
          if (arr.length < 2000) break;
        }
      } catch (err) { trace(`artist genres not loaded: ${err.message}`); }
      for (let offset = 0; ; offset += size) {
        const mc = await this.call(`/library/sections/${sec.key}/all`, { type: 9, 'X-Plex-Container-Start': offset, 'X-Plex-Container-Size': size });
        const page = mc.Metadata || [];
        if (offset === 0) trace(`library "${sec.title}": first page has ${page.length} albums` + (page[0] ? `; fields: ${Object.keys(page[0]).join(',')}; leafCount=${page[0].leafCount} childCount=${page[0].childCount}` : ''));
        for (const m of page) {
          const a = toAlbum(m);
          if (!a.libKey) a.libKey = String(sec.key);
          if (!a.genres.length) {
            const g = artistGenres.get(a.artistId);
            if (g) { a.genres = g.map((name) => ({ name })); a.genre = g[0]; }
          }
          this.albumById.set(a.id, a);
          out.push(a);
        }
        if (onProgress) onProgress(out.length);
        if (page.length < size) break;
      }
    }
    // Plex's album list leaves out the sort title, which is the only name an untagged album has: ask for those few by number
    try {
      const blank = out.filter((a) => !a.name).map((a) => a.id);
      for (let i = 0; i < blank.length; i += 80) {
        const r = await this.call(`/library/metadata/${blank.slice(i, i + 80).join(',')}`);
        for (const m of (r && r.Metadata) || []) { const a = this.albumById.get(str(m.ratingKey)); if (a && !a.name) a.name = m.title || m.titleSort || ''; }
      }
      if (blank.length) trace(`${blank.length} albums had no title in Plex's list; names looked up again`);
    } catch (err) { trace(`blank album names not looked up: ${err.message}`); }
    const key = (s) => String(s || '').replace(/^the\s+/i, '').trim().toLowerCase();
    out.sort((x, y) => key(x.artist).localeCompare(key(y.artist)) || (x.year - y.year) || key(x.name).localeCompare(key(y.name)));
    return out;
  }

  // Turns one Plex track into the kind of track object the app uses. `album` may be missing (bulk track lists).
  toSong(m, album) {
    const media = (m.Media || [])[0] || {};
    const part = (media.Part || [])[0];
    if (!part) return null;
    const stream = (part.Stream || []).find((s) => s.streamType === 2) || {};
    const codec = media.audioCodec || stream.codec || '';
    const lossless = isLossless(codec);
    const id = str(m.ratingKey);
    this.parts.set(id, { key: part.key });
    const alb = album || this.albumById.get(str(m.parentRatingKey)) || null;
    // Plex keeps a track's own artist in "originalTitle" when it differs from the album artist (compilations).
    // Some files carry website/channel adverts as an extra artist (e.g. "www.t.me/xyz"); hide those pieces.
    const cleanArtist = (s) => {
      const text = String(s || '');
      const junk = /(^|\W)(www\.|https?:|t\.me\/)|\.(com|net|org|ru|info|me|to|cc|tv)(\/|$)/i;
      const bits = text.split(/,\s+|;\s*/);
      if (bits.length < 2) return text;
      const kept = bits.filter((p) => p && !junk.test(p));
      return kept.length && kept.length < bits.length ? kept.join(', ') : text;
    };
    const rawTrackArtist = cleanArtist(m.originalTitle);
    const trackArtist = rawTrackArtist && rawTrackArtist !== cleanArtist(m.grandparentTitle) ? rawTrackArtist : '';
    return {
      id,
      title: m.title || m.titleSort || String(part.file || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '',
      album: m.parentTitle || (alb && alb.name) || '',
      albumId: str(m.parentRatingKey || (alb && alb.id)),
      artist: trackArtist || m.grandparentTitle || (alb && alb.artist) || '',
      artistId: trackArtist ? '' : str(m.grandparentRatingKey),
      track: m.index || 0,
      discNumber: m.parentIndex || 1,
      duration: Math.round((part.duration || m.duration || 0) / 1000),
      year: m.year || (alb && alb.year) || 0,
      suffix: suffixOf(codec, media.container || part.container),
      bitRate: media.bitrate || stream.bitrate || 0,
      samplingRate: stream.samplingRate ? Number(stream.samplingRate) : 0,
      bitDepth: lossless && stream.bitDepth ? Number(stream.bitDepth) : 0,
      size: part.size || 0,
      path: part.file || '',
      coverArt: m.parentThumb || (alb && alb.coverArt) || m.thumb || '',
      created: iso(m.addedAt),
    };
  }

  // Plex's track listings leave out each track's bit depth and sample rate. Asking for the same tracks by ID includes them
  // (one request for up to 80 tracks), so swap those richer entries in. If that fails, the plain listing still works.
  async withDetails(items) {
    try {
      const ids = items.map((m) => m.ratingKey).filter(Boolean);
      const rich = new Map();
      for (let i = 0; i < ids.length; i += 80) {
        const r = await this.call(`/library/metadata/${ids.slice(i, i + 80).join(',')}`);
        for (const m of (r && r.Metadata) || []) rich.set(str(m.ratingKey), m);
      }
      return items.map((m) => rich.get(str(m.ratingKey)) || m);
    } catch { return items; }
  }

  // Every track in every music library, pages of 500, several at a time.
  async allTracks(total, albumIds, onProgress) {
    const size = 500;
    let done = 0;
    const out = [];
    const seen = new Set();
    const add = async (list) => {
      list = await this.withDetails(list);
      for (const m of list) {
        const s = this.toSong(m, null);
        if (s && !seen.has(s.id)) { seen.add(s.id); out.push(s); }
      }
      done = out.length;
      if (onProgress) onProgress(done);
    };
    for (const sec of await this.sections()) {
      const page = (offset) => this.call(`/library/sections/${sec.key}/all`, { type: 10, 'X-Plex-Container-Start': offset, 'X-Plex-Container-Size': size });
      const first = await page(0);
      await add(first.Metadata || []);
      const all = Number(first.totalSize) || (first.Metadata || []).length;
      const pages = Math.max(0, Math.ceil(all / size) - 1);
      let next = 1;
      const worker = async () => {
        while (next <= pages) { const n = next++; const mc = await page(n * size); await add(mc.Metadata || []); }
      };
      await Promise.all(Array.from({ length: Math.min(4, pages) }, worker));
    }
    return out;
  }

  // One album with its tracks.
  // Reads an album's details again from Plex (after the Edit window changed something) and updates what the app holds.
  async refreshAlbum(id) {
    id = str(id);
    const mc = await this.call(`/library/metadata/${id}`);
    const m = (mc.Metadata || [])[0];
    if (!m) return null;
    const fresh = toAlbum(m), old = this.albumById.get(id);
    if (old) { if (!fresh.libKey) fresh.libKey = old.libKey; for (const k of ['name', 'year', 'released', 'coverArt', 'summary', 'libKey']) old[k] = fresh[k]; return old; }
    this.albumById.set(id, fresh);
    return fresh;
  }
  async album(id) {
    id = str(id);
    const [kids, info] = await Promise.all([
      this.call(`/library/metadata/${id}/children`),
      this.albumById.has(id) ? null : this.call(`/library/metadata/${id}`),
    ]);
    let base = this.albumById.get(id);
    if (!base && info && info.Metadata && info.Metadata[0]) { base = toAlbum(info.Metadata[0]); this.albumById.set(id, base); }
    if (!base) base = { id, name: '', artist: '', artistId: '', coverArt: '', songCount: 0, duration: 0, year: 0, genre: '', genres: [], created: '' };
    const items = await this.withDetails(kids.Metadata || []);
    const song = items.map((m) => this.toSong(m, base)).filter(Boolean);
    // an album or track with no name on screen: write down what Plex actually sent, so it can be tracked down
    if (!base.name || song.some((s) => !s.title)) {
      const k = (kids.Metadata || [])[0] || {};
      trace(`album ${id} has a blank name or track title: name=${JSON.stringify(base.name)}, tracks=${items.length}, first track title=${JSON.stringify(k.title)}, its fields: ${Object.keys(k).join(',')}`);
    }
    if (!base.name && song.length === 1 && song[0].title) base = Object.assign({}, base, { name: song[0].title });
    return Object.assign({}, base, { duration: song.reduce((n, s) => n + (s.duration || 0), 0), song });
  }

  // Tracks matching a search (Plex does the matching, across the whole server).
  async searchTracks(query, count = 8) {
    if (!String(query || '').trim()) return [];
    const mc = await this.call('/hubs/search', { query, limit: count, includeCollections: 0 });
    const out = [];
    for (const hub of mc.Hub || []) {
      if (hub.type !== 'track') continue;
      for (const m of hub.Metadata || []) { const s = this.toSong(m, null); if (s) out.push(s); }
    }
    return out.slice(0, count);
  }

  // Every film in every Movies library.
  async allMovies() {
    const mc = await this.call('/library/sections');
    const secs = (mc.Directory || []).filter((d) => d.type === 'movie');
    trace(`movie libraries: ${secs.map((d) => `${d.title} (#${d.key})`).join(', ') || 'none found'}`);
    const out = [];
    for (const sec of secs) {
      for (let off = 0; ; off += 500) {
        const page = (await this.call(`/library/sections/${sec.key}/all`, { type: 1, 'X-Plex-Container-Start': off, 'X-Plex-Container-Size': 500 })).Metadata || [];
        for (const m of page) { const f = toMovie(m); f.libKey = String(sec.key); f.library = sec.title || ''; out.push(f); }
        if (page.length < 500) break;
      }
    }
    out.sort((a, b) => a.title.replace(/^the\s+/i, '').localeCompare(b.title.replace(/^the\s+/i, ''), undefined, { sensitivity: 'base' }));
    return out;
  }

  // The film list from Plex leaves out each file's HDR details. Asking for the same films by ID includes them
  // (one request for up to 60 films), so fill them in the background. `onProgress(done, total)` is called as it goes.
  async enrichMovies(films, onProgress) {
    const byId = new Map(films.map((f) => [f.id, f]));
    const ids = [...byId.keys()];
    const size = 60;
    let done = 0, next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const at = next; next += size;
        const group = ids.slice(at, at + size);
        try {
          const r = await this.call(`/library/metadata/${group.join(',')}`);
          for (const m of (r && r.Metadata) || []) {
            const full = toMovie(m);
            const f = byId.get(full.id);
            if (!f) continue;
            if (full.versions.length) f.versions = full.versions;
            f.resumeAt = full.resumeAt; f.watched = full.watched; if (full.summary) f.summary = full.summary;
          }
        } catch { /* leave these films with the basic details */ }
        for (const id of group) { const f = byId.get(id); if (f) f.detail = true; }
        done += group.length;
        if (onProgress) onProgress(Math.min(done, ids.length), ids.length);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  // One film with every version of it (4K, 1080p…) and the sound tracks in each.
  async movie(id) {
    const mc = await this.call(`/library/metadata/${str(id)}`);
    const m = (mc.Metadata || [])[0];
    return m ? { ...toMovie(m), cast: castOf(m), ...filmExtras(m) } : null;
  }

  // People (actors) whose name matches a search, from Plex's own search: [{ id, name, thumb }]
  async searchPeople(q) {
    const mc = await this.call('/hubs/search', { query: q, limit: 12, includeCollections: 0 });
    const out = [], seen = new Set();
    for (const hub of mc.Hub || []) {
      if (!/actor|cast|people|person/i.test(`${hub.type || ''} ${hub.hubIdentifier || ''}`)) continue;
      for (const d of [...(hub.Directory || []), ...(hub.Metadata || [])]) {
        const name = d.tag || d.title; const id = str(d.id || d.ratingKey || '');
        if (!name || seen.has(name)) continue; seen.add(name);
        out.push({ id, name, thumb: d.thumb || '' });
      }
    }
    return out;
  }
  // Everything on the server with a given actor: films and TV shows from every library.
  async withActor(person) {
    const secs = ((await this.call('/library/sections')).Directory || []).filter((d) => d.type === 'movie' || d.type === 'show');
    const films = [], shows = [], seen = new Set();
    await Promise.all(secs.map(async (d) => {
      const type = d.type === 'movie' ? 1 : 2;
      const q = person.id ? { type, actor: person.id } : { type, 'actor.title': person.name };
      let mc;
      try { mc = await this.call(`/library/sections/${d.key}/all`, q); } catch { return; }
      for (const m of mc.Metadata || []) {
        if (seen.has(m.ratingKey)) continue; seen.add(m.ratingKey);
        const x = { id: str(m.ratingKey), title: m.title || '', year: Number(m.year) || 0, thumb: m.thumb || '', lib: d.title || '' };
        (type === 1 ? films : shows).push(x);
      }
    }));
    const byYear = (a, b) => (b.year - a.year) || a.title.localeCompare(b.title);
    return { films: films.sort(byYear), shows: shows.sort(byYear) };
  }


  /* ---------- Changing a film's details and pictures (the Edit button) ---------- */
  // The posters ('poster') or banners ('art') Plex has to offer for a film, with the chosen one marked.
  async imageChoices(id, kind) {
    const mc = await this.call(`/library/metadata/${str(id)}/${kind}s`);
    return (mc.Metadata || []).map((m) => {
      let key = m.ratingKey || '';
      if (!key && m.key) { try { key = new URL(m.key, 'http://x').searchParams.get('url') || ''; } catch { key = ''; } }
      return { key, thumb: m.thumb || '', selected: !!m.selected };
    }).filter((x) => x.key && x.thumb);
  }
  async change(action, id, params, init = {}) {
    const q = new URLSearchParams({ id: str(id), ...params });
    const res = await fetch(`/plex-edit/${action}?${q}`, { method: 'POST', ...init, headers: { 'X-Player': '1', ...(init.headers || {}) } });
    let body = null;
    try { body = await res.json(); } catch { /* no body */ }
    if (!res.ok || !body || !body.ok) throw new Error((body && body.error) || `Plex did not accept the change (${res.status}).`);
    return body;
  }
  // Plex's own "find the right one" search for a film, show or album, and the two ways of using its answer.
  async matchCandidates(id, { title, year, artist }) {
    const p = { manual: 1, title };
    if (year) p.year = year;
    if (artist) p.parentTitle = artist;
    const mc = await this.call(`/library/metadata/${str(id)}/matches`, p);
    return (mc.SearchResult || []).map((r) => ({ guid: r.guid || '', name: r.name || '', year: r.year || '', score: Number(r.score) || 0, thumb: r.thumb || '', summary: r.summary || '', artist: r.parentTitle || r.artist || '' })).filter((c) => c.guid);
  }
  applyMatch(id, c) { return this.change('match', id, { guid: c.guid, name: c.name, ...(c.year ? { year: c.year } : {}) }, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  // MusicBrainz lookup (done by the helper, which also adds the Wikipedia text when MusicBrainz links one)
  async lookup(path, params) {
    const res = await fetch(`/lookup/${path}?${new URLSearchParams(params)}`, { headers: { 'X-Player': '1' } });
    let body = null;
    try { body = await res.json(); } catch { /* no body */ }
    if (!res.ok || !body || !body.ok) throw new Error((body && body.error) || `The lookup did not work (${res.status}).`);
    return body;
  }
  lookupSearch(title, artist) { return this.lookup('search', { title, artist }).then((b) => ({ list: b.list, note: b.note || '' })); }
  lookupDetail(mbid) { return this.lookup('detail', { mbid }); }
  // Sharper pictures found online (Apple; for albums also the Cover Art Archive): [{ url, thumb, source, label }]
  // Box office, budget and the Australian classification from TMDB (null without a TMDB key)
  filmFacts(plexId, title, year) { return this.lookup('facts', { plex: plexId, title, year: year || '' }).then((b) => b.facts || null); }
  showFacts(plexId, title, year) { return this.lookup('facts', { kind: 'show', plex: plexId, title, year: year || '' }).then((b) => b.facts || null); }
  lookupArt(kind, title, artist, year, pic, plexId) { return this.lookup('art', { kind, title, artist: artist || '', year: year || '', pic: pic || 'poster', plex: plexId || '' }).then((b) => ({ list: b.list || [], notes: b.notes || [] })); }
  // Your TMDB / fanart.tv keys, kept in the helper's settings on this computer. Reading only says whether each is set.
  async artKeys() { const r = await fetch('/local/artkeys', { headers: { 'X-Player': '1' } }); return r.json(); }
  async saveArtKeys(keys) {
    const r = await fetch('/local/artkeys', { method: 'POST', headers: { 'X-Player': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(keys) });
    const b = await r.json().catch(() => null);
    if (!r.ok || !b || !b.ok) throw new Error((b && b.error) || 'Couldn’t save the keys');
    return b;
  }
  splitMovie(id) { return this.change('split', id, {}, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  // Collections in a library, and removing a one-film collection
  async collections(libKey) {
    const mc = await this.call(`/library/sections/${str(libKey)}/collections`);
    return (mc.Metadata || []).map((m) => ({ id: str(m.ratingKey), title: m.title || '', count: Number(m.childCount) || 0, thumb: m.thumb || '' }));
  }
  async collectionItems(id) {
    const mc = await this.call(`/library/collections/${str(id)}/children`);
    return (mc.Metadata || []).map((m) => str(m.ratingKey));
  }
  colSend(action, id, params, ids) { return this.change(action, id, params, { body: JSON.stringify({ ids }), headers: { 'Content-Type': 'application/json' } }); }
  colCreate(libKey, title, ids) { return this.colSend('colcreate', 0, { section: libKey, title }, ids); }
  colAdd(id, libKey, ids) { return this.colSend('coladd', id, { section: libKey }, ids); }
  colRemove(id, libKey, ids) { return this.colSend('colremove', id, { section: libKey }, ids); }
  colRename(id, libKey, title) { return this.colSend('colrename', id, { section: libKey, title }, []); }
  tidyCollection(id, libKey) { return this.change('tidycoll', id, { section: libKey, all: 1 }, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  // TinyMediaManager: read the .nfo beside the film, apply it, and optionally send its poster / fanart
  tmmRead(id, type = 1) { return this.change('tmmread', id, { type }, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  tmmArt(id, kind, type = 1) { return this.change('tmmart', id, { kind, type }, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  unmatch(id) { return this.change('unmatch', id, {}, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  markWatched(id) { return this.change('watched', id, {}, { body: '{}', headers: { 'Content-Type': 'application/json' } }); }
  saveDetails(id, section, fields, type = 1) { return this.change('details', id, { section, type }, { body: JSON.stringify(fields), headers: { 'Content-Type': 'application/json' } }); }
  imageFromUrl(id, kind, url) { return this.change('fromurl', id, { kind }, { body: JSON.stringify({ url }), headers: { 'Content-Type': 'application/json' } }); }
  chooseImage(id, kind, key) { return this.change('choose', id, { kind }, { body: JSON.stringify({ url: key }), headers: { 'Content-Type': 'application/json' } }); }
  uploadImage(id, kind, file) { return this.change('upload', id, { kind }, { body: file, headers: { 'Content-Type': file.type || 'image/jpeg' } }); }


  /* ---------- TV shows ---------- */
  async showSections() {
    return ((await this.call('/library/sections')).Directory || []).filter((d) => d.type === 'show').map((d) => ({ key: String(d.key), title: d.title || 'TV Shows' }));
  }
  async allShows(sec) {
    const out = [];
    for (let start = 0; ; start += 200) {
      const mc = await this.call(`/library/sections/${sec.key}/all`, { type: 2, 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': 200 });
      const page = mc.Metadata || [];
      for (const m of page) { const s = toShow(m); s.libKey = String(sec.key); s.library = sec.title; out.push(s); }
      if (page.length < 200 || out.length >= (mc.totalSize || 0)) break;
    }
    return out;
  }
  async show(id) {
    const m = ((await this.call(`/library/metadata/${str(id)}`)).Metadata || [])[0];
    return m ? { ...toShow(m), cast: castOf(m), scores: scoresOf(m) } : null;
  }
  // Seasons (Specials is season 0) and every episode, in order.
  async showSeasons(id) {
    return ((await this.call(`/library/metadata/${str(id)}/children`)).Metadata || []).map((s) => ({
      id: str(s.ratingKey), index: Number(s.index) || 0, title: s.title || `Season ${s.index}`,
      count: Number(s.leafCount) || 0, watched: Number(s.viewedLeafCount) || 0,
    }));
  }
  async showEpisodes(id) {
    const list = ((await this.call(`/library/metadata/${str(id)}/allLeaves`)).Metadata || []).map(toEpisode);
    return list.sort((a, b) => (a.season - b.season) || (a.number - b.number));
  }
  async episode(id) {
    const m = ((await this.call(`/library/metadata/${str(id)}`)).Metadata || [])[0];
    return m ? toEpisode(m) : null;
  }

  /* ---------- Home page ---------- */
  async videoSections() {
    if (!this.videoSecs) this.videoSecs = (await this.call('/library/sections')).Directory || [];
    return this.videoSecs;
  }
  async homeSections() {
    const all = await this.videoSections();
    const movies = all.filter((d) => d.type === 'movie');
    const shows = all.filter((d) => d.type === 'show');
    return {
      movies,
      mainMovies: movies.find((d) => /^movies?$/i.test(d.title)) || movies[0] || null,
      tv: shows.find((d) => /^tv/i.test(d.title)) || shows[0] || null,
    };
  }
  async listSection(sec, params) {
    return ((await this.call(`/library/sections/${sec.key}/all`, params)).Metadata || []);
  }
  // What to carry on with: anything part-way through (newest first), then the next episode of each show you're
  // working through, in the order Plex keeps them ("On Deck"). Finished films and episodes don't appear.
  async homeContinue() {
    // Which libraries count: chosen in Settings, otherwise the main Movies and TV Shows libraries only
    const { mainMovies, tv } = await this.homeSections();
    const chosen = continueLibs();
    let secs = [mainMovies, tv].filter(Boolean);
    if (chosen.length) { const all = await this.videoSections(); const pick = all.filter((d) => chosen.includes(String(d.key)) && (d.type === 'movie' || d.type === 'show')); if (pick.length) secs = pick; }
    const jobs = secs.map(async (s) => {
      const recent = (await this.listSection(s, { type: s.type === 'show' ? 4 : 1, sort: 'lastViewedAt:desc', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 40 })).map(toHome);
      let deck = [];
      if (s.type === 'show') { try { deck = ((await this.call(`/library/sections/${s.key}/onDeck`, { 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 30 })).Metadata || []).map(toHome); } catch { /* older servers: part-way episodes only */ } }
      return { recent, deck };
    });
    const got = (await Promise.allSettled(jobs)).filter((g) => g.status === 'fulfilled').map((g) => g.value);
    const partial = got.flatMap((g) => [...g.recent, ...g.deck]).filter((x) => x.partial && x.lastViewed);
    const seen = new Set(partial.map((x) => x.id));
    const nextUp = got.flatMap((g) => g.deck).filter((x) => !x.partial && !seen.has(x.id));
    // one entry per show: the episode you're part-way through wins over its "next" episode
    const shows = new Set();
    const out = [];
    for (const x of [...partial.sort((a, b) => b.lastViewed - a.lastViewed), ...nextUp]) {
      if (seen.has(x.id) && out.some((y) => y.id === x.id)) continue;
      const show = x.kind === 'episode' ? (x.showId || x.show || '') : '';
      if (show) { if (shows.has(show)) continue; shows.add(show); }
      out.push(x);
    }
    return out.slice(0, 18);
  }
  // The newest films in the main Movies library, by the date they were added.
  async homeNewMovies() {
    const { mainMovies } = await this.homeSections();
    if (!mainMovies) return [];
    return (await this.listSection(mainMovies, { type: 1, sort: 'addedAt:desc', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 30 })).map(toHome);
  }
  // TV shows that have something new (a new episode or season), newest first.
  async homeTv() {
    const { tv } = await this.homeSections();
    if (!tv) return null; // no TV library on this server
    let list;
    try { list = await this.listSection(tv, { type: 2, sort: 'episode.addedAt:desc', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 30 }); }
    catch { list = await this.listSection(tv, { type: 2, sort: 'addedAt:desc', 'X-Plex-Container-Start': 0, 'X-Plex-Container-Size': 30 }); }
    return list.map(toHome);
  }
  // The web address of a film's trailer (Plex's own online trailer or a file you added), or '' if there is none.
  async trailerUrl(extraKey) {
    if (!extraKey || !String(extraKey).startsWith('/')) return '';   // ('local' means: only look for a trailer file)
    this.trailers = this.trailers || new Map();
    if (this.trailers.has(extraKey)) return this.trailers.get(extraKey);
    let url = '';
    try { const r = await this.call(extraKey); const p = (((r.Metadata || [])[0] || {}).Media || [])[0]; const part = p && (p.Part || [])[0]; if (part && part.key) url = '/plex' + part.key; } catch { /* no trailer */ }
    this.trailers.set(extraKey, url);
    return url;
  }
  // Every trailer worth trying for a film, best first: a file in the film's own folder, then Plex's online trailer.
  async trailerUrls(filmId, primaryKey) {
    this.trailerLists = this.trailerLists || new Map();
    const ck = filmId + '|' + primaryKey;
    if (this.trailerLists.has(ck)) return this.trailerLists.get(ck);
    const local = [], online = [];
    try {
      const r = await this.call(`/library/metadata/${filmId}/extras`);
      for (const e of (r.Metadata || [])) {
        if (Number(e.extraType) !== 1 && !/trailer/i.test(e.subtype || '')) continue;
        const part = (((e.Media || [])[0] || {}).Part || [])[0];
        if (part && part.key) (part.file ? local : online).push('/plex' + part.key);
      }
    } catch { /* fall back below */ }
    const urls = [...local, ...online.slice(0, 1)];
    if (!urls.length) { const u = await this.trailerUrl(primaryKey); if (u) urls.push(u); }
    this.trailerLists.set(ck, urls);
    return urls;
  }
  // A wide picture (fan art, or an episode still), resized by Plex.
  artUrl(img, width = 1280) {
    const w = Math.max(160, Math.round(width));
    // Big banners: take the picture exactly as stored, not Plex's shrunken, re-compressed copy (that is what looked grainy).
    if (w >= 1600 && String(img).startsWith('/')) return `/plex${img}`;
    return `/plex/photo/:/transcode?width=${w}&height=${Math.round(w * 9 / 16)}&minSize=1&url=${encodeURIComponent(img)}`;
  }

  // A poster, resized by Plex.
  posterUrl(thumb, width = 300) {
    const w = Math.max(64, Math.round(width));
    return `/plex/photo/:/transcode?width=${w}&height=${Math.round(w * 1.5)}&minSize=1&url=${encodeURIComponent(thumb)}`;
  }

  // Artist biography text. Empty string when there isn't one.
  async artistBio(artistId) {
    if (!artistId) return '';
    try {
      const mc = await this.call(`/library/metadata/${artistId}`);
      return ((mc.Metadata && mc.Metadata[0] && mc.Metadata[0].summary) || '').trim();
    } catch { return ''; }
  }

  // Plex resizes pictures itself ("photo transcoder"), so the app can ask for just the size it needs.
  coverUrl(coverArt, size) {
    const s = Math.max(32, Math.round(size || 400));
    return `/plex/photo/:/transcode?width=${s}&height=${s}&minSize=1&url=${encodeURIComponent(coverArt)}`;
  }

  // The original file, untouched. If a browser can't play it, `converted` asks Plex for a 320 kbps MP3 instead.
  streamUrl(songId, converted = false) {
    const id = str(songId);
    if (converted) {
      const p = new URLSearchParams({ path: `/library/metadata/${id}`, mediaIndex: 0, partIndex: 0, protocol: 'http', offset: 0, directPlay: 0, directStream: 0, maxAudioBitrate: 320, hasMDE: 1 });
      return `/plex/music/:/transcode/universal/start.mp3?${p}`;
    }
    const part = this.parts.get(id);
    if (!part) { trace(`no file known for track ${id}`); return ''; }
    return '/plex' + part.key;
  }
}
