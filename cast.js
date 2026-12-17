'use strict';
// Casting to BluOS players (Bluesound, NAD, PSB and others).
//
// A BluOS player can play an internet address by itself, so Player just tells it which Navidrome track to fetch. The
// computer isn't in the audio path at all. This file talks to the players over their built-in control API (port 11000),
// keeps an eye on what they are doing, and tells the browser when a track ends so the next one can be sent.

const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { AirPlay } = require('./airplay');

const PRIVATE = /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|127\.\d+\.\d+\.\d+)$/;
const isPrivateHost = (h) => PRIVATE.test(String(h || ''));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const attr = (xml, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(xml); return m ? decode(m[1]) : ''; };
const tag = (xml, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`).exec(xml); return m ? decode(m[1]).trim() : ''; };
const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");

function get(host, port, pathAndQuery, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: pathAndQuery, timeout, headers: { Connection: 'close' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; if (body.length > 400000) req.destroy(); });
      res.on('end', () => (res.statusCode >= 400 ? reject(new Error(`The player answered ${res.statusCode}`)) : resolve(body)));
    });
    req.on('timeout', () => req.destroy(new Error('The player did not answer')));
    req.on('error', reject);
  });
}

/* ---------- finding players on the network (mDNS: "_musc._tcp") ---------- */
function dnsName(buf, off) {
  const labels = [];
  let jumped = false, end = off, guard = 0;
  while (guard++ < 64) {
    const len = buf[off];
    if (len === undefined) break;
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) { if (!jumped) end = off + 2; off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; continue; }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len));
    off += len + 1;
    if (!jumped) end = off;
  }
  return { name: labels.join('.'), next: end };
}
function parseDns(buf) {
  const out = { ptr: [], srv: new Map(), a: new Map() };
  if (buf.length < 12) return out;
  let off = 12;
  const qd = buf.readUInt16BE(4), an = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  for (let i = 0; i < qd; i++) { off = dnsName(buf, off).next + 4; }
  for (let i = 0; i < an && off < buf.length; i++) {
    const n = dnsName(buf, off); off = n.next;
    if (off + 10 > buf.length) break;
    const type = buf.readUInt16BE(off), rdlen = buf.readUInt16BE(off + 8), rd = off + 10;
    if (type === 12) out.ptr.push({ name: n.name, target: dnsName(buf, rd).name });
    else if (type === 33) out.srv.set(n.name, { port: buf.readUInt16BE(rd + 4), host: dnsName(buf, rd + 6).name });
    else if (type === 1 && rdlen === 4) out.a.set(n.name, `${buf[rd]}.${buf[rd + 1]}.${buf[rd + 2]}.${buf[rd + 3]}`);
    off = rd + rdlen;
  }
  return out;
}
function mdnsQuery(service) {
  const parts = service.split('.');
  const q = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...parts.map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0, 0, 12, 0x80, 1])]);
  return q;
}
function discoverMdns(ms = 2500) {
  return new Promise((resolve) => {
    const found = new Map(); // ip:port
    const socks = [];
    const handle = (msg) => {
      let p;
      try { p = parseDns(msg); } catch { return; }
      for (const r of p.ptr) {
        const srv = p.srv.get(r.target);
        const ip = srv && p.a.get(srv.host);
        if (srv && ip) found.set(`${ip}:${srv.port}`, { host: ip, port: srv.port });
      }
    };
    const open = (bind) => {
      try {
        const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        s.on('error', () => { try { s.close(); } catch { /* gone */ } });
        s.on('message', handle);
        if (bind) s.bind(5353, () => { try { s.addMembership('224.0.0.251'); } catch { /* no multicast here */ } });
        else s.bind(0);
        socks.push(s);
        return s;
      } catch { return null; }
    };
    const listener = open(true);
    const sender = open(false);
    const q = mdnsQuery('_musc._tcp.local');
    const send = () => { try { sender && sender.send(q, 5353, '224.0.0.251'); } catch { /* ignore */ } };
    setTimeout(send, 150); setTimeout(send, 900);
    void listener;
    setTimeout(() => { for (const s of socks) { try { s.close(); } catch { /* gone */ } } resolve([...found.values()]); }, ms);
  });
}

/* ---------- the casting service ---------- */
class Cast extends EventEmitter {
  constructor({ root, data, origin, plex, config, saveConfig }) {
    super();
    this.root = root;
    this.data = data || root;
    this.origin = origin;          // where Navidrome is, as the players can reach it
    this.config = config;
    this.saveConfig = saveConfig;
    this.devices = new Map();      // 'host:port' -> device
    this.lastScan = 0;
    this.s = null;                 // the track being cast
    this.target = null;            // the player chosen
    this.timer = null;
    this.logFile = path.join(this.data, 'cast-trace.txt');
    this.samples = 0;
    try { fs.writeFileSync(this.logFile, `Casting log, started ${new Date().toISOString()}\n`); } catch { /* read-only folder */ }
    this.plex = plex || null;      // { origin, token() }: where Plex is, as the players can reach it
    this.queue = [];               // the tracks after this one, sent by the page, so the music carries on even if the page is asleep
    this.apDevices = new Map();    // 'airplay:<id>' -> speaker found by the AirPlay helper
    this.apError = null;           // why AirPlay isn't available, if it isn't
    this.ap = new AirPlay({ root, data: this.data, config, trace: (l) => this.trace(l) });
    this.ap.on('event', (ev) => this.onAp(ev));
    for (const d of Array.isArray(config.bluos) ? config.bluos : []) {
      if (d && isPrivateHost(d.host)) this.devices.set(`${d.host}:${d.port || 11000}`, { host: d.host, port: d.port || 11000, name: d.name || d.host, source: 'config' });
    }
  }

  trace(line) {
    line = String(line).replace(/(X-Plex-Token=)[^&<\s"]+/gi, '$1…');   // never write the Plex sign-in into the log
    try { if (fs.statSync(this.logFile).size < 1500000) fs.appendFileSync(this.logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`); } catch { /* ignore */ }
  }

  /* --- finding players --- */
  async probe(host, port = 11000) {
    if (!isPrivateHost(host)) throw new Error('That address is not on your home network.');
    const xml = await get(host, port, '/SyncStatus', 3500);
    if (!/<SyncStatus/i.test(xml)) throw new Error('That device did not answer like a BluOS player.');
    const d = {
      host, port,
      name: attr(xml, 'name') || host,
      model: attr(xml, 'modelName') || attr(xml, 'model') || '',
      brand: attr(xml, 'brand') || '',
      group: attr(xml, 'group') || '',
      secondary: /<master\b/i.test(xml),
      seen: Date.now(),
    };
    return d;
  }
  async scan(force = false) {
    if (!force && Date.now() - this.lastScan < 20000) return;
    this.lastScan = Date.now();
    // AirPlay speakers take a few seconds longer to find, so they arrive in the background
    if (!this.apBusy) { this.apBusy = true; this.apScan(force).finally(() => { this.apBusy = false; }); }
    let found = [];
    try { found = await discoverMdns(2500); } catch { /* none */ }
    this.trace(`scan found ${found.length}: ${found.map((f) => f.host + ':' + f.port).join(', ')}`);
    const known = new Set([...this.devices.keys()]);
    const all = [...this.devices.values()].map((d) => ({ host: d.host, port: d.port, source: d.source }));
    for (const f of found) if (!known.has(`${f.host}:${f.port}`)) all.push({ ...f, source: 'found' });
    await Promise.all(all.map(async (d) => {
      try {
        const p = await this.probe(d.host, d.port);
        this.devices.set(`${d.host}:${d.port}`, { ...p, source: d.source });
      } catch (err) {
        const old = this.devices.get(`${d.host}:${d.port}`);
        if (old) { old.offline = true; old.error = err.message; }
      }
    }));
  }
  async apScan(force) {
    if (this.apError && !force) return;
    try {
      await this.ap.start();
      this.apError = null;
      const r = await this.ap.call('scan', { timeout: 4 }, 20000);
      if (!r.ok) throw new Error(r.error || 'scan failed');
      const seen = new Set();
      for (const d of r.devices || []) {
        const id = 'airplay:' + d.id;
        seen.add(id);
        this.apDevices.set(id, { id, dev: d.id, name: d.name, model: d.model, address: d.address, paired: d.paired, pairing: d.pairing, offline: false });
      }
      for (const [id, d] of this.apDevices) if (!seen.has(id)) d.offline = true;
      this.trace(`airplay scan found ${seen.size}: ${[...this.apDevices.values()].map((d) => d.name).join(', ')}`);
    } catch (err) {
      this.apError = this.ap.error || { code: 'ERROR', message: err.message };
      this.trace('airplay unavailable: ' + this.apError.code + ' ' + this.apError.message);
    }
  }
  list() {
    const norm = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const blu = [...this.devices.values()].map((d) => ({ kind: 'bluos', id: `${d.host}:${d.port}`, host: d.host, port: d.port, name: d.name, model: d.model || '', group: d.group || '', secondary: !!d.secondary, offline: !!d.offline, source: d.source }));
    const bluNames = new Set(blu.map((d) => norm(d.name)));
    // BluOS players also show up as AirPlay speakers; BluOS is the better way to reach them, so only list them once
    const air = [...this.apDevices.values()].filter((d) => !bluNames.has(norm(d.name))).map((d) => ({ kind: 'airplay', id: d.id, name: d.name, model: d.model || '', offline: !!d.offline, paired: !!d.paired, pairing: d.pairing || '', source: 'found' }));
    return [...blu, ...air].sort((a, b) => a.name.localeCompare(b.name));
  }
  async add(host, port = 11000) {
    host = String(host || '').trim();
    const p = await this.probe(host, port);
    this.devices.set(`${host}:${port}`, { ...p, source: 'added' });
    // remember it for next time
    const list = Array.isArray(this.config.bluos) ? this.config.bluos.filter((d) => !(d.host === host && (d.port || 11000) === port)) : [];
    list.push({ name: p.name, host, port });
    this.config.bluos = list;
    try { this.saveConfig && this.saveConfig(); } catch { /* ignore */ }
    this.trace(`added ${p.name} at ${host}:${port}`);
    return p;
  }
  async forget(host, port = 11000) {
    this.devices.delete(`${host}:${port}`);
    this.config.bluos = (Array.isArray(this.config.bluos) ? this.config.bluos : []).filter((d) => !(d.host === host && (d.port || 11000) === port));
    try { this.saveConfig && this.saveConfig(); } catch { /* ignore */ }
  }

  /* --- talking to the chosen player --- */
  req(p) { return get(this.target.host, this.target.port, p, 5000); }
  async status() {
    const xml = await this.req('/Status');
    if (this.samples < 25) { this.samples++; this.trace('status ' + xml.replace(/\s+/g, ' ').slice(0, 700)); }
    return {
      state: tag(xml, 'state'),
      secs: tag(xml, 'secs') === '' ? null : Number(tag(xml, 'secs')),
      totlen: tag(xml, 'totlen') === '' ? null : Number(tag(xml, 'totlen')),
      volume: tag(xml, 'volume') === '' ? null : Number(tag(xml, 'volume')),
      title: tag(xml, 'title1'),
    };
  }

  snapshot() {
    return { idle: !this.s, trackId: this.s ? this.s.id : null, target: this.target && { id: this.target.id, kind: this.target.kind || 'bluos', host: this.target.host, port: this.target.port, name: this.target.name }, volume: this.level, paused: this.s ? this.s.paused : true, duration: this.s ? this.s.duration : 0, cast: true };
  }
  send(ev) { this.emit('event', ev); }

  async cmd(b) {
    switch (b.cmd) {
      case 'select': return b.id && String(b.id).startsWith('airplay:') ? this.apSelect(b.id) : this.select(b);
      case 'load': return this.load(b);
      case 'pause': return b.value ? this.pause() : this.resume();
      case 'seek': return this.seek(Number(b.time) || 0);
      case 'volume': return this.setVolume(Number(b.value));
      case 'mute': return this.setMute(!!b.value);
      case 'stop': return this.stop(true);
      case 'release': return this.release();
      case 'queue': this.queue = Array.isArray(b.items) ? b.items.slice(0, 200).filter((i) => i && i.url) : []; return;
      case 'next': case 'exclusive': case 'device': return; // not used when casting
      default: throw new Error('Unknown command');
    }
  }

  async select({ host, port = 11000 }) {
    if (this.isAp()) await this.apLeave();
    if (!isPrivateHost(host)) throw new Error('That address is not on your home network.');
    if (this.target && (this.s || this.muted)) { if (this.muted) await this.setMute(false); await this.stop(true); }
    let p;
    try { p = await this.probe(host, port); } catch (err) { throw new Error(`Couldn't reach that player: ${err.message}`); }
    this.target = { kind: 'bluos', id: `${host}:${port}`, host, port, name: p.name };
    this.muted = false; this.beforeMute = null;
    this.remember();
    try { const st = await this.status(); this.level = st.volume == null ? -1 : st.volume; } catch { this.level = -1; }
    this.trace(`selected ${p.name} (${host}:${port}) volume ${this.level}`);
    this.send({ type: 'state', state: this.snapshot() });
    return { ok: true, name: p.name, volume: this.level };
  }

  absolute(url) {
    const u = new URL(url, 'http://helper.invalid');
    // anything meant for the helper (/plex/...) is fetched from Plex itself, which the player can reach directly.
    // The player has no helper to add the sign-in token for it, so the token goes on the address here.
    if (this.plex && u.pathname.startsWith('/plex/')) {
      const p = new URL(this.plex.origin.replace(/\/$/, '') + u.pathname.slice('/plex'.length) + u.search);
      p.searchParams.set('X-Plex-Token', this.plex.token());
      // Plex wants to know who is asking (the helper normally says so in headers; a speaker fetching the address can't)
      if (this.plex.params) for (const [k, v] of Object.entries(this.plex.params())) if (v && !p.searchParams.has(k)) p.searchParams.set(k, v);
      return p.toString();
    }
    // anything meant for the helper (/rest/...) is fetched from Navidrome itself, which the player can reach directly
    if (u.hostname === 'helper.invalid' || u.pathname.startsWith('/rest/')) return this.origin.replace(/\/$/, '') + u.pathname + u.search;
    return u.toString();
  }
  masked(u) { return String(u).replace(/([?&])(t|s|p|X-Plex-Token)=[^&]*/g, '$1$2=…'); }

  async load(b) {
    if (!this.target) throw new Error('Choose a player first.');
    if (this.isAp()) return this.apLoad(b);
    const { url, start = 0, duration = 0 } = b;
    const abs = this.absolute(url);
    this.clearTimer();
    this.s = { id: b.id, url: abs, duration: Number(duration) || 0, start: Number(start) || 0, loadedAt: Date.now(), seen: false, paused: false, time: Number(start) || 0, wall0: null, pausedAt: null, pausedTotal: 0, playedOnce: false, seeked: false, token: (this.token = (this.token || 0) + 1), state: '' };
    this.trace(`load ${this.masked(abs)} start=${start} duration=${duration}`);
    try {
      const r = await this.req(`/Play?url=${encodeURIComponent(abs)}`);
      this.trace('play -> ' + r.replace(/\s+/g, ' ').slice(0, 200));
    } catch (err) {
      this.trace('play failed: ' + err.message);
      this.s = null;
      throw new Error(`The player wouldn't start it: ${err.message}`);
    }
    this.poll();
    return { ok: true };
  }

  // A track has played to its end: go on to the next one in the list, or tell the page it was the last.
  finished() {
    const n = this.queue.shift();
    if (!n) { this.send({ type: 'ended' }); return; }
    this.trace(`next track ${n.id}`);
    this.send({ type: 'advanced', id: n.id });
    this.load({ url: n.url, start: 0, duration: n.duration, title: n.title, artist: n.artist, album: n.album, id: n.id })
      .catch((err) => { this.trace('next failed: ' + err.message); this.send({ type: 'error', message: err.message }); });
  }

  clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  poll() {
    const token = this.s && this.s.token;
    const tick = async () => {
      if (!this.s || this.s.token !== token) return;
      let st = null;
      try { st = await this.status(); } catch (err) { this.trace('status failed: ' + err.message); }
      if (!this.s || this.s.token !== token) return;
      if (st) this.digest(st);
      if (this.s && this.s.token === token && !this.s.halt) this.timer = setTimeout(tick, 1000);
    };
    this.timer = setTimeout(tick, 700);
  }

  digest(st) {
    const s = this.s, now = Date.now();
    if (st.volume != null && st.volume !== this.level && !this.muted) { this.level = st.volume; this.send({ type: 'state', state: this.snapshot() }); }
    if (st.state !== s.state) { this.trace(`state ${s.state || '-'} -> ${st.state} (secs ${st.secs}, totlen ${st.totlen})`); s.state = st.state; }
    const playing = st.state === 'play' || st.state === 'stream';
    if (playing) {
      if (!s.seen) {
        s.seen = true; s.wall0 = now - s.start * 1000;
        if (s.start > 3 && !s.seeked) { s.seeked = true; this.req(`/Play?seek=${Math.floor(s.start)}`).then((r) => { this.trace('seek -> ' + r.replace(/\s+/g, ' ').slice(0, 120)); s.wall0 = Date.now() - s.start * 1000; }).catch((e) => this.trace('seek failed ' + e.message)); }
      }
      if (s.paused) { s.paused = false; if (s.pausedAt) { s.wall0 += now - s.pausedAt; s.pausedAt = null; } this.send({ type: 'state', state: this.snapshot() }); }
      s.playedOnce = true;
      // some players report 0 seconds the whole way through a stream, so only trust their clock when it is moving
      const t = st.secs != null && st.secs > 0 && st.totlen ? st.secs : (now - s.wall0) / 1000;
      s.time = t;
      if (!s.duration && st.totlen) s.duration = st.totlen;
      this.send({ type: 'time', time: t, duration: s.duration });
    } else if (st.state === 'pause') {
      if (!s.paused) { s.paused = true; s.pausedAt = now; this.send({ type: 'state', state: this.snapshot() }); }
      s.seen = true;
    } else if (st.state === 'connecting') {
      /* still starting */
    } else if (st.state === 'stop' || st.state === '') {
      if (s.seen && s.playedOnce) {
        const elapsed = s.time;
        const nearEnd = s.duration ? elapsed >= s.duration - 8 : true;
        this.trace(`stopped at ${elapsed.toFixed(1)}s of ${s.duration}s; ${nearEnd ? 'track ended' : 'stopped early'}`);
        this.clearTimer();
        if (nearEnd) { this.s = null; this.finished(); }
        else { s.halt = true; s.paused = true; s.pausedAt = now; this.send({ type: 'state', state: this.snapshot() }); }
      } else if (now - s.loadedAt > 12000) {
        this.trace('never started');
        this.clearTimer(); this.s = null;
        this.send({ type: 'error', message: "The player couldn't play this file." });
      }
    }
  }

  async pause() {
    if (this.isAp()) return this.apPause();
    if (!this.s) return;
    await this.req('/Pause').catch((e) => this.trace('pause failed ' + e.message));
    if (this.s && !this.s.paused) { this.s.paused = true; this.s.pausedAt = Date.now(); this.send({ type: 'state', state: this.snapshot() }); }
  }
  async resume() {
    if (this.isAp()) return this.apResume();
    const s = this.s;
    if (!s) return;
    try {
      await this.req('/Play');
      if (s.halt) { s.halt = false; this.poll(); }
      // some sources can't be resumed after a pause; if it hasn't picked up in a moment, start it again from where it was
      setTimeout(async () => {
        if (this.s !== s || s.paused === false && s.state !== 'stop') return;
        try {
          const st = await this.status();
          if (this.s === s && st.state !== 'play' && st.state !== 'stream') { this.trace('could not resume; reloading at ' + s.time.toFixed(1)); await this.load({ url: s.url, start: s.time, duration: s.duration }); }
        } catch { /* ignore */ }
      }, 2500);
    } catch (e) { this.trace('resume failed ' + e.message); }
  }
  async seek(t) {
    if (this.isAp()) return this.apSeek(t);
    const s = this.s;
    if (!s) return;
    s.time = t; s.wall0 = Date.now() - t * 1000; if (s.paused) s.pausedAt = Date.now();
    try {
      const r = await this.req(`/Play?seek=${Math.floor(t)}`);
      this.trace(`seek ${Math.floor(t)} -> ` + r.replace(/\s+/g, ' ').slice(0, 120));
      setTimeout(async () => {
        if (this.s !== s) return;
        try {
          const st = await this.status();
          if (this.s === s && st.state !== 'play' && st.state !== 'stream' && st.state !== 'pause') await this.load({ url: s.url, start: t, duration: s.duration });
        } catch { /* ignore */ }
      }, 2500);
    } catch (e) {
      this.trace('seek failed, reloading: ' + e.message);
      await this.load({ url: s.url, start: t, duration: s.duration });
    }
  }
  // value is the sound level the app asked for, 0-100 as a percentage of the volume curve (the app sends level squared).
  async setVolume(value) {
    if (this.isAp()) return this.apVolume(value);
    if (!this.target || !Number.isFinite(value)) return;
    const level = Math.max(0, Math.min(100, Math.round(Math.sqrt(Math.max(0, value) / 100) * 100)));
    if (this.level === -1) return; // fixed-volume players (an amplifier set to fixed output) don't take volume commands
    this.level = level; this.muted = false;
    await this.req(`/Volume?level=${level}`).catch((e) => this.trace('volume failed ' + e.message));
  }
  async setMute(on) {
    if (this.isAp()) return this.apMute(on);
    if (!this.target || this.level === -1) return;
    if (on && !this.muted) { this.muted = true; this.beforeMute = this.level; this.remember(); await this.req('/Volume?level=0').catch(() => {}); }
    else if (!on && this.muted) { this.muted = false; const back = this.beforeMute == null ? this.level : this.beforeMute; await this.req(`/Volume?level=${back}`).catch(() => {}); this.level = back; }
  }
  async stop(sendStop) {
    this.queue = [];
    if (this.isAp()) return this.apStop();
    this.clearTimer();
    const had = !!this.s;
    this.s = null; this.token = (this.token || 0) + 1;
    if (had && sendStop && this.target) await this.req('/Stop').catch(() => {});
  }
  // The app has gone back to playing on this computer.
  async release() {
    if (this.isAp()) await this.apLeave();
    else { if (this.muted) await this.setMute(false); await this.stop(true); }
    this.trace('released ' + (this.target && this.target.name));
    this.target = null;
    this.forget();
  }
  shutdown() { this.clearTimer(); this.ap.shutdown(); }

  /* ----- letting go of a BluOS speaker properly ----- */
  // While a BluOS speaker is ours, a small note says which one (and its volume before Mute), so that if the helper is
  // closed without letting go, the next start can tidy the speaker up for Roon and Spotify.
  get leftFile() { return path.join(this.data, 'cast-leftover.json'); }
  remember() {
    if (!this.target || this.isAp()) return;
    try { fs.writeFileSync(this.leftFile, JSON.stringify({ host: this.target.host, port: this.target.port, name: this.target.name, beforeMute: this.muted ? this.beforeMute : null })); } catch { /* read-only folder */ }
  }
  forget() { try { fs.unlinkSync(this.leftFile); } catch { /* nothing to remove */ } }
  // Called when the helper is closing: unmute, stop, and leave the speaker free. Never takes longer than a few seconds.
  async letGo() {
    if (!this.target) { this.forget(); return; }
    const name = this.target.name;
    try {
      await Promise.race([this.release(), sleep(3000)]);
      this.trace('let go of ' + name + ' on exit');
    } catch (e) { this.trace('letting go failed: ' + e.message); }
  }
  // At start: if last time ended without letting go, put the speaker back the way we found it. Only if it is still
  // playing what Player sent (an address on the Plex server) -- if Roon or Spotify has it now, it is left alone.
  async tidyLeftover() {
    let left = null;
    try { left = JSON.parse(fs.readFileSync(this.leftFile, 'utf8')); } catch { return; }
    this.forget();
    if (!left || !isPrivateHost(left.host)) return;
    const port = left.port || 11000;
    try {
      const xml = await get(left.host, port, '/Status', 4000);
      const url = tag(xml, 'streamUrl') || '';
      const ours = !!(this.plex && url && url.includes(new URL(this.plex.origin).host)) || (this.origin && url.startsWith(this.origin));
      if (left.beforeMute != null && Number(tag(xml, 'volume')) === 0) await get(left.host, port, `/Volume?level=${Number(left.beforeMute) || 0}`, 4000);
      if (ours) await get(left.host, port, '/Stop', 4000);
      this.trace(`tidied ${left.name || left.host} left over from last time (${ours ? 'stopped' : 'not ours any more'}${left.beforeMute != null ? ', volume put back' : ''})`);
    } catch (e) { this.trace(`couldn't tidy ${left.name || left.host}: ${e.message}`); }
  }

  /* ---------- AirPlay speakers (through the Python helper) ---------- */
  isAp() { return !!(this.target && this.target.kind === 'airplay'); }

  async apPair(id, step, pin) {
    const d = this.apDevices.get(id);
    if (!d) throw new Error('That speaker is not in the list any more. Look for players again.');
    const r = await this.ap.call(step === 'begin' ? 'pair_begin' : 'pair_finish', { dev: d.dev, pin }, 60000);
    if (!r.ok) throw new Error(r.error || 'Pairing failed.');
    if (step !== 'begin') d.paired = true;
    return r;
  }

  async apSelect(id) {
    const d = this.apDevices.get(id);
    if (!d) throw new Error('That speaker is not in the list any more. Look for players again.');
    if (this.isAp()) await this.apLeave(); else if (this.target && (this.s || this.muted)) { if (this.muted) await this.setMute(false); await this.stop(true); }
    const r = await this.ap.call('select', { dev: d.dev }, 25000);
    if (r.code === 'needs_pairing') return { ok: false, code: 'needs_pairing', error: r.error, name: d.name };
    if (!r.ok) throw new Error(`Couldn't reach that speaker: ${r.error}`);
    this.target = { kind: 'airplay', id, name: d.name };
    this.muted = false; this.beforeMute = null;
    this.level = typeof r.volume === 'number' && r.volume >= 0 ? Math.round(r.volume) : -1;
    this.trace(`selected AirPlay ${d.name} volume ${this.level}`);
    this.send({ type: 'state', state: this.snapshot() });
    return { ok: true, name: d.name, volume: this.level };
  }

  apUrl(url, start) {
    const u = new URL(this.absolute(url));
    // Plex files are sent as they are for now (no conversion for AirPlay yet).
    if (this.plex && String(url).startsWith('/plex/')) { if (start >= 1) u.searchParams.set('offset', String(Math.floor(start))); return u.toString(); }
    // the speaker can only take 16-bit/44.1 kHz, and the helper can't decode ALAC, so Navidrome converts to FLAC (or keeps MP3 if that's what was asked for)
    if (u.searchParams.get('format') !== 'mp3') u.searchParams.set('format', 'flac');
    u.searchParams.delete('maxBitRate');
    u.searchParams.delete('timeOffset');
    if (start >= 1) u.searchParams.set('timeOffset', String(Math.floor(start)));
    return u.toString();
  }

  async apLoad(b) {
    const start = Number(b.start) || 0;
    const s = { ap: true, id: b.id, src: b.url, duration: Number(b.duration) || 0, start, time: start, paused: false, flowAt: null, bt: null, loadedAt: Date.now(), meta: { title: b.title || '', artist: b.artist || '', album: b.album || '' }, token: (this.token = (this.token || 0) + 1) };
    this.s = s;
    await this.apStart(s, start);
    return { ok: true };
  }

  async apStart(s, start) {
    this.clearTimer();
    s.start = start; s.time = start; s.flowAt = null; s.bt = null; s.paused = false; s.loadedAt = Date.now();
    const url = this.apUrl(s.src, start);
    this.trace(`airplay load ${this.masked(url)} start=${start}`);
    const r = await this.ap.call('play', { url, title: s.meta.title, artist: s.meta.artist, album: s.meta.album, duration: s.duration }, 20000);
    if (this.s !== s) return;
    if (!r.ok) { this.s = null; throw new Error(`The speaker wouldn't start it: ${r.error}`); }
    s.bt = r.token;
    const token = s.token;
    this.timer = setTimeout(() => {
      if (this.s === s && s.token === token && !s.flowAt) { this.trace('airplay never started'); this.s = null; this.ap.call('stop').catch(() => {}); this.send({ type: 'error', message: "The speaker couldn't play this file." }); }
    }, 20000);
  }

  // the speaker plays about 2 seconds behind what's sent; show where the music really is
  static get LAG() { return 2; }

  onAp(ev) {
    const s = this.s;
    if (ev.event === 'bridge_exit') {
      if (this.isAp()) { this.trace('airplay helper stopped'); if (s) { this.s = null; this.clearTimer(); this.send({ type: 'error', message: 'The AirPlay helper stopped unexpectedly.' }); } }
      return;
    }
    if (!s || !s.ap) return;
    if (s.bt != null && ev.token !== s.bt) return;
    if (ev.event === 'flowing') {
      s.flowAt = Date.now();
      this.clearTimer();
      this.trace('airplay audio flowing');
      const tick = () => {
        if (this.s !== s || s.paused) return;
        const t = Math.max(s.start, s.start + (Date.now() - s.flowAt) / 1000 - Cast.LAG);
        s.time = t;
        this.send({ type: 'time', time: t, duration: s.duration });
        this.timer = setTimeout(tick, 500);
      };
      tick();
    } else if (ev.event === 'ended') {
      this.trace(`airplay stream ended at ${s.time.toFixed(1)}s of ${s.duration}s`);
      this.clearTimer();
      setTimeout(() => { if (this.s === s) { this.s = null; this.finished(); } }, Cast.LAG * 1000);
    } else if (ev.event === 'error') {
      this.trace('airplay error ' + ev.message);
      this.clearTimer(); this.s = null;
      this.send({ type: 'error', message: "The speaker couldn't play this track." });
    }
  }

  async apPause() {
    const s = this.s;
    if (!s || s.paused) return;
    s.paused = true; this.clearTimer();
    await this.ap.call('stop').catch(() => {});
    this.send({ type: 'state', state: this.snapshot() });
  }
  async apResume() {
    const s = this.s;
    if (!s || !s.paused) return;
    await this.apStart(s, s.time);
    this.send({ type: 'state', state: this.snapshot() });
  }
  async apSeek(t) {
    const s = this.s;
    if (!s) return;
    if (s.paused) { s.time = t; s.start = t; this.send({ type: 'time', time: t, duration: s.duration }); return; }
    await this.apStart(s, t);
  }
  async apVolume(value) {
    if (!Number.isFinite(value) || this.level === -1) return;
    const level = Math.max(0, Math.min(100, Math.round(Math.sqrt(Math.max(0, value) / 100) * 100)));
    this.level = level; this.muted = false;
    await this.ap.call('volume', { level }).catch((e) => this.trace('airplay volume failed ' + e.message));
  }
  async apMute(on) {
    if (this.level === -1) return;
    if (on && !this.muted) { this.muted = true; this.beforeMute = this.level; await this.ap.call('volume', { level: 0 }).catch(() => {}); }
    else if (!on && this.muted) { this.muted = false; const back = this.beforeMute == null ? this.level : this.beforeMute; await this.ap.call('volume', { level: back }).catch(() => {}); this.level = back; }
  }
  async apStop() {
    this.queue = [];
    this.clearTimer(); this.s = null; this.token = (this.token || 0) + 1;
    await this.ap.call('stop').catch(() => {});
  }
  async apLeave() {
    if (this.muted) await this.apMute(false);
    await this.apStop();
    await this.ap.call('release').catch(() => {});
    this.target = null;
  }
}

module.exports = { Cast, parseDns, mdnsQuery, isPrivateHost };
