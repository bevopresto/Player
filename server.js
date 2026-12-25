// Plex Client: a tiny local helper with no dependencies (Node.js only).
//
// It does three jobs:
//   1. Serves the app (everything in the "public" folder) at http://localhost:5173
//   2. Passes the app's Plex requests (/plex/...) on to your Plex server, adding your Plex sign-in token on the way,
//      so the browser never sees the token and never has to talk to Plex directly.
//   3. Handles the Plex "link code" sign-in (/plex-auth/...) and remembers the result (kept outside this folder, see AUTH_DIR below).
//
// (The old Navidrome route, /rest/..., is still here and still works.)
// Settings live in config.json next to this file. The Plex sign-in token lives in %LOCALAPPDATA%\PlexPlayer\plex-auth.json.

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec, spawn } = require('child_process');
const { Engine } = require('./engine');
const { Cast } = require('./cast');
const { VideoPlayer } = require('./video');
const lookup = require('./lookup');

const ROOT = __dirname;
// Where Player writes things (settings, logs). The installed app keeps these in %LOCALAPPDATA%\PlexPlayer, so updates
// never wipe them; run from a folder (start.bat), they stay next to the files as before.
const DATA = process.env.PLAYER_DATA_DIR || ROOT;
const IN_APP = process.env.PLAYER_APP === '1';   // running inside the installed Player app (desktop/main.js), not start.bat
try { fs.mkdirSync(DATA, { recursive: true }); } catch { /* exists */ }
const PUBLIC = path.join(ROOT, 'public');

function loadConfig() {
  const defaults = { navidromeUrl: 'http://192.168.1.220:4533', port: 5173, mpvPath: '' };
  try {
    const raw = fs.readFileSync(path.join(DATA, 'config.json'), 'utf8');
    return Object.assign(defaults, JSON.parse(raw));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('Could not read config.json, using defaults:', err.message);
    return defaults;
  }
}

const config = loadConfig();
const port = Number(process.env.PORT || config.port);
const navidrome = new URL(process.env.NAVIDROME_URL || config.navidromeUrl);
const engine = new Engine({ root: ROOT, data: DATA, port, mpvPath: process.env.MPV_PATH || config.mpvPath });
process.on('exit', () => engine.shutdown());
/* ----- Plex: where it is, and who we are signed in as ----- */
const plexUrl = new URL(process.env.PLEX_URL || config.plexUrl || 'http://192.168.1.220:32400');
const plexUpstream = plexUrl.protocol === 'https:' ? https : http;
// The sign-in token is kept OUTSIDE this folder (this folder lives in OneDrive, which would copy the token to the cloud).
const AUTH_DIR = process.env.PLEX_PLAYER_DATA || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'PlexPlayer') : path.join(os.homedir(), '.plex-player'));
const AUTH_FILE = path.join(AUTH_DIR, 'plex-auth.json');
let plexAuth = {};
try { plexAuth = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) || {}; } catch { plexAuth = {}; }
function savePlexAuth() {
  try { fs.mkdirSync(AUTH_DIR, { recursive: true }); fs.writeFileSync(AUTH_FILE, JSON.stringify(plexAuth, null, 2) + '\n'); } catch (err) { console.warn('Could not save plex-auth.json:', err.message); }
}
if (!plexAuth.clientId) { plexAuth.clientId = crypto.randomUUID(); savePlexAuth(); }
// Plex wants every app to introduce itself like this.
const plexHeaders = () => ({
  'X-Plex-Client-Identifier': plexAuth.clientId,
  'X-Plex-Product': 'Player',
  'X-Plex-Version': '0.2.0',
  'X-Plex-Platform': 'Chrome',
  'X-Plex-Platform-Version': '1',
  'X-Plex-Device': 'Windows',
  'X-Plex-Device-Name': 'Player',
  'X-Plex-Session-Identifier': plexAuth.clientId,
});

// A plain-text diary of what went wrong with Plex, so it can be read afterwards (plex-trace.txt, next to this file).
function plexTrace(message) {
  const line = `${new Date().toISOString()}  ${String(message).replace(/X-Plex-Token=[^&\s]*/g, 'X-Plex-Token=…')}\n`;
  try {
    const file = path.join(DATA, 'plex-trace.txt');
    try { if (fs.statSync(file).size > 400000) fs.writeFileSync(file, ''); } catch { /* no file yet */ }
    fs.appendFileSync(file, line);
  } catch { /* the diary is a nicety, never a problem */ }
}

const video = new VideoPlayer({ root: ROOT, data: DATA, engine, plexOrigin: plexUrl.origin, token: () => plexAuth.token || '', config, clientId: plexAuth.clientId, getCast: () => cast });
process.on('exit', () => video.shutdown());

const cast = new Cast({
  root: ROOT,
  data: DATA,
  origin: navidrome.origin + navidrome.pathname.replace(/\/$/, ''),
  plex: { origin: plexUrl.origin, token: () => plexAuth.token || '', params: () => ({ 'X-Plex-Client-Identifier': plexAuth.clientId, 'X-Plex-Product': 'Player', 'X-Plex-Platform': process.platform === 'darwin' ? 'macOS' : 'Windows' }) },
  config,
  saveConfig() {
    // only the casting list is changed; everything else in config.json stays exactly as it was written
    const file = path.join(DATA, 'config.json');
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = {}; }
    raw.bluos = config.bluos;
    fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
  },
});
process.on('exit', () => cast.shutdown());
cast.tidyLeftover();
// Closing the helper (the window's X, Ctrl+C, shutting down): first let go of any speaker it is playing to, so Roon and
// Spotify can use it straight away, then stop everything else.
let closing = false;
async function closeDown() {
  if (closing) return;
  closing = true;
  try { await cast.letGo(); } catch { /* best effort */ }
  try { engine.shutdown(); } catch { /* gone */ }
  try { video.shutdown(); } catch { /* gone */ }
  if (!IN_APP) process.exit(0);
}
if (!IN_APP) for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) { try { process.on(sig, closeDown); } catch { /* not on this system */ } }
const upstream = navidrome.protocol === 'https:' ? https : http;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// Headers worth passing from the app to Navidrome (Range is what lets you seek inside a track).
const FORWARD_REQUEST = ['range', 'accept', 'if-none-match', 'if-modified-since'];

function proxy(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Method not allowed');
  }

  const basePath = navidrome.pathname.replace(/\/$/, '');
  const target = new URL(basePath + req.url, navidrome.origin);

  const headers = {};
  for (const name of FORWARD_REQUEST) if (req.headers[name]) headers[name] = req.headers[name];

  const upReq = upstream.request(target, { method: req.method, headers }, (upRes) => {
    const out = Object.assign({}, upRes.headers);
    delete out['set-cookie'];
    res.writeHead(upRes.statusCode || 502, out);
    upRes.pipe(res);
  });

  upReq.setTimeout(20000, () => upReq.destroy(new Error('Navidrome did not answer in time')));
  upReq.on('error', (err) => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Could not reach Navidrome: ' + err.message);
  });
  // If the browser gives up (for example when you skip a track), stop fetching too.
  res.on('close', () => upReq.destroy());
  upReq.end();
}

