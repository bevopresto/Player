// The exclusive-mode engine.
//
// Browsers can't take exclusive control of a sound device, so for that job the helper
// runs mpv (a free, very good player) in the background and tells it what to play.
// This file starts mpv, talks to it, and relays what it reports back to the app.
//
// mpv is only started when you switch the app to "Exclusive (mpv)".

const { spawn, spawnSync } = require('child_process');
const EventEmitter = require('events');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';

function runs(cmd) {
  try {
    const r = spawnSync(cmd, ['--version'], { timeout: 4000, windowsHide: true });
    return !r.error && r.status === 0;
  } catch { return false; }
}

// Finds mpv: config.json "mpvPath", then an "mpv" folder next to the app, then the usual places.
function findMpv(root, configured) {
  const exe = WIN ? 'mpv.exe' : 'mpv';
  const env = process.env;
  const list = [];
  if (configured) list.push(configured, path.join(configured, exe));
  list.push(path.join(root, 'mpv', exe), path.join(root, exe));
  if (WIN) {
    list.push(
      'C:\\Program Files\\mpv\\mpv.exe',
      'C:\\Program Files (x86)\\mpv\\mpv.exe',
      'C:\\mpv\\mpv.exe',
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'mpv.exe'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'mpv', 'mpv.exe'),
      env.USERPROFILE && path.join(env.USERPROFILE, 'scoop', 'shims', 'mpv.exe'),
      env.ProgramData && path.join(env.ProgramData, 'chocolatey', 'bin', 'mpv.exe'),
    );
  }
  if (process.platform === 'darwin') {
    // Homebrew (Apple-chip and Intel Macs) and the mpv app from mpv.io
    list.push('/opt/homebrew/bin/mpv', '/usr/local/bin/mpv', '/Applications/mpv.app/Contents/MacOS/mpv');
  }
  for (const p of list) {
    if (!p) continue;
    try { if (fs.statSync(p).isFile() && runs(p)) return p; } catch { /* keep looking */ }
  }
  return runs(exe) ? exe : null; // on the PATH
}

class Engine extends EventEmitter {
  constructor({ root, data, port, mpvPath }) {
    super();
    this.root = root;
    this.data = data || root;
    this.port = port;
    this.configured = mpvPath || '';
    this.mpvPath = undefined;      // undefined = not looked for yet, null = not found
    this.proc = null;
    this.sock = null;
    this.starting = null;
    this.reqId = 100;
    this.pending = new Map();
    this.buf = '';
    this.pendingSeek = 0;
    this.hadFile = false;
    this.traceFile = path.join(this.data, 'engine-trace.txt');
    this.traceBytes = 0;
    this.errored = false;
    this.stopping = false;
    this.lastTimeEmit = 0;
    this.pushTimer = null;
    this.s = {
      running: false, ao: '', device: 'auto', devices: [], exclusive: true,
      paused: true, time: 0, duration: 0, volume: 100, mute: false, idle: true,
      audio: null, out: null, error: '', log: [],
    };
  }

  available() {
    if (this.mpvPath === undefined) this.mpvPath = findMpv(this.root, this.configured);
    return !!this.mpvPath;
  }

  snapshot() {
    return Object.assign({ available: this.available(), mpvPath: this.mpvPath || '' }, this.s);
  }

