// Talks to Navidrome using the Subsonic API (the "language" Navidrome speaks to music players).
//
// Your password is never stored. When you sign in, it is scrambled together with a random
// "salt" into a token (that is how the Subsonic API works), and only the username, salt and
// token are kept in this browser.

export class AuthError extends Error {}
export class NetworkError extends Error {}

const SESSION_KEY = 'player.session';
const API_VERSION = '1.16.1';
const CLIENT_NAME = 'Player';

export function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY));
    return s && s.user && s.salt && s.token ? s : null;
  } catch {
    return null;
  }
}
export function saveSession(session) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* private window: sign in again next time */ }
}
export function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing to clear */ }
}

function randomSalt() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class Api {
  constructor({ user, salt, token }) {
    this.user = user;
    this.salt = salt;
    this.token = token;
  }

  // Signs in, and returns what is safe to keep (never the password).
  static async signIn(user, password) {
    const salt = randomSalt();
    const session = { user, salt, token: md5(password + salt) };
    await new Api(session).ping();
    return session;
  }

  url(endpoint, extra = {}) {
    const p = new URLSearchParams({ u: this.user, t: this.token, s: this.salt, v: API_VERSION, c: CLIENT_NAME, ...extra });
    return `/rest/${endpoint}?${p}`;
  }

  async call(endpoint, extra = {}) {
    let res;
    try {
      res = await fetch(this.url(endpoint, { f: 'json', ...extra }));
    } catch (err) {
      throw new NetworkError(err.message);
    }
    if (!res.ok) throw new NetworkError(`The server answered with an error (${res.status}).`);

    let body;
    try {
      body = (await res.json())['subsonic-response'];
    } catch {
      throw new NetworkError('The server sent a reply Player could not read.');
    }
    if (!body) throw new NetworkError('The server sent a reply Player could not read.');
    if (body.status !== 'ok') {
      const code = body.error && body.error.code;
      const message = (body.error && body.error.message) || 'The server reported an error.';
      if (code === 40 || code === 41 || code === 44) throw new AuthError(message);
      throw new Error(message);
    }
    return body;
  }

  ping() { return this.call('ping'); }

  // Every album, in pages of 500, ordered by artist.
  async allAlbums(onProgress) {
    const size = 500;
    const out = [];
    for (let offset = 0; ; offset += size) {
      const body = await this.call('getAlbumList2', { type: 'alphabeticalByArtist', size, offset });
      const page = (body.albumList2 && body.albumList2.album) || [];
      out.push(...page);
      if (onProgress) onProgress(out.length);
      if (page.length < size) break;
    }
    return out;
  }

  // Every track in the library. Navidrome returns them all for an empty search, in pages of 500; because the album list
  // already says how many tracks there are, several pages are fetched at once. If the server won't answer an empty
  // search, fall back to asking for each album's tracks.
  async allTracks(total, albumIds, onProgress) {
    const size = 500;
    let done = 0;
    const page = async (offset) => {
      const body = await this.call('search3', { query: '', songCount: size, songOffset: offset, artistCount: 0, albumCount: 0 });
      const songs = (body.searchResult3 && body.searchResult3.song) || [];
      done += songs.length;
      if (onProgress) onProgress(done);
      return songs;
    };
    const first = await page(0);
    if (!first.length && total > 0) return this.tracksByAlbum(albumIds, onProgress);
    const planned = Math.max(0, Math.ceil(total / size) - 1);
    const chunks = [first];
    let next = 1;
    const worker = async () => {
      while (next <= planned) { const n = next++; chunks[n] = await page(n * size); }
    };
    await Promise.all(Array.from({ length: Math.min(4, planned) }, worker));
    // anything added since the album list was read
    let last = planned ? chunks[planned] : first;
    for (let n = planned + 1; last && last.length === size; n++) { last = await page(n * size); chunks[n] = last; }
    const seen = new Set(), out = [];
    for (const c of chunks) for (const s of c || []) if (!seen.has(s.id)) { seen.add(s.id); out.push(s); }
    return out;
  }

  async tracksByAlbum(ids, onProgress) {
    const out = [];
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        try { const a = await this.album(id); for (const s of (a && a.song) || []) out.push(s); } catch { /* skip an album that fails */ }
        if (onProgress) onProgress(out.length);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return out;
  }

  async album(id) {
    const body = await this.call('getAlbum', { id });
    return body.album;
  }

  // Tracks matching a search (Navidrome does the matching, so it covers the whole library).
  async searchTracks(query, count = 8) {
    const body = await this.call('search3', { query, songCount: count, artistCount: 0, albumCount: 0 });
    return (body.searchResult3 && body.searchResult3.song) || [];
  }

  // Artist biography text (Navidrome gets it from its own sources, e.g. Last.fm). Empty string when there isn't one.
  async artistBio(artistId) {
    try {
      const body = await this.call('getArtistInfo2', { id: artistId, count: 0 });
      const raw = (body.artistInfo2 && body.artistInfo2.biography) || '';
      const d = document.createElement('div'); d.innerHTML = raw;
      return (d.textContent || '').replace(/\s*Read more on Last\.fm\.?\s*$/i, '').replace(/\s+\n/g, '\n').trim();
    } catch { return ''; }
  }

  coverUrl(coverArtId, size) { return this.url('getCoverArt', { id: coverArtId, size }); }
  // The original file, untouched. If a browser can't play it, `converted` asks Navidrome for a 320 kbps MP3 instead.
  streamUrl(songId, converted = false) {
    return this.url('stream', converted ? { id: songId, format: 'mp3', maxBitRate: 320 } : { id: songId, format: 'raw' });
  }
}

// MD5, needed because the Subsonic API asks for md5(password + salt).
export function md5(text) {
  const bytes = new TextEncoder().encode(text);
  const len = bytes.length;
  const nWords = (((len + 8) >>> 6) + 1) * 16;
  const w = new Int32Array(nWords);
  for (let i = 0; i < len; i++) w[i >> 2] |= bytes[i] << ((i % 4) * 8);
  w[len >> 2] |= 0x80 << ((len % 4) * 8);
  w[nWords - 2] = len * 8;

  const K = new Int32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const rotl = (x, c) => (x << c) | (x >>> (32 - c));

  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
  for (let off = 0; off < nWords; off += 16) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + w[off + g]) | 0;
      A = D; D = C; C = B;
      B = (B + rotl(F, S[(i >> 4) * 4 + (i % 4)])) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }

  let hex = '';
  for (const v of [a0, b0, c0, d0]) {
    for (let j = 0; j < 4; j++) hex += ((v >>> (j * 8)) & 255).toString(16).padStart(2, '0');
  }
  return hex;
}