// Fetches a video from wherever Plex pointed to (following up to four more redirects) and passes it on, byte ranges included.
function streamFrom(url, req, res, hops) {
  const lib = url.protocol === 'https:' ? https : http;
  const headers = {};
  for (const n of ['range', 'accept', 'user-agent']) if (req.headers[n]) headers[n] = req.headers[n];
  const r = lib.request(url, { method: req.method, headers }, (up) => {
    const code = up.statusCode || 502;
    if ([301, 302, 303, 307, 308].includes(code) && up.headers.location && hops < 4) {
      up.resume();
      let next = null;
      try { next = new URL(up.headers.location, url); } catch { next = null; }
      if (next && /^https?:$/.test(next.protocol)) return streamFrom(next, req, res, hops + 1);
    }
    const out = Object.assign({}, up.headers);
    delete out['set-cookie'];
    res.writeHead(code, out);
    up.pipe(res);
  });
  r.setTimeout(60000, () => r.destroy(new Error('The video did not answer in time')));
  r.on('error', (err) => {
    plexTrace(`Could not fetch a trailer: ${err.message}`);
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Could not fetch the video');
  });
  req.on('close', () => r.destroy());
  r.end();
}

// Passes /plex/... on to the Plex server. The sign-in token is added here and never sent to the browser.
function plexProxy(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Method not allowed');
  }
  if (!plexAuth.token) {
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not signed in to Plex');
  }

  const rel = req.url.slice('/plex'.length);
  let target;
  try { target = new URL(rel, plexUrl.origin); } catch { target = null; }
  // Only ever talk to the Plex server itself (a "//host/..." address would point somewhere else).
  if (!rel.startsWith('/') || rel.startsWith('//') || !target || target.origin !== plexUrl.origin) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad address');
  }
  target.searchParams.set('X-Plex-Token', plexAuth.token);

  const headers = Object.assign({}, plexHeaders());
  for (const name of FORWARD_REQUEST) if (req.headers[name]) headers[name] = req.headers[name];

  const upReq = plexUpstream.request(target, { method: req.method, headers }, (upRes) => {
    // Online trailers: Plex sends the browser on to another website for the video. Following that here keeps the video on this
    // address, which is what lets the page look at the picture (to trim black bars baked into a trailer).
    const redirected = [301, 302, 303, 307, 308].includes(upRes.statusCode || 0) && upRes.headers.location && rel.startsWith('/services/iva/');
    if (redirected) {
      upRes.resume();
      let next = null;
      try { next = new URL(upRes.headers.location, target); } catch { next = null; }
      if (next && /^https?:$/.test(next.protocol)) return streamFrom(next, req, res, 0);
    }
    const out = Object.assign({}, upRes.headers);
    delete out['set-cookie'];
    if ((upRes.statusCode || 502) >= 400) plexTrace(`Plex answered ${upRes.statusCode} for ${req.method} ${rel.split('?')[0]}`);
    res.writeHead(upRes.statusCode || 502, out);
    upRes.pipe(res);
  });

  upReq.setTimeout(60000, () => upReq.destroy(new Error('Plex did not answer in time')));
  upReq.on('error', (err) => {
    plexTrace(`Could not reach Plex for ${rel.split('?')[0]}: ${err.message}`);
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Could not reach Plex: ' + err.message);
  });
  res.on('close', () => upReq.destroy());
  upReq.end();
}