  /* ----- talking to mpv ----- */
  send(command) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error('mpv is not running'));
      const id = ++this.reqId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('mpv did not answer')); }, 8000);
      this.pending.set(id, { resolve, reject, timer });
      this.sock.write(JSON.stringify({ command, request_id: id }) + '\n');
    });
  }

  // A plain diary of what the engine is doing, with clock times, saved to engine-trace.txt in the app folder.
  // It is rewritten each time the app starts and stops growing at about 2 MB.
  trace(msg) {
    if (this.traceBytes > 2e6) return;
    const d = new Date(), p = (n, w = 2) => String(n).padStart(w, '0');
    const line = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}  ${msg}\n`;
    this.traceBytes += line.length;
    fs.appendFile(this.traceFile, line, () => {});
  }

  onLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.request_id && this.pending.has(m.request_id)) {
      const p = this.pending.get(m.request_id);
      this.pending.delete(m.request_id);
      clearTimeout(p.timer);
      return m.error === 'success' ? p.resolve(m.data) : p.reject(new Error(m.error));
    }
    if (m.event === 'log-message') { // problems mpv reports about the sound device
      const t = String(m.text || '').trim();
      if (t && /^(ao|wasapi|ad|audio)/i.test(m.prefix || '')) {
        this.s.log.push(`${m.prefix}: ${t}`.slice(0, 160));
        if (this.s.log.length > 6) this.s.log.shift();
        this.push();
      }
      return;
    }
    if (m.event === 'property-change') {
      if (['pause', 'idle-active', 'core-idle', 'paused-for-cache', 'playlist-pos', 'audio-device', 'current-ao'].includes(m.name)) this.trace(`mpv ${m.name} = ${JSON.stringify(m.data)}`);
      return this.onProp(m.name, m.data);
    }
    if (m.event === 'end-file') this.trace(`mpv end-file reason=${m.reason}${m.file_error ? ' error=' + m.file_error : ''}`);
    if (m.event === 'file-loaded') {
      this.trace('mpv file-loaded');
      this.hadFile = true;
      if (this.pendingSeek > 0) { const t = this.pendingSeek; this.pendingSeek = 0; this.send(['seek', t, 'absolute+exact']).catch(() => {}); }
    }
    if (m.event === 'end-file' && m.reason === 'error') {
      this.errored = true;
      this.emit('event', { type: 'error', message: m.file_error || 'mpv could not play this file' });
    }
  }

  onProp(name, v) {
    const s = this.s;
    switch (name) {
      case 'time-pos': s.time = v || 0; return this.pushTime();
      case 'duration': s.duration = v || 0; break;
      case 'pause': s.paused = !!v; break;
      case 'volume': s.volume = v == null ? 100 : v; break;
      case 'mute': s.mute = !!v; break;
      case 'audio-params': s.audio = v || null; break;
      case 'audio-out-params': s.out = v || null; break;
      case 'current-ao': s.ao = v || ''; break;
      case 'audio-device': s.device = v || 'auto'; break;
      case 'audio-exclusive': s.exclusive = v === true || v === 'yes'; break;
      case 'audio-device-list': s.devices = (v || []).filter((d) => d.name !== 'auto'); break;
      case 'playlist-pos':
        if (v === 1) { // gapless hand-over to the next track: drop the one that just finished
          this.emit('event', { type: 'advanced' });
          this.send(['playlist-remove', 0]).catch(() => {});
        }
        return;
      case 'idle-active':
        s.idle = !!v;
        if (v && this.hadFile && !this.stopping) {
          this.hadFile = false;
          if (this.errored) this.errored = false;
          else this.emit('event', { type: 'ended' });
        }
        this.stopping = false;
        break;
      default: return;
    }
    this.push();
  }

  pushTime() {
    const now = Date.now();
    if (now - this.lastTimeEmit < 250) return;
    this.lastTimeEmit = now;
    this.emit('event', { type: 'time', time: this.s.time, duration: this.s.duration });
  }

  push() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.emit('event', { type: 'state', state: this.snapshot() }), 30);
  }

  /* ----- starting and stopping ----- */
  ensure() {
    if (this.s.running) return Promise.resolve();
    if (this.starting) return this.starting;
    if (!this.available()) {
      this.s.error = 'mpv was not found';
      return Promise.reject(new Error(this.s.error));
    }
    this.starting = this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  async start() {
    const ipc = WIN ? `\\\\.\\pipe\\player-mpv-${process.pid}` : path.join(os.tmpdir(), `player-mpv-${process.pid}.sock`);
    if (!WIN) { try { fs.unlinkSync(ipc); } catch { /* none */ } }
    const ao = process.env.MPV_AO || (WIN ? 'wasapi' : '');
    const args = [
      '--idle=yes', '--ytdl=no', '--no-video', '--no-terminal', '--no-config', '--force-window=no', '--audio-display=no',
      `--input-ipc-server=${ipc}`, '--gapless-audio=yes', '--prefetch-playlist=yes', '--replaygain=no',
      '--volume-max=100', '--volume=100', '--keep-open=no', '--audio-pitch-correction=no',
      '--audio-client-name=Player', '--network-timeout=20', '--cache=yes', '--demuxer-max-bytes=64MiB',
      `--audio-exclusive=${this.s.exclusive ? 'yes' : 'no'}`,
    ];
    if (ao) args.push(`--ao=${ao}`);
    args.push(`--log-file=${path.join(this.data, 'mpv-log.txt')}`, '--msg-level=all=warn,ao=v,wasapi=v');
    if (process.env.MPV_ARGS) args.push(...process.env.MPV_ARGS.split(' ').filter(Boolean));

    this.s.error = '';
    try { fs.writeFileSync(this.traceFile, ''); this.traceBytes = 0; } catch { /* not important */ }
    this.trace('mpv starting');
    const proc = spawn(this.mpvPath, args, { stdio: 'ignore', windowsHide: true });
    this.proc = proc;
    let early = '';
    proc.on('error', (e) => { early = e.message; });
    proc.on('exit', (code) => {
      this.trace(`mpv exited (code ${code})`); clearInterval(this.beat);
      this.proc = null; this.sock = null;
      this.s.running = false; this.s.idle = true; this.s.paused = true;
      if (code) this.s.error = `mpv stopped (code ${code})`;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('mpv stopped')); }
      this.pending.clear();
      this.emit('event', { type: 'state', state: this.snapshot() });
    });

    // mpv takes a moment to open its control channel.
    let sock = null;
    for (let i = 0; i < 60 && !sock; i++) {
      if (early || !this.proc) break;
      sock = await new Promise((res) => { const c = net.connect(ipc); c.once('connect', () => res(c)); c.once('error', () => { c.destroy(); res(null); }); });
      if (!sock) await new Promise((r) => setTimeout(r, 100));
    }
    if (!sock) {
      this.s.error = early || 'mpv started but did not respond';
      try { proc.kill(); } catch { /* gone */ }
      throw new Error(this.s.error);
    }
    this.sock = sock;
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) { const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); if (line) this.onLine(line); }
    });
    sock.on('error', () => {});
    this.s.running = true;
    let n = 1;
    for (const name of ['core-idle', 'paused-for-cache', 'time-pos', 'duration', 'pause', 'volume', 'mute', 'audio-params', 'audio-out-params', 'current-ao', 'audio-device', 'audio-device-list', 'audio-exclusive', 'playlist-pos', 'idle-active']) {
      await this.send(['observe_property', n++, name]).catch(() => {});
    }
    await this.send(['request_log_messages', 'warn']).catch(() => {});
    // every 5 seconds while something is playing, note where mpv thinks it is
    clearInterval(this.beat);
    this.beat = setInterval(async () => {
      if (this.s.idle || this.s.paused) return;
      const g = (n) => this.send(['get_property', n]).catch(() => '?');
      const [pos, coreIdle, cache, ao] = await Promise.all([g('time-pos'), g('core-idle'), g('paused-for-cache'), g('current-ao')]);
      this.trace(`beat  pos=${typeof pos === 'number' ? pos.toFixed(1) : pos}s core-idle=${coreIdle} cache-wait=${cache} ao=${ao}`);
    }, 5000);
    this.push();
  }

  shutdown() {
    try { if (this.proc) this.proc.kill(); } catch { /* gone */ }
  }

  /* ----- what the app can ask for ----- */
  abs(u) {
    // Only music from this helper's own /plex/ (or /rest/) route is allowed: never a file path or an outside address.
    if (typeof u !== 'string' || !(u.startsWith('/plex/') || u.startsWith('/rest/')) || u.includes('\n')) throw new Error('That address is not allowed');
    return `http://127.0.0.1:${this.port}${u}`;
  }

  async cmd(body) {
    await this.ensure();
    const b = body || {};
    this.trace(`app asked: ${b.cmd}${b.value !== undefined ? ' ' + b.value : ''}`);
    switch (b.cmd) {
      case 'load':
        this.errored = false; this.stopping = false;
        if (this.hadFile) { // close the sound device fully so the next track opens it fresh (as a mode switch does)
          this.hadFile = false; this.stopping = true;
          await this.send(['stop']).catch(() => {});
          await new Promise((r) => setTimeout(r, 200));
        }
        this.pendingSeek = Number(b.start) > 0 ? Number(b.start) : 0;
        await this.send(['set_property', 'audio-samplerate', Math.max(0, Number(b.rate) || 0)]);
        await this.send(['loadfile', this.abs(b.url), 'replace']);
        await this.send(['set_property', 'pause', false]);
        return;
      case 'next':
        await this.send(['playlist-clear']);
        if (b.url) await this.send(['loadfile', this.abs(b.url), 'append']);
        return;
      case 'pause': return void await this.send(['set_property', 'pause', !!b.value]);
      case 'seek': return void await this.send(['seek', Math.max(0, Number(b.time) || 0), 'absolute+exact']);
      case 'volume': return void await this.send(['set_property', 'volume', Math.min(100, Math.max(0, Number(b.value) || 0))]);
      case 'mute': return void await this.send(['set_property', 'mute', !!b.value]);
      case 'stop': this.stopping = true; this.hadFile = false; return void await this.send(['stop']);
      case 'device': return void await this.send(['set_property', 'audio-device', String(b.name || 'auto')]);
      case 'exclusive':
        this.s.exclusive = !!b.value;
        await this.send(['set_property', 'audio-exclusive', b.value ? 'yes' : 'no']);
        // an output that is already open keeps its old mode until it is reopened
        if (this.hadFile) await this.send(['ao-reload']).catch(() => {});
        return;
      default: throw new Error('Unknown command');
    }
  }
}

module.exports = { Engine };
