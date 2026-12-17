'use strict';
/* Sends a film's sound to a BluOS player (such as a Powernode) while mpv shows the picture.

   How it works, in plain words:
   - ffmpeg (a free tool) pulls the sound out of the film file and turns it into a stream.
   - A tiny web address on this computer hands that stream to the player. Only that one player may ask for it, and
     only with a secret in the address. It closes when the film ends.
   - The player is told to play that address. mpv waits (paused) until the player has really started, then carries on.
   - Pause, resume and skipping are copied across so the two stay together. */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const path = require('path');

const WIN = process.platform === 'win32';

function get(host, port, p, ms = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: p, timeout: ms }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; if (b.length > 200000) req.destroy(); });
      res.on('end', () => resolve(b));
    });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
  });
}

// Which of this computer's addresses the player can reach us on.
function localAddressFor(host) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.once('error', (e) => { try { s.close(); } catch { /* gone */ } reject(e); });
    s.connect(9, host, () => { const a = s.address().address; s.close(); resolve(a); });
  });
}

class FilmNode {
  constructor({ root, config, trace }) {
    this.root = root;
    this.config = config || {};
    this.trace = trace || (() => {});
    this.reset();
  }

  reset() {
    this.host = ''; this.port = 11000;
    this.server = null; this.secret = ''; this.src = null; this.ff = null; this.gen = 0; this.startAt = 0; this.asked = false;
  }