/* ----- Changing a film's details and pictures in Plex (the Edit button on a film's page) ----- */
// Sends one change to Plex. Resolves with Plex's status code.
function plexChange(method, rel, params, body, type) {
  return new Promise((resolve, reject) => {
    const target = new URL(rel, plexUrl.origin);
    for (const [k, v] of Object.entries(params || {})) target.searchParams.set(k, v);
    target.searchParams.set('X-Plex-Token', plexAuth.token);
    const headers = Object.assign({}, plexHeaders());
    if (body) { headers['Content-Type'] = type || 'application/octet-stream'; headers['Content-Length'] = body.length; }
    const up = plexUpstream.request(target, { method, headers }, (r) => {
      let text = '';
      r.setEncoding('utf8');
      r.on('data', (d) => { if (text.length < 600) text += d; });
      r.on('end', () => {
        const code = r.statusCode || 502;
        if (code < 200 || code >= 300) plexTrace(`Plex refused ${method} ${target.pathname} (${[...target.searchParams.keys()].filter((k) => k !== 'X-Plex-Token').join(',')}; web address ${target.href.length} long): ${code} ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
        resolve(code);
      });
    });
    up.setTimeout(60000, () => up.destroy(new Error('Plex did not answer in time')));
    up.on('error', reject);
    up.end(body || undefined);
  });
}

/* ---------- TinyMediaManager files: read the details file (.nfo) and pictures that sit next to a film ---------- */
function plexGetJson(rel) {
  return new Promise((resolve, reject) => {
    const t = new URL(rel, plexUrl.origin);
    t.searchParams.set('X-Plex-Token', plexAuth.token);
    const up = plexUpstream.request(t, { method: 'GET', headers: Object.assign({ Accept: 'application/json' }, plexHeaders()) }, (r) => {
      let txt = ''; r.setEncoding('utf8');
      r.on('data', (d) => { txt += d; });
      r.on('end', () => { try { resolve(JSON.parse(txt)); } catch { reject(new Error('Plex gave an answer that could not be read')); } });
    });
    up.setTimeout(20000, () => up.destroy(new Error('Plex did not answer in time')));
    up.on('error', reject);
    up.end();
  });
}
const xmlText = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').trim();
const nfoOne = (x, tag) => { const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(x); return m ? xmlText(m[1]) : ''; };
const nfoAll = (x, tag) => [...x.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => xmlText(m[1])).filter(Boolean);
// where the film's file is, and which TinyMediaManager files sit beside it (found through Plex, never from the page)
async function tmmFiles(id, show) {
  const first = (list) => { for (const f of list) { try { if (fs.statSync(f).isFile()) return f; } catch { /* next */ } } return null; };
  const exts = ['.jpg', '.jpeg', '.png'];
  if (show) {
    // a show: its folder holds tvshow.nfo, poster.jpg and fanart.jpg. Plex gives us the folder through the first episode.
    const mc = (await plexGetJson(`/library/metadata/${id}/allLeaves?X-Plex-Container-Start=0&X-Plex-Container-Size=1`)).MediaContainer || {};
    const m = (mc.Metadata || [])[0];
    const file = m && m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0] && m.Media[0].Part[0].file;
    if (!file) throw new Error('Plex does not say where this show’s files are');
    let dir = path.dirname(file);
    if (/^(season|series|specials?)\b/i.test(path.basename(dir))) dir = path.dirname(dir);
    const im = (names) => first([].concat(...names.map((n) => exts.map((e) => path.join(dir, n + e)))));
    return { nfo: first([path.join(dir, 'tvshow.nfo')]), poster: im(['poster', 'folder']), art: im(['fanart', 'backdrop']) };
  }
  const mc = (await plexGetJson(`/library/metadata/${id}`)).MediaContainer || {};
  const m = (mc.Metadata || [])[0];
  const file = m && m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0] && m.Media[0].Part[0].file;
  if (!file) throw new Error('Plex does not say where this film’s file is');
  const dir = path.dirname(file), base = path.join(dir, path.basename(file, path.extname(file)));
  const img = (stem, dirStem) => first(exts.map((e) => stem + e).concat(exts.map((e) => path.join(dir, dirStem + e))));
  return {
    nfo: first([base + '.nfo', path.join(dir, 'movie.nfo')]),
    poster: img(base + '-poster', 'poster'),
    art: img(base + '-fanart', 'fanart'),
  };
}
function tmmFields(x) {
  const f = {};
  const one = (k, v) => { if (v) f[k] = v; };
  one('title', nfoOne(x, 'title'));
  let year = nfoOne(x, 'year'); if (!/^\d{4}$/.test(year)) year = (nfoOne(x, 'premiered') || '').slice(0, 4); if (/^\d{4}$/.test(year)) f.year = year;
  one('summary', nfoOne(x, 'plot') || nfoOne(x, 'outline'));
  one('tagline', nfoOne(x, 'tagline'));
  one('titleSort', nfoOne(x, 'sorttitle'));
  const prem = nfoOne(x, 'premiered'); if (/^\d{4}-\d{2}-\d{2}$/.test(prem)) f.originallyAvailableAt = prem;
  const mp = (nfoOne(x, 'mpaa') || nfoOne(x, 'certification')).split(' / ')[0].replace(/^[A-Za-z]{2}:\s*/, '').replace(/^Rated\s+/i, '').trim();
  one('contentRating', mp);
  one('studio', nfoAll(x, 'studio')[0]);
  const g = nfoAll(x, 'genre'); if (g.length) f.genre = g.slice(0, 20);
  const d = nfoAll(x, 'director'); if (d.length) f.director = [...new Set(d)].slice(0, 10);
  const setBlock = /<set>([\s\S]*?)<\/set>/.exec(x); const setName = setBlock ? nfoOne(setBlock[1], 'name') : '';
  if (setName) f.collection = [setName];
  return f;
}
/* ---------- "Find better art": your art-site keys, and the search itself ---------- */
// The keys live in config.json on this computer only (never in the app's code), as artKeys: { tmdb, fanart }.
function artKeys() { const k = config.artKeys || {}; return { tmdb: String(k.tmdb || '').trim(), fanart: String(k.fanart || '').trim() }; }
function artKeysRoute(req, res) {
  if (req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  const have = () => { const k = artKeys(); return { ok: true, tmdb: !!k.tmdb, fanart: !!k.fanart }; };
  if (req.method === 'GET') return json(res, 200, have());
  if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' });
  return readJson(req, res, (b) => {
    const k = { ...(config.artKeys || {}) };
    for (const name of ['tmdb', 'fanart']) {
      if (typeof b[name] !== 'string') continue;
      const v = b[name].trim();
      if (v && !/^[A-Za-z0-9._-]{8,400}$/.test(v)) return json(res, 400, { ok: false, error: `That ${name === 'tmdb' ? 'TMDB' : 'fanart.tv'} key doesn’t look right` });
      if (v) k[name] = v; else delete k[name];
    }
    config.artKeys = k;
    const file = path.join(DATA, 'config.json');
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = {}; }
    raw.artKeys = k;
    try { fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n'); } catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    json(res, 200, have());
  });
}
async function artRoute(req, res) {
  if (req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  const u = new URL(req.url, 'http://localhost'), p = (n) => u.searchParams.get(n) || '';
  const ids = {};
  // the film's or show's own ids from Plex (tmdb://…, imdb://…, tvdb://…), so the right one is found without guessing
  if (/^\d+$/.test(p('plex')) && plexAuth.token) {
    try {
      const m = (((await plexGetJson(`/library/metadata/${p('plex')}?includeGuids=1`)).MediaContainer || {}).Metadata || [])[0] || {};
      for (const g of m.Guid || []) { const mm = /^(tmdb|imdb|tvdb):\/\/(.+)$/.exec(String(g.id || '')); if (mm) ids[mm[1]] = mm[2]; }
    } catch { /* search by title instead */ }
  }
  try {
    const r = await lookup.findArt(p('kind'), p('title'), p('artist'), p('year'), { pic: p('pic'), ids, keys: artKeys() });
    json(res, 200, { ok: true, list: r.list, notes: r.notes });
  } catch (e) { json(res, 400, { ok: false, error: e.message }); }
}

// Film facts from TMDB (box office, budget, Australian classification), kept for two weeks in film-facts.json.
let factsCache = null;
const FACTS_FILE = () => path.join(DATA, 'film-facts.json');
async function factsRoute(req, res) {
  if (req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  const u = new URL(req.url, 'http://localhost'), p = (n) => u.searchParams.get(n) || '';
  const key = artKeys().tmdb, pid = p('plex'), show = p('kind') === 'show', ck = (show ? 's' : '') + pid;
  if (!key) return json(res, 200, { ok: true, facts: null, needKey: true });
  if (!factsCache) { try { factsCache = JSON.parse(fs.readFileSync(FACTS_FILE(), 'utf8')) || {}; } catch { factsCache = {}; } }
  const hit = /^\d+$/.test(pid) && factsCache[ck];
  if (hit && Date.now() - hit.at < (hit.facts ? 14 : 3) * 86400000) return json(res, 200, { ok: true, facts: hit.facts });
  const ids = {};
  if (/^\d+$/.test(pid) && plexAuth.token) {
    try {
      const m = (((await plexGetJson(`/library/metadata/${pid}?includeGuids=1`)).MediaContainer || {}).Metadata || [])[0] || {};
      for (const g of m.Guid || []) { const mm = /^(tmdb|imdb|tvdb):\/\/(.+)$/.exec(String(g.id || '')); if (mm) ids[mm[1]] = mm[2]; }
    } catch { /* search by title instead */ }
  }
  try {
    const facts = await (show ? lookup.showFacts : lookup.filmFacts)(p('title'), p('year'), ids, key);
    if (/^\d+$/.test(pid)) {
      factsCache[ck] = { at: Date.now(), facts };
      try { fs.writeFileSync(FACTS_FILE(), JSON.stringify(factsCache)); } catch { /* fine: asks again next time */ }
    }
    json(res, 200, { ok: true, facts });
  } catch (e) { json(res, 200, { ok: false, error: e.message }); }
}

let plexMachine = '';
function plexEditRoute(req, res) {
  if (req.method !== 'POST' || req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  if (!plexAuth.token) return json(res, 401, { ok: false, error: 'Not signed in to Plex' });
  const url = new URL(req.url, 'http://localhost');
  const action = url.pathname.slice('/plex-edit/'.length);
  const id = url.searchParams.get('id') || '', section = url.searchParams.get('section') || '', kind = url.searchParams.get('kind') || '';
  if (!/^\d+$/.test(id)) return json(res, 400, { ok: false, error: 'Bad film number' });
  const done = (code) => json(res, code >= 200 && code < 300 ? 200 : 502, { ok: code >= 200 && code < 300, status: code, ...(code >= 200 && code < 300 ? {} : { error: `Plex refused the change (it answered ${code}). The reason is written in plex-trace.txt.` }) });
  const fail = (err) => { plexTrace(`Could not change ${action} for film ${id}: ${err.message}`); json(res, 502, { ok: false, error: err.message }); };
  const chunks = []; let size = 0;
  req.on('data', (d) => { size += d.length; if (size > 25 * 1024 * 1024) { req.destroy(); return; } chunks.push(d); });
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    if (action === 'upload') {
      // the person's own poster or banner picture
      const type = String(req.headers['content-type'] || '');
      if (!/^image\//.test(type) || !raw.length || !['poster', 'art'].includes(kind)) return json(res, 400, { ok: false, error: 'Send a picture' });
      return plexChange('POST', `/library/metadata/${id}/${kind}s`, {}, raw, type).then(done, fail);
    }
    if (action === 'watched') {
      // marks a film or episode as watched (Plex also forgets how far you had got)
      return plexChange('PUT', '/:/scrobble', { key: id, identifier: 'com.plexapp.plugins.library' }).then(done, fail);
    }
    let b;
    try { b = JSON.parse(raw.toString('utf8') || '{}'); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
    if (action === 'fromurl') {
      // a picture found online ("Find better art"): the helper fetches it and uploads it, the same as "Upload your own"
      if (!['poster', 'art'].includes(kind) || typeof b.url !== 'string') return json(res, 400, { ok: false, error: 'Bad request' });
      let src;
      try { src = new URL(b.url); } catch { return json(res, 400, { ok: false, error: 'Bad picture address' }); }
      if (src.protocol !== 'https:' || !/(^|\.)(mzstatic\.com|coverartarchive\.org|archive\.org|tmdb\.org|fanart\.tv)$/i.test(src.hostname)) return json(res, 400, { ok: false, error: 'Pictures can only come from the art sites Player searches' });
      return (async () => {
        const r = await fetch(src, { headers: { 'User-Agent': 'Player/1.0 (personal Plex front end)' }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
        const type = String(r.headers.get('content-type') || '').split(';')[0];
        if (!r.ok) throw new Error(`The art site answered ${r.status}`);
        if (!/^image\//.test(type)) throw new Error('That address did not give a picture');
        const buf = Buffer.from(await r.arrayBuffer());
        if (!buf.length || buf.length > 40 * 1024 * 1024) throw new Error('That picture is too big');
        return plexChange('POST', `/library/metadata/${id}/${kind}s`, {}, buf, type);
      })().then(done, fail);
    }
    if (action === 'choose') {
      if (!['poster', 'art'].includes(kind) || typeof b.url !== 'string' || !b.url) return json(res, 400, { ok: false, error: 'Bad request' });
      return plexChange('PUT', `/library/metadata/${id}/${kind}`, { url: b.url }).then(done, fail);
    }
    if (action === 'match') {
      // use one of Plex's own suggestions for this item
      const guid = url.searchParams.get('guid') || '', name = url.searchParams.get('name') || '', year = url.searchParams.get('year') || '';
      if (!guid || guid.length > 400 || /[\s]/.test(guid)) return json(res, 400, { ok: false, error: 'Bad match' });
      const p = { guid, name };
      if (/^\d{4}$/.test(year)) p.year = year;
      return plexChange('PUT', `/library/metadata/${id}/match`, p).then(done, fail);
    }
    if (action === 'unmatch') return plexChange('PUT', `/library/metadata/${id}/unmatch`, {}).then(done, fail);
    if (['colcreate', 'coladd', 'colremove', 'colrename'].includes(action)) {
      // your own collections: make one, add films, take films out, rename
      const ids = Array.isArray(b.ids) ? b.ids.map(String).filter((v) => /^\d+$/.test(v)).slice(0, 3000) : [];
      const title = String(url.searchParams.get('title') || '').trim().slice(0, 200);
      if (!/^\d+$/.test(section)) return json(res, 400, { ok: false, error: 'Bad library number' });
      const uri = async (list) => {
        if (!plexMachine) plexMachine = String(((await plexGetJson('/')).MediaContainer || {}).machineIdentifier || '');
        if (!plexMachine) throw new Error('Plex did not say what its server number is');
        return `server://${plexMachine}/com.plexapp.plugins.library/library/metadata/${list.join(',')}`;
      };
      const okc = (c) => c >= 200 && c < 300;
      const finish = (c) => json(res, okc(c) ? 200 : 502, { ok: okc(c), status: c, ...(okc(c) ? {} : { error: `Plex refused the change (it answered ${c}). The reason is written in plex-trace.txt.` }) });
      return (async () => {
        if (action === 'colrename') {
          if (!title) return json(res, 400, { ok: false, error: 'A collection needs a name.' });
          return finish(await plexChange('PUT', `/library/sections/${section}/all`, { type: '18', id, 'title.value': title, 'title.locked': '1' }));
        }
        if (action === 'colremove') {
          let c = 200;
          for (const it of ids) { c = await plexChange('DELETE', `/library/collections/${id}/items/${it}`, {}); if (!okc(c) && c !== 404) break; }
          return finish(c === 404 ? 200 : c);
        }
        if (action === 'coladd') {
          let c = 200;
          for (let i = 0; i < ids.length && okc(c); i += 150) c = await plexChange('PUT', `/library/collections/${id}/items`, { uri: await uri(ids.slice(i, i + 150)) });
          return finish(c);
        }
        // colcreate: the first batch makes it, the rest are added to it
        if (!title) return json(res, 400, { ok: false, error: 'A collection needs a name.' });
        if (!ids.length) return json(res, 400, { ok: false, error: 'Choose at least one film.' });
        const c = await plexChange('POST', '/library/collections', { type: '1', title, smart: '0', sectionId: section, uri: await uri(ids.slice(0, 150)) });
        if (!okc(c) || ids.length <= 150) return finish(c);
        const made = ((await plexGetJson(`/library/sections/${section}/collections`)).MediaContainer || {}).Metadata || [];
        const mine = made.filter((m) => m.title === title).sort((x, y) => Number(y.ratingKey) - Number(x.ratingKey))[0];
        if (!mine) return finish(c);
        let c2 = 200;
        for (let i = 150; i < ids.length && okc(c2); i += 150) c2 = await plexChange('PUT', `/library/collections/${mine.ratingKey}/items`, { uri: await uri(ids.slice(i, i + 150)) });
        return finish(c2);
      })().catch(fail);
    }
    if (action === 'split') {
      // un-nest a film: Plex gives each of its files its own entry
      return plexChange('PUT', `/library/metadata/${id}/split`, {}).then(done).catch(fail);
    }
    if (action === 'tidycoll') {
      // removes a collection (one with a single film or none unless all=1 is sent): first the tag from its film, then the collection itself
      if (!/^\d+$/.test(section)) return json(res, 400, { ok: false, error: 'Bad library number' });
      return (async () => {
        const meta = ((await plexGetJson(`/library/metadata/${id}`)).MediaContainer || {}).Metadata || [];
        const col = meta[0];
        if (!col || col.type !== 'collection') return json(res, 400, { ok: false, error: 'That is not a collection.' });
        if (url.searchParams.get('all') !== '1' && Number(col.childCount || 0) > 1) return json(res, 400, { ok: false, error: 'That collection has more than one film, so it was left alone.' });
        const kids = ((await plexGetJson(`/library/collections/${id}/children`)).MediaContainer || {}).Metadata || [];
        for (const kid of kids.slice(0, url.searchParams.get('all') === '1' ? 500 : 3)) await plexChange('PUT', `/library/sections/${section}/all`, { type: '1', id: String(kid.ratingKey), 'collection[].tag.tag-': col.title || '' });
        const code = await plexChange('DELETE', `/library/collections/${id}`, {});
        json(res, code < 300 || code === 404 ? 200 : 502, { ok: code < 300 || code === 404, status: code, ...(code < 300 || code === 404 ? {} : { error: `Plex refused (it answered ${code}). The reason is written in plex-trace.txt.` }) });
      })().catch(fail);
    }
    if (action === 'tmmread') {
      return tmmFiles(id, url.searchParams.get('type') === '2').then(async (files) => {
        if (!files.nfo) return json(res, 200, { ok: true, found: false });
        const st = fs.statSync(files.nfo);
        if (st.size > 3 * 1024 * 1024) return json(res, 200, { ok: true, found: false });
        const text = await fs.promises.readFile(files.nfo, 'utf8');
        json(res, 200, { ok: true, found: true, file: path.basename(files.nfo), fields: tmmFields(text), art: { poster: !!files.poster, art: !!files.art } });
      }).catch(fail);
    }
    if (action === 'tmmart') {
      if (!['poster', 'art'].includes(kind)) return json(res, 400, { ok: false, error: 'Bad kind' });
      return tmmFiles(id, url.searchParams.get('type') === '2').then((files) => {
        const f = files[kind];
        if (!f) return json(res, 200, { ok: false, error: 'No picture file found next to the film' });
        const buf = fs.readFileSync(f);
        if (buf.length > 25 * 1024 * 1024) return json(res, 200, { ok: false, error: 'That picture file is over 25 MB' });
        const mime = /\.png$/i.test(f) ? 'image/png' : 'image/jpeg';
        return plexChange('POST', `/library/metadata/${id}/${kind}s`, {}, buf, mime).then(done);
      }).catch(fail);
    }
    if (action === 'details') {
      if (!/^\d+$/.test(section)) return json(res, 400, { ok: false, error: 'Bad library number' });
      const t = url.searchParams.get('type') || '1';
      if (!['1', '2', '4', '9'].includes(t)) return json(res, 400, { ok: false, error: 'Bad kind' });
      const p = { type: t, id };
      for (const f of ['title', 'year', 'summary']) {
        if (typeof b[f] !== 'string') continue;
        if (f === 'year' && !/^\d{4}$/.test(b[f])) continue;
        p[f + '.value'] = b[f]; p[f + '.locked'] = '1'; // locked, so a later Plex scan doesn't undo it
      }
      // Plex answers 400 to some items for some of the fields (an item with no tags, or an empty summary). If that happens,
      // try again with less: first without an empty summary, then the title on its own, then without the "locked" marker.
      const tries = [p];
      const noEmpty = Object.assign({}, p);
      if (b.summary === '') { delete noEmpty['summary.value']; delete noEmpty['summary.locked']; tries.push(noEmpty); }
      if (p['title.value']) {
        tries.push({ type: t, id, 'title.value': p['title.value'], 'title.locked': '1' });
        tries.push({ type: t, id, 'title.value': p['title.value'] });
      }
      // the extra fields (from a TinyMediaManager file): one request each, so one that Plex dislikes doesn't stop the others
      const extras = [];
      for (const f of ['tagline', 'studio', 'contentRating', 'originallyAvailableAt', 'titleSort']) {
        if (typeof b[f] !== 'string' || !b[f] || b[f].length > 4000) continue;
        if (f === 'originallyAvailableAt' && !/^\d{4}-\d{2}-\d{2}$/.test(b[f])) continue;
        extras.push([f, { type: t, id, [f + '.value']: b[f], [f + '.locked']: '1' }]);
      }
      for (const f of ['genre', 'director', 'collection']) {
        if (!Array.isArray(b[f]) || !b[f].length) continue;
        const q = { type: t, id, [f + '.locked']: '1' };
        b[f].slice(0, 40).forEach((v, i) => { if (typeof v === 'string' && v && v.length <= 120) q[`${f}[${i}].tag.tag`] = v; });
        extras.push([f, q]);
      }
      // last resort: the older "edit this one item" address, which some items accept when the library-wide one says 400
      for (const t of tries.slice()) { const m = { _meta: true }; for (const [k, v] of Object.entries(t)) if (k !== 'type' && k !== 'id') m[k] = v; tries.push(m); }
      const send = (t) => { if (!t._meta) return plexChange('PUT', `/library/sections/${section}/all`, t); const { _meta, ...rest } = t; return plexChange('PUT', `/library/metadata/${id}`, rest); };
      const go = (i) => send(tries[i]).then((code) => (code === 400 && i + 1 < tries.length ? go(i + 1) : code));
      return (async () => {
        const hasCore = Object.keys(p).length > 2;
        let code = hasCore || !extras.length ? await go(0) : 200;
        const skipped = [];
        if (code >= 200 && code < 300) {
          for (const [name, q] of extras) {
            const c = await plexChange('PUT', `/library/sections/${section}/all`, q);
            if (c < 200 || c >= 300) skipped.push(name);
          }
        }
        json(res, code >= 200 && code < 300 ? 200 : 502, { ok: code >= 200 && code < 300, status: code, skipped, ...(code >= 200 && code < 300 ? {} : { error: `Plex refused the change (it answered ${code}). The reason is written in plex-trace.txt.` }) });
      })().catch(fail);
    }
    json(res, 404, { ok: false, error: 'Not found' });
  });
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api-config') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ server: plexUrl.host }));
  }

  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}


// The exclusive-mode engine (mpv): a status check, a live feed of what it is doing, and commands.
const sseClients = new Set();
engine.on('event', (ev) => {
  const line = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of sseClients) res.write(line);
});
setInterval(() => { for (const res of sseClients) res.write(': keep-alive\n\n'); }, 15000).unref();

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/* ----- "Show in folder": open an album's folder in Explorer / Finder -----
   Navidrome tells us where each track lives, as IT sees it. This computer may see the same folder under another
   name (a mapped drive or a network share), so config.json can list how to translate: "musicFolders".
   Only folders that already exist are opened, and only when asked by this app on this computer. */
function commonFolder(paths) {
  const parts = paths.map((p) => String(p).replace(/\\/g, '/').split('/').slice(0, -1));
  let common = parts[0] || [];
  for (const q of parts.slice(1)) {
    let i = 0;
    while (i < common.length && i < q.length && common[i] === q[i]) i++;
    common = common.slice(0, i);
  }
  return common.join('/');
}

// Each "mapper" turns a path as Navidrome reports it into a path this computer might use.
function folderMappers() {
  const maps = Array.isArray(config.musicFolders) ? config.musicFolders : [];
  const list = [];
  for (const m of maps.slice().sort((x, y) => String(y.navidrome || '').length - String(x.navidrome || '').length)) {
    const from = String(m.navidrome || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!m.here) continue;
    if (!from) { list.push((p) => path.normalize(path.join(m.here, p))); continue; }        // Navidrome reports paths from the library folder
    list.push((p) => {
      const low = p.toLowerCase(), f = from.toLowerCase();
      return low === f || low.startsWith(f + '/') ? path.normalize(path.join(m.here, p.slice(from.length))) : null;
    });
  }
  list.push((p) => path.normalize(p));                                                       // same computer: the path may already be right
  return list;
}

const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

// Navidrome's Subsonic "path" is built from the tags (Artist/Album), not the real folder name. So when the real folder
// can't be worked out from the path, look through the music folders for one named after the artist and album.
const norm = (x) => String(x || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const stripTags = (x) => String(x || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
const listCache = new Map();
function foldersIn(root) {
  const hit = listCache.get(root);
  if (hit && Date.now() - hit.at < 120000) return hit.list;
  let list = [];
  try { list = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, n: norm(e.name) })); } catch { /* not reachable */ }
  listCache.set(root, { at: Date.now(), list });
  return list;
}
// A forgiving second chance: compare the words. A spelling slip in a long word counts as most of a match, and
// years are ignored, but one different word in a short title is still too much (Aquarium is not Aquarius).
const words = (x) => String(x || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter((w) => w && !/^(19|20)\d\d$/.test(w));
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function wordScore(target, folder) {
  const T = words(target), F = words(folder);
  if (!T.length || !F.length) return 0;
  const left = F.slice();
  let got = 0;
  const rest = [];
  for (const t of T) { const i = left.indexOf(t); if (i >= 0) { left.splice(i, 1); got += 1; } else rest.push(t); }
  for (const t of rest) {
    if (t.length < 7) continue;
    const i = left.findIndex((f) => f.length >= 7 && editDistance(t, f) === 1);
    if (i >= 0) { left.splice(i, 1); got += 0.6; }
  }
  const r = got / T.length, p = got / F.length;
  return r && p ? 2 * r * p / (r + p) : 0;
}

function findByName(artist, album) {
  const roots = [...new Set((Array.isArray(config.musicFolders) ? config.musicFolders : []).map((m) => m.here).filter(Boolean))];
  const A = norm(artist), A1 = norm(words(artist)[0] || ''), keys = [[norm(album), 0], [norm(stripTags(album)), -8]].filter(([k]) => k.length > 0);
  let best = null;
  for (const root of roots) {
    for (const f of foldersIn(root)) {
      for (const [B, pen] of keys) {
        let score = 0;
        if (f.n === A + B) score = 100;
        else if (A && f.n.startsWith(A) && f.n.endsWith(B)) score = 90;
        else if (f.n === B) score = 60;
        else if (B.length >= 4 && A && f.n.includes(A) && f.n.includes(B)) score = 70;
        else if (B.length >= 6 && f.n.includes(B) && (!A1 || f.n.includes(A1))) score = 40;
        score += score ? pen : 0;
        if (score >= 32 && (!best || score > best.score)) best = { score, dir: path.join(root, f.name) };
      }
    }
  }
  if (!best) {
    const target = `${artist || ''} ${stripTags(album)}`;
    let top = 0;
    for (const root of roots) for (const f of foldersIn(root)) {
      const sc = wordScore(target, stripTags(f.name));
      if (sc >= 0.88 && sc > top) { top = sc; best = { score: top, dir: path.join(root, f.name) }; }
    }
  }
  if (!best) {
    // Folder names are often a shortened version of the tags: "Mahler - Symphonies [Haitink] [ALAC]" for
    // "Mahler, Gustav - Mahler: The Symphonies [Haitink]". If every meaningful word in the folder name (including
    // the [bracket] words, minus format labels) appears in the album's name and artist, it is a match, provided
    // exactly one folder fits best.
    const junk = /^(the|a|an|of|and|alac|flac|mp3|wav|aac|ape|dsd|dsf|lossless|hd|hires|hi|res|cd|disc|cds|\d+bit|\d+khz)$/;
    const sig = (x) => words(x).filter((w) => !junk.test(w));
    const T = new Set(sig(`${artist || ''} ${album || ''}`));
    let top = 0, tie = false;
    for (const root of roots) for (const f of foldersIn(root)) {
      const F = sig(f.name);
      if (F.length < 2 || !F.every((w) => T.has(w))) continue;
      const sc = F.length;
      if (sc > top) { top = sc; tie = false; best = { score: 30, dir: path.join(root, f.name) }; }
      else if (sc === top) tie = true;
    }
    if (tie) best = null;
  }
  if (!best && A1) {
    // Some shelves (audiobooks, say) keep a folder per artist with the albums inside: Artist/Album.
    const wantAlbum = stripTags(album);
    for (const root of roots) for (const f of foldersIn(root)) {
      if (A1.length < 3 || !f.n.includes(A1)) continue;
      const inner = path.join(root, f.name);
      for (const c of foldersIn(inner)) {
        const sc = Math.max(wordScore(wantAlbum, stripTags(c.name)), norm(c.name) === norm(wantAlbum) ? 1 : 0);
        if (sc >= 0.88 && (!best || sc > best.score)) best = { score: sc, dir: path.join(inner, c.name) };
      }
    }
  }
  return { best, roots };
}

function openFolderRoute(req, res) {
  if (req.method !== 'POST' || req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 400000) req.destroy(); });
  req.on('end', () => {
    let b;
    try { b = JSON.parse(body); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
    const paths = Array.isArray(b.paths) ? b.paths.filter((p) => typeof p === 'string' && p) : [];
    if (!paths.length) return json(res, 200, { ok: false, error: 'Navidrome did not say where this album is stored.' });
    const saw = commonFolder(paths);
    // Prefer the place where the first track itself is found: it tells apart copies of an album kept in different folders.
    const tries = folderMappers().map((m) => ({ dir: m(saw), file: m(paths[0]) })).filter((t) => t.dir);
    const hit = tries.find((t) => t.file && isFile(t.file) && isDir(t.dir)) || tries.find((t) => isDir(t.dir));
    let found = hit && hit.dir;
    let looked = null;
    if (!found) {
      const r = findByName(b.artist, b.album);
      looked = r.roots;
      if (r.best) found = r.best.dir;
    }
    if (!found) return json(res, 200, { ok: false, saw, looked, wanted: [b.artist, b.album].filter(Boolean).join(' - '), loaded: Array.isArray(config.musicFolders) ? config.musicFolders.length : 0, error: `Couldn't find a folder for "${[b.artist, b.album].filter(Boolean).join(' - ') || saw}".` });
    const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [found]] : process.platform === 'darwin' ? ['open', [found]] : ['xdg-open', [found]];
    try {
      const p = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
      p.on('error', () => {});
      p.unref();
    } catch (err) { return json(res, 200, { ok: false, error: err.message }); }
    json(res, 200, { ok: true, opened: found });
  });
}

// "Show in folder" for a film file: Explorer opens with the file selected. The path comes from Plex, never from the page.
function revealFilmRoute(req, res) {
  if (req.method !== 'POST' || req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 2000) req.destroy(); });
  req.on('end', () => {
    let b;
    try { b = JSON.parse(body); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
    const id = String(b.id || ''), idx = Number(b.index) || 0;
    if (!/^\d+$/.test(id)) return json(res, 400, { ok: false, error: 'Bad film number' });
    plexGetJson(`/library/metadata/${id}`).then((j) => {
      const m = (((j || {}).MediaContainer || {}).Metadata || [])[0];
      const media = (m && m.Media) || [];
      const part = media[idx] && media[idx].Part && media[idx].Part[0];
      const file = part && part.file;
      if (!file) return json(res, 200, { ok: false, error: 'Plex did not say where that file is.' });
      let here = false;
      try { here = fs.statSync(file).isFile(); } catch { /* not visible from here */ }
      if (!here) return json(res, 200, { ok: false, file, error: `This computer can't see ${file}. The folder is probably on another computer.` });
      try {
        const p = process.platform === 'win32'
          ? spawn('explorer.exe', [`/select,"${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
          : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', process.platform === 'darwin' ? ['-R', file] : [path.dirname(file)], { detached: true, stdio: 'ignore' });
        p.on('error', () => {}); p.unref();
      } catch (err) { return json(res, 200, { ok: false, error: err.message }); }
      json(res, 200, { ok: true, file });
    }).catch((e) => json(res, 200, { ok: false, error: e.message || 'Could not ask Plex.' }));
  });
}

function engineRoute(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/engine/status' && req.method === 'GET') {
    if (url.searchParams.get('start') !== '1') return json(res, 200, engine.snapshot());
    return engine.ensure().then(() => json(res, 200, engine.snapshot()), () => json(res, 200, engine.snapshot()));
  }
  if (url.pathname === '/engine/events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    sseClients.add(res);
    engine.trace(`browser connected (${sseClients.size} open)`);
    res.on('close', () => { sseClients.delete(res); engine.trace(`browser disconnected (${sseClients.size} open)`); });
    res.write(`data: ${JSON.stringify({ type: 'state', state: engine.snapshot() })}\n\n`);
    return;
  }
  if (url.pathname === '/engine/cmd' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 20000) req.destroy(); });
    req.on('end', () => {
      let b;
      try { b = JSON.parse(body); } catch { return json(res, 400, { error: 'Bad request' }); }
      engine.cmd(b).then(() => json(res, 200, { ok: true }), (err) => json(res, 200, { ok: false, error: err.message }));
    });
    return;
  }
  json(res, 404, { error: 'Not found' });
}

/* ----- casting to BluOS players ----- */
const castClients = new Set();
cast.on('event', (ev) => { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const res of castClients) res.write(line); });
setInterval(() => { for (const res of castClients) res.write(': keep-alive\n\n'); }, 15000).unref();
function readJson(req, res, then) {
  if (req.headers['x-player'] !== '1') return json(res, 403, { ok: false, error: 'Not allowed' });
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 20000) req.destroy(); });
  req.on('end', () => {
    let b;
    try { b = JSON.parse(body || '{}'); } catch { return json(res, 400, { ok: false, error: 'Bad request' }); }
    then(b);
  });
}
function castRoute(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/cast/devices' && req.method === 'GET') {
    return cast.scan(url.searchParams.get('rescan') === '1').then(() => json(res, 200, { ok: true, devices: cast.list(), target: cast.target, scanning: !!cast.apBusy, airplay: cast.apError ? { ok: false, code: cast.apError.code, error: cast.apError.message } : { ok: true } })).catch((err) => json(res, 200, { ok: false, error: err.message, devices: cast.list() }));
  }
  if (url.pathname === '/cast/events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    castClients.add(res);
    res.on('close', () => castClients.delete(res));
    res.write(`data: ${JSON.stringify({ type: 'state', state: cast.snapshot() })}\n\n`);
    return;
  }
  if (url.pathname === '/cast/add' && req.method === 'POST') {
    return readJson(req, res, (b) => cast.add(b.host, Number(b.port) || 11000).then((d) => json(res, 200, { ok: true, device: d }), (err) => json(res, 200, { ok: false, error: err.message })));
  }
  if (url.pathname === '/cast/pair' && req.method === 'POST') {
    return readJson(req, res, (b) => cast.apPair(String(b.id || ''), b.step === 'finish' ? 'finish' : 'begin', b.pin).then((r) => json(res, 200, Object.assign({}, r, { ok: true })), (err) => json(res, 200, { ok: false, error: err.message })));
  }
  if (url.pathname === '/cast/forget' && req.method === 'POST') {
    return readJson(req, res, (b) => cast.forget(b.host, Number(b.port) || 11000).then(() => json(res, 200, { ok: true })));
  }
  if (url.pathname === '/cast/cmd' && req.method === 'POST') {
    return readJson(req, res, (b) => Promise.resolve(cast.cmd(b)).then((r) => json(res, 200, Object.assign({ ok: true }, r || {})), (err) => json(res, 200, { ok: false, error: err.message })));
  }
  json(res, 404, { error: 'Not found' });
}

/* ----- films (played by mpv in its own full-screen window) ----- */
function videoRoute(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/video/status' && req.method === 'GET') return json(res, 200, video.status());
  if (url.pathname === '/video/play' && req.method === 'POST') {
    return readJson(req, res, (b) => video.play(b).then(() => json(res, 200, { ok: true }), (err) => json(res, 200, { ok: false, error: err.message })));
  }
  if (url.pathname === '/video/devices' && req.method === 'GET') return Promise.resolve(cast.scan(false)).catch(() => {}).then(() => video.devices()).then((list) => json(res, 200, { ok: true, delays: video.delays(), devices: list, nodes: cast.list().filter((d) => d.kind === 'bluos' && !d.offline && !d.secondary).map((d) => ({ id: `node:${d.host}:${d.port}`, name: d.name })) }));
  if (url.pathname === '/video/delay' && req.method === 'POST') {
    return readJson(req, res, (b) => video.setDelay(b.seconds).then(() => json(res, 200, { ok: true }), () => json(res, 200, { ok: true })));
  }
  if (url.pathname === '/video/control' && req.method === 'POST') {
    return readJson(req, res, (b) => video.control(String(b.action || ''), b.n).then(() => json(res, 200, { ok: true }), () => json(res, 200, { ok: true })));
  }
  if (url.pathname === '/video/stop' && req.method === 'POST') {
    return readJson(req, res, () => video.stop().then(() => json(res, 200, { ok: true }), () => json(res, 200, { ok: true })));
  }
  json(res, 404, { error: 'Not found' });
}

/* ----- Plex sign-in with a link code (like signing in on a TV) -----
   1. /plex-auth/start asks plex.tv for a short code.  2. You type the code at https://plex.tv/link.
   3. /plex-auth/check asks plex.tv whether that has happened yet; when it has, the token is kept in plex-auth.json. */
const plexJsonHeaders = () => Object.assign({ Accept: 'application/json' }, plexHeaders());
function plexAuthRoute(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/plex-auth/status' && req.method === 'GET') {
    return json(res, 200, { signedIn: !!plexAuth.token, server: plexUrl.host });
  }
  if (url.pathname === '/plex-auth/start' && req.method === 'POST') {
    return readJson(req, res, async () => {
      try {
        const r = await fetch('https://plex.tv/api/v2/pins?strong=false', { method: 'POST', headers: plexJsonHeaders() });
        const b = await r.json();
        if (!r.ok || !b.id || !b.code) return json(res, 200, { ok: false, error: 'Plex did not give out a code. Try again in a moment.' });
        json(res, 200, { ok: true, id: b.id, code: b.code });
      } catch (err) { json(res, 200, { ok: false, error: "Couldn't reach plex.tv: " + err.message }); }
    });
  }
  if (url.pathname === '/plex-auth/check' && req.method === 'POST') {
    return readJson(req, res, async (b) => {
      const id = String(b.id || ''), code = String(b.code || '');
      if (!/^\d+$/.test(id) || !/^[A-Za-z0-9]+$/.test(code)) return json(res, 400, { ok: false, error: 'Bad request' });
      try {
        const r = await fetch(`https://plex.tv/api/v2/pins/${id}?code=${code}`, { headers: plexJsonHeaders() });
        if (r.status === 404) return json(res, 200, { ok: false, expired: true, error: 'That code ran out of time. Please start again.' });
        const p = await r.json();
        if (p && p.authToken) { plexAuth.token = p.authToken; savePlexAuth(); return json(res, 200, { ok: true, signedIn: true }); }
        json(res, 200, { ok: true, signedIn: false });
      } catch (err) { json(res, 200, { ok: false, error: "Couldn't reach plex.tv: " + err.message }); }
    });
  }
  if (url.pathname === '/plex-auth/signout' && req.method === 'POST') {
    return readJson(req, res, () => { delete plexAuth.token; savePlexAuth(); json(res, 200, { ok: true }); });
  }
  json(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  try {
    if (req.url.startsWith('/plex-trace')) return readJson(req, res, (b) => { plexTrace('app: ' + String((b && b.message) || '')); json(res, 200, { ok: true }); });
    if (req.url.startsWith('/plex-auth/')) return plexAuthRoute(req, res);
    if (req.url.startsWith('/plex-edit/')) return plexEditRoute(req, res);
    if (req.url.startsWith('/lookup/art')) return artRoute(req, res);
    if (req.url.startsWith('/lookup/facts')) return factsRoute(req, res);
    if (req.url.startsWith('/local/artkeys')) return artKeysRoute(req, res);
    if (req.url.startsWith('/lookup/')) return lookup.route(req, res, json);
    if (req.url.startsWith('/plex/')) return plexProxy(req, res);
    if (req.url.startsWith('/engine/')) return engineRoute(req, res);
    if (req.url.startsWith('/cast/')) return castRoute(req, res);
    if (req.url.startsWith('/video/')) return videoRoute(req, res);
    if (req.url.startsWith('/local/open-folder')) return openFolderRoute(req, res);
    if (req.url.startsWith('/local/reveal-film')) return revealFilmRoute(req, res);
    if (req.url.startsWith('/rest/')) return proxy(req, res);
    return serveStatic(req, res);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Something went wrong: ' + err.message);
  }
});


// Opens Player in its own window with no tabs or address bar (Edge or Chrome "app" window), so it feels like an app.
// Set "appWindow": false in config.json to use a normal browser tab instead, or "browser": "chrome" / "edge" to pick one.
function openWindow(addr) {
  const fallback = () => {
    const cmd = process.platform === 'win32' ? `start "" "${addr}"` : process.platform === 'darwin' ? `open "${addr}"` : `xdg-open "${addr}"`;
    exec(cmd, () => {});
  };
  if (config.appWindow === false || process.platform !== 'win32') return fallback();
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const find = (rel) => { for (const base of pf) { const p = path.join(base, rel); try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ } } return null; };
  const edge = find('Microsoft\\Edge\\Application\\msedge.exe');
  const chrome = find('Google\\Chrome\\Application\\chrome.exe');
  const want = String(config.browser || '').toLowerCase();
  const exe = want === 'chrome' ? (chrome || edge) : want === 'edge' ? (edge || chrome) : (edge || chrome);
  if (!exe) return fallback();
  try {
    const child = spawn(exe, [`--app=${addr}`], { detached: true, stdio: 'ignore' });
    child.on('error', fallback);
    child.unref();
  } catch { fallback(); }
}

let readyResolve, readyReject;
const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
ready.catch(() => {});
server.on('error', (err) => {
  if (IN_APP) { readyReject(err); return; }
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${port} is already in use. Player may already be running in another window.`);
    console.error(`Open http://localhost:${port} in your browser, or close the other window and try again.\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

// Only this computer can reach the helper.
server.listen(port, '127.0.0.1', () => {
  const addr = `http://localhost:${port}`;
  console.log('');
  console.log('  Player is running.');
  console.log(`  Open ${addr} in your browser.`);
  console.log(`  Your library comes from Plex at ${plexUrl.origin}${plexAuth.token ? '' : ' (not signed in yet)'}`);
  // Which files are being served, and how fresh they are (so a stale OneDrive copy is easy to spot).
  try {
    const st = fs.statSync(path.join(PUBLIC, 'movies.js'));
    const when = st.mtime.toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
    console.log(`  Files: ${ROOT}`);
    console.log(`  Newest page file (movies.js): ${when}, ${st.size.toLocaleString()} bytes`);
  } catch { /* not important */ }
  console.log('');
  console.log('  Leave this window open while you use Player. Close it to stop.');
  console.log('');

  if (process.argv.includes('--open')) openWindow(addr);
  readyResolve(addr);
});

// The installed app starts the helper inside itself and talks to it through these.
module.exports = { ready, closeDown, port };