  ffmpegPath() {
    const c = this.config.ffmpegPath ? [String(this.config.ffmpegPath)] : [];
    const exe = WIN ? 'ffmpeg.exe' : 'ffmpeg';
    const list = [...c, ...(process.env.FFMPEG_PATH ? [process.env.FFMPEG_PATH] : []), path.join(this.root, 'ffmpeg', exe), path.join(this.root, exe), 'ffmpeg'];
    for (const p of list) {
      try { if (spawnSync(p, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 8000 }).status === 0) return p; } catch { /* next */ }
    }
    return null;
  }

  // `src` = { url (the film file, token included), aid (1 = first sound track) }
  async begin({ host, port, src, start, boost }) {
    this.boost = !!boost;
    const ff = this.ffmpegPath();
    if (!ff) throw new Error('ffmpeg is needed to send film sound to a speaker. Double-click setup-ffmpeg.bat once, then try again.');
    this.ffmpeg = ff;
    this.host = host; this.port = port || 11000; this.src = src;
    this.secret = crypto.randomBytes(12).toString('hex');
    const mp3 = String(this.config.videoNodeCodec || 'mp3') !== 'flac';
    this.mime = mp3 ? 'audio/mpeg' : 'audio/flac';
    this.ext = mp3 ? 'mp3' : 'flac';
    await new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.serve(req, res));
      this.server.once('error', reject);
      this.server.listen(0, '0.0.0.0', resolve);
    });
    this.me = await localAddressFor(this.host).catch(() => '');
    if (!this.me) throw new Error('Could not work out this computer\'s address on your network.');
    await this.play(start);
  }

  serve(req, res) {
    const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const m = String(req.url || '').match(/^\/film\/([0-9a-f]+)\/(\d+)\.(mp3|flac)$/);
    if (!m || m[1] !== this.secret || remote !== this.host) {
      this.trace(`refused a request for the film sound from ${remote}`);
      res.writeHead(403); return res.end();
    }
    if (Number(m[2]) !== this.gen) { res.writeHead(410); return res.end(); }  // an older request, after a skip
    this.asked = true;
    this.stopFf();
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
    if (this.startAt > 0) args.push('-ss', String(this.startAt));
    args.push('-i', this.src.url, '-map', `0:a:${Math.max(0, (this.src.aid || 1) - 1)}`, '-vn', '-sn', '-dn');
    // Dialogue boost: fold the surround sound down to stereo with the centre speaker (where voices live) turned up
    // about 4 dB against everything else, then a gentle limiter so nothing clips.
    if (this.boost) args.push('-af', 'aformat=channel_layouts=5.1,pan=stereo|FL<FL+1.1*FC+0.7*SL+0.15*LFE|FR<FR+1.1*FC+0.7*SR+0.15*LFE,volume=1.6,alimiter=limit=0.97', '-ac', '2');
    else args.push('-ac', '2');
    if (this.ext === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', '320k', '-f', 'mp3', 'pipe:1');
    else args.push('-c:a', 'flac', '-compression_level', '0', '-f', 'flac', 'pipe:1');
    this.trace(`speaker asked for the film sound; ffmpeg from ${this.startAt.toFixed(1)}s`);
    const p = spawn(this.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.ff = p;
    p.stderr.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) this.trace('ffmpeg: ' + l.replace(/X-Plex-Token=[^&\s]*/g, 'X-Plex-Token=…').slice(0, 300)); });
    p.on('error', (e) => this.trace('ffmpeg could not start: ' + e.message));
    res.writeHead(200, { 'Content-Type': this.mime, 'Cache-Control': 'no-cache', 'icy-name': 'Player film sound' });
    // The speaker can hang up at any moment (a skip, a stop). Never let that crash the helper.
    res.on('error', () => {});
    req.socket.on('error', () => {});
    p.stdout.on('error', () => {});
    p.stdout.pipe(res);   // ends the response by itself when ffmpeg finishes
    res.on('close', () => { try { p.stdout.unpipe(res); } catch { /* gone */ } if (this.ff === p) this.stopFf(); else { try { p.kill(); } catch { /* gone */ } } });
  }

  stopFf() { if (this.ff) { try { this.ff.kill(); } catch { /* gone */ } this.ff = null; } }

  // Tells the speaker to start (or restart) at `start` seconds into the film.
  async play(start) {
    this.gen++; this.asked = false; this.startAt = Math.max(0, Number(start) || 0);
    const url = `http://${this.me}:${this.server.address().port}/film/${this.secret}/${this.gen}.${this.ext}`;
    const r = await get(this.host, this.port, `/Play?url=${encodeURIComponent(url)}`, 6000);
    this.trace('speaker play -> ' + r.replace(/\s+/g, ' ').slice(0, 160));
  }

  async state() {
    try { const x = await get(this.host, this.port, '/Status', 3000); const m = x.match(/<state>([^<]*)<\/state>/i); return m ? m[1].toLowerCase() : ''; } catch { return ''; }
  }

  // Waits until the speaker is really playing (it fills a buffer first). Resolves true/false.
  async waitPlaying(ms = 30000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // only trust "playing" once the speaker has actually asked us for the sound (it may have been playing something else)
      if (this.asked) { const s = await this.state(); if (s === 'play' || s === 'stream') return true; }
      await new Promise((r) => setTimeout(r, 400));
    }
    return false;
  }

  // The speaker's own report, for the diary: its state and how many seconds it says it has played.
  async info() {
    try {
      const x = await get(this.host, this.port, '/Status', 3000);
      const g = (t) => { const m = x.match(new RegExp(`<${t}>([^<]*)</${t}>`, 'i')); return m ? m[1] : ''; };
      return { state: g('state').toLowerCase(), secs: g('secs'), len: g('totlen') };
    } catch { return { state: '', secs: '', len: '' }; }
  }

  async pause() { try { await get(this.host, this.port, '/Pause', 3000); } catch { /* ignore */ } }
  async resume() { try { await get(this.host, this.port, '/Play', 3000); } catch { /* ignore */ } }

  async end() {
    const host = this.host, port = this.port;
    this.stopFf();
    if (this.server) { try { this.server.close(); this.server.closeAllConnections && this.server.closeAllConnections(); } catch { /* gone */ } }
    if (host) { try { await get(host, port, '/Stop', 3000); } catch { /* ignore */ } }
    this.reset();
  }
  get active() { return !!this.server; }
}

module.exports = { FilmNode };
