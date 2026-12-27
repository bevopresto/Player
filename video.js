// Video playback through mpv.
//
// For films we let mpv open its own full-screen window (it is much better at smooth 4K than a browser) and this
// file just starts it, keeps an eye on it, and writes a plain-English diary (video-trace.txt) so we can see whether
// frames were dropped and whether the sound went out as untouched TrueHD / DTS-HD.

const { spawn } = require('child_process');
const net = require('net');
const { FilmNode } = require('./filmnode');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';

// What we ask mpv about once a second while a film plays.
const PROPS = [
  'time-pos', 'duration', 'pause', 'paused-for-cache', 'hwdec-current', 'current-vo', 'video-sync',
  'container-fps', 'estimated-vf-fps', 'display-fps', 'estimated-display-fps',
  'frame-drop-count', 'decoder-frame-drop-count', 'vo-delayed-frame-count', 'mistimed-frame-count',
  'video-params', 'audio-codec-name', 'audio-params', 'audio-out-params', 'current-ao', 'audio-device',
  'cache-speed', 'demuxer-cache-duration', 'audio-delay',
];

class VideoPlayer {
  constructor({ root, data, engine, plexOrigin, token, config, clientId, getCast }) {
    this.getCast = getCast || (() => null);
    this.clientId = clientId || '';
    this.root = root;
    this.data = data || root;
    this.engine = engine;
    this.plexOrigin = plexOrigin;
    this.token = token;
    this.config = config || {};
    this.node = new FilmNode({ root, config: this.config, trace: (l) => this.trace(l) });
    this.nodeTimer = null;
    this.proc = null;
    this.sock = null;
    this.buf = '';
    this.reqId = 0;
    this.pending = new Map();
    this.timer = null;
    this.job = null;           // what is playing now
    this.live = null;          // latest numbers from mpv
    this.report = null;        // summary of the last film
    this.error = '';
    this.display = null;       // the screen-switcher program, while it is holding a new refresh rate
    this.displayInfo = '';     // what it did, in plain words
    this.starting = false;
    this.traceFile = path.join(this.data, 'video-trace.txt');
    this.lastTraceAt = 0;
  }

  trace(msg) {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    try { fs.appendFileSync(this.traceFile, `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}  ${msg}\n`); } catch { /* the diary is a nicety */ }
  }

  status() {
    return {
      available: this.engine.available(),
      mpvPath: this.engine.mpvPath || '',
      playing: !!this.proc,
      starting: !!this.starting,
      title: this.job ? this.job.title : '',
      mode: this.job ? this.job.mode : '',
      live: this.live,
      ontop: this.proc ? (this.ontop != null ? !!this.ontop : !!(this.job && this.job.win === 'corner')) : false,
      lag: this.proc ? (this.lagNow ?? null) : null,
      sound: this.proc && this.job ? this.job.sound : '',
      report: this.report,
      display: this.displayInfo || '',
      error: this.error,
    };
  }

  // The sound outputs mpv can use, as [{ id, name }]. Remembered for half a minute.
  devices() {
    if (this.devCache && Date.now() - this.devCache.at < 30000) return Promise.resolve(this.devCache.list);
    return new Promise((resolve) => {
      if (!this.engine.available()) return resolve([]);
      let out = '';
      let p;
      try { p = spawn(this.engine.mpvPath, ['--no-config', '--audio-device=help'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { return resolve([]); }
      const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 8000);
      p.stdout.on('data', (d) => { out += d; });
      p.on('error', () => { clearTimeout(t); resolve([]); });
      p.on('close', () => {
        clearTimeout(t);
        const list = [];
        for (const line of out.split(/\r?\n/)) {
          const m = line.match(/^\s*'([^']+)'\s+\((.*)\)\s*$/);
          if (m && m[1] !== 'auto') list.push({ id: m[1], name: m[2] });
        }
        this.devCache = { at: Date.now(), list };
        resolve(list);
      });
    });
  }

  /* ----- the sound lag for each speaker is remembered in sound-delays.json ----- */
  delays() {
    try { return JSON.parse(fs.readFileSync(path.join(this.data, 'sound-delays.json'), 'utf8')) || {}; } catch { return {}; }
  }
  // Called every second with mpv's current sound delay; if it was changed on screen, remember it for this speaker.
  noteLag(val) {
    const j = this.job;
    if (!j || !j.sound || typeof val !== 'number') return;
    const v = Math.round(val * 100) / 100;
    this.lagNow = v;
    if (Math.abs(v - (j.audioDelay || 0)) < 0.005) return;
    j.audioDelay = v;
    const all = this.delays(); all[j.sound] = v;
    try { fs.writeFileSync(path.join(this.data, 'sound-delays.json'), JSON.stringify(all, null, 1)); } catch { /* fine */ }
    this.trace(`sound lag for ${j.sound} is now ${v}s`);
  }

  // Small remote control for the film window: pause/play, skip by seconds, keep on top, close.
  async control(action, n) {
    if (!this.sock) return;
    if (action === 'pause') await this.send(['cycle', 'pause']);
    else if (action === 'seek') await this.send(['seek', Math.max(-600, Math.min(600, Number(n) || 0)), 'relative']);
    else if (action === 'ontop') {
      const on = !(await this.send(['get_property', 'ontop']));
      await this.send(['set_property', 'ontop', on]);
      this.ontop = on;
    }
  }

  // Changes the sound delay while a film is playing.
  async setDelay(sec) {
    const s = Math.max(-5, Math.min(15, Number(sec) || 0));
    if (!this.sock) return;
    await this.send(['set_property', 'audio-delay', s]);
  }

  send(command) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error('mpv is not running'));
      const id = ++this.reqId;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('no answer')); }, 3000);
      this.pending.set(id, { resolve, reject, t });
      this.sock.write(JSON.stringify({ command, request_id: id }) + '\n');
    });
  }

  buildArgs(job, ipc) {
    const c = this.config;
    // Untouched HD sound works on the PC's own outputs (the usual one, or another such as an amplifier on HDMI);
    // network speakers and virtual outputs (AirPlay and the like) only take ordinary decoded sound.
    const virtualOut = /airplay|airfoil|airparrot|virtual|cable|voicemeeter|bluetooth|hands-free|steam streaming/i.test(String(job.audioDeviceName || job.audioDevice || ''));
    const passthrough = job.mode === 'passthrough' && !job.node && !(job.audioDevice && virtualOut);
    const args = [
      '--no-config', '--ytdl=no', '--no-terminal', ...(job.win === 'corner' ? ['--ontop', '--autofit=30%x30%', '--geometry=99%:93%'] : job.win === 'window' ? ['--autofit=75%x75%'] : ['--fullscreen']), '--force-window=immediate',
      '--keep-open=no', '--save-position-on-quit=no', '--osd-level=1',
      `--title=${job.title}`,
      // Picture: the modern renderer, hardware decoding, and (when a film can't be locked to the screen) smooth frame timing.
      ...(WIN ? ['--vo=gpu-next', '--gpu-api=d3d11', '--gpu-context=d3d11', '--d3d11-flip=yes']
        : MAC ? ['--vo=gpu-next'] : ['--vo=gpu-next']),
      `--hwdec=${c.videoHwdec || (WIN ? 'd3d11va,d3d11va-copy' : MAC ? 'videotoolbox,videotoolbox-copy' : 'auto-safe')}`,
      '--video-sync=display-resample', '--interpolation=yes', '--tscale=oversample',
      '--target-colorspace-hint=yes',
      // A 60 Mbps film needs a roomy buffer.
      '--cache=yes', '--demuxer-max-bytes=512MiB', '--demuxer-max-back-bytes=64MiB', '--demuxer-readahead-secs=120',
      '--network-timeout=30', '--alang=eng',
      // Sound: on Windows, wasapi in exclusive mode, so Windows leaves it alone. On a Mac, the Mac's own sound
      // (shared, so other apps' sound and the volume keys still work; exclusive only for untouched HD sound).
      ...(WIN ? ['--ao=wasapi', '--audio-exclusive=yes', '--audio-client-name=Player']
        : MAC ? ['--ao=coreaudio', `--audio-exclusive=${passthrough ? 'yes' : 'no'}`] : []),
      `--http-header-fields=X-Plex-Token: ${this.token()}`,
      `--input-ipc-server=${ipc}`,
      `--log-file=${path.join(this.data, 'video-mpv-log.txt')}`,
      '--msg-level=all=warn,cplayer=info,vo=v,ao=v,wasapi=v,ad=info,vd=info',
    ];
    // The live diagnostics panel drawn over the film (diag.lua). "d" in the film window cycles it.
    const diagFile = path.join(this.root, 'diag.lua');
    const diag = ['full', 'compact', 'off'].includes(job.diag) ? job.diag : (['full', 'compact', 'off'].includes(c.videoDiagnostics) ? c.videoDiagnostics : 'full');
    job.diag = diag;
    try { if (fs.existsSync(diagFile)) {
      const logDir = this.data.replace(/\\/g, '/') + '/';
      args.push(`--script=${diagFile}`, `--script-opts=diag-mode=${diag}${/[,=%]/.test(logDir) ? '' : `,diag-dir=${logDir}`}`);
    } } catch { /* the film plays fine without it */ }
    // Crop (crop.lua): cuts black bars baked into the picture. "c" in the film window cycles it.
    try {
      const cropFile = path.join(this.root, 'crop.lua');
      if (fs.existsSync(cropFile)) args.push(`--script=${cropFile}`, `--script-opts-append=crop-mode=${job.crop || 'off'}`);
    } catch { /* the film plays fine without it */ }
    // Player's own on-screen controls (osc.lua): back button, progress bar, play/skip icons, sound track and subtitle menus.
    // Set "videoControls": false in config.json to go back to mpv's stock controls.
    try {
      const oscFile = path.join(this.root, 'osc.lua');
      if (c.videoControls !== false && fs.existsSync(oscFile)) {
        args.push(`--script=${oscFile}`, `--script-opts-append=osc-back=${job.kind === 'episode' ? 'TV Shows' : 'Movies'}`, '--osc=no', '--osd-bar=no', '--cursor-autohide=2500', '--cursor-autohide-fs-only=no', `--force-media-title=${job.title || ''}`);
      }
    } catch { /* the stock controls still work */ }
    // Tell Windows to give the film's player first call on the processor ("high", not the risky "realtime").
    // Set "videoPriority" in config.json to "normal" to turn this off.
    if (WIN) {
      const prio = String(c.videoPriority || 'high').toLowerCase();
      if (['idle', 'belownormal', 'normal', 'abovenormal', 'high'].includes(prio)) args.push(`--priority=${prio}`);
    }
    if (passthrough) args.push(`--audio-spdif=${c.videoPassthrough || 'ac3,eac3,dts,dts-hd,truehd'}`);
    if (c.videoAudioDevice) args.push(`--audio-device=${c.videoAudioDevice}`);
    if (job.audioDevice) {
      // another output on this PC. An amplifier on HDMI or optical can take untouched HD sound (exclusive mode, so Windows
      // leaves it alone); anything else plays decoded, shared with other apps. If the output turns the untouched
      // sound down, the player falls back to decoding it.
      args.push(`--audio-device=${job.audioDevice}`, `--audio-exclusive=${passthrough ? 'yes' : 'no'}`);
    }
    // The picture waits (paused) until the speaker is really playing. The picture is also kept to real time:
    // "display-resample" nudges the film's speed to fit the screen (about 0.1% fast on a 48 Hz screen), which the
    // speaker's sound doesn't follow, so the two would slowly drift apart (about a second every 20 minutes).
    if (job.node) args.push('--ao=null', '--pause=yes', `--video-sync=${c.videoNodeSync || 'audio'}`);
    if (job.audioDelay !== 0) args.push(`--audio-delay=${job.audioDelay}`);
    if (job.start > 0) args.push(`--start=${Math.floor(job.start)}`);
    if (job.aid) args.push(`--aid=${job.aid}`);
    args.push(`--sid=${job.sid}`);
    if (Array.isArray(c.videoExtraArgs)) args.push(...c.videoExtraArgs.map(String));
    return args;
  }

  /* ----- matching the screen's refresh rate to the film (Windows only) ----- */
  // Starts displaymode.ps1, which switches the screen and then waits. Resolves with what it did.
  switchDisplay(fps) {
    const c = this.config;
    const off = (why) => Promise.resolve({ changed: false, text: why });
    if (!WIN && !c.videoDisplayCommand) return off('');
    if (c.videoRefreshMatch === false) return off('Automatic refresh-rate switching is turned off in config.json.');
    if (!(Number(fps) >= 10)) return off('Plex did not say how fast this film runs, so the screen was left alone.');
    const script = path.join(this.root, 'displaymode.ps1');
    const cmd = Array.isArray(c.videoDisplayCommand) && c.videoDisplayCommand.length
      ? c.videoDisplayCommand
      : ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Fps', String(fps), ...(c.videoDisplayDevice ? ['-Device', String(c.videoDisplayDevice)] : [])];
    return new Promise((resolve) => {
      let done = false;
      let p;
      const finish = (r) => { if (!done) { done = true; clearTimeout(timer); this.trace(`screen: ${r.text}`); resolve(r); } };
      const timer = setTimeout(() => { finish({ changed: false, text: 'The screen switcher took too long, so the screen was left alone.' }); this.restoreDisplay(); }, 12000);
      try {
        p = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      } catch (e) { return finish({ changed: false, text: `Could not start the screen switcher (${e.message}).` }); }
      this.display = p;
      let errText = '';
      p.stderr.setEncoding('utf8');
      p.stderr.on('data', (d) => { if (errText.length < 600) { errText += d; this.trace(`switcher error output: ${String(d).trim().slice(0, 300)}`); } });
      let buf = '';
      p.stdout.setEncoding('utf8');
      p.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          this.trace(`switcher said: ${line}`);
          let m;
          if ((m = /^CHANGED (\d+)->(\d+) (\S+)/.exec(line))) finish({ changed: true, from: Number(m[1]), to: Number(m[2]), text: `Screen switched from ${m[1]} Hz to ${m[2]} Hz for this film. It switches back when the film ends.` });
          else if (line.startsWith('UNCHANGED')) finish({ changed: false, text: `Screen left alone: ${line.slice(10)}` });
          else if (line.startsWith('ERROR')) finish({ changed: false, text: `Screen switcher problem: ${line.slice(6)}` });
        }
      });
      p.on('error', (e) => finish({ changed: false, text: `Could not start the screen switcher (${e.message}).` }));
      p.on('exit', () => { finish({ changed: false, text: `The screen switcher closed without a result, so the screen was left alone.${errText ? ' It said: ' + errText.trim().split(/\r?\n/)[0].slice(0, 160) : ''}` }); if (this.display === p) this.display = null; });
      p.stdin.on('error', () => {});
    });
  }

  // Tells the switcher the film is over: it puts the screen back and quits. Waits a moment so it finishes first.
  restoreDisplay() {
    const p = this.display;
    if (!p) return Promise.resolve();
    this.display = null;
    return new Promise((res) => {
      const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } res(); }, 5000);
      p.once('exit', () => { clearTimeout(t); this.trace('screen restored'); res(); });
      try { p.stdin.write('restore\n'); p.stdin.end(); } catch { /* it is closing anyway */ }
    });
  }

  async play(opts) {
    if (this.starting) throw new Error('A film is already starting.');
    this.starting = true;
    try { return await this.start(opts); } finally { this.starting = false; }
  }

  async start({ partKey, title, start, mode, fps, diag, aid, sid, ratingKey, duration, audioDevice, audioDelay, dialogueBoost, window: winMode, crop, kind }) {
    this.error = '';
    if (!this.engine.available()) throw new Error('mpv was not found. Check "mpvPath" in config.json.');
    if (typeof partKey !== 'string' || !/^\/library\/parts\/\d+\/\d+\/file\.[A-Za-z0-9]+$/.test(partKey)) throw new Error('That is not a Plex file');
    if (!this.token()) throw new Error('Not signed in to Plex');
    if (this.proc) await this.stop();
    // The music engine may be holding the sound device in exclusive mode. Let it go so the film can have it.
    if (this.engine.s && this.engine.s.running) {
      this.trace('letting go of the music engine so the film can use the sound device');
      this.engine.shutdown();
      await new Promise((r) => setTimeout(r, 600));
    }

    const job = {
      kind: kind === 'episode' ? 'episode' : 'film',   // for the back button's label in the player
      title: String(title || 'Film').replace(/[\r\n]+/g, ' ').slice(0, 120),
      mode: mode === 'decoded' ? 'decoded' : 'passthrough',
      start: Number(start) > 0 ? Number(start) : 0,
      diag,
      // sound track and subtitles, as numbers (1 = the first of its kind); sid 'no' = subtitles off
      aid: Number.isInteger(Number(aid)) && Number(aid) >= 1 && Number(aid) <= 99 ? Number(aid) : 0,
      sid: sid === 'no' ? 'no' : (Number.isInteger(Number(sid)) && Number(sid) >= 1 && Number(sid) <= 99 ? Number(sid) : 'no'),
      // so progress can be reported to Plex (for "resume" and the watched tick)
      ratingKey: /^\d+$/.test(String(ratingKey || '')) ? String(ratingKey) : '',
      length: Number(duration) > 0 ? Number(duration) : 0,
      // where the sound goes (an mpv device name such as wasapi/{...}; '' = the usual one) and how late it arrives, in seconds
      audioDevice: /^[A-Za-z0-9_\-\/{}.:@ ]{1,200}$/.test(String(audioDevice || '')) && !/^node:/.test(String(audioDevice)) ? String(audioDevice) : '',
      node: null,
      win: ['corner', 'window'].includes(winMode) ? winMode : 'full',   // where the picture shows: full screen, a small window kept on top in the corner, or a normal window
      boost: dialogueBoost === true,
      crop: ['off', 'auto', '2.39', '1.85', '1.78', '1.33'].includes(String(crop)) ? String(crop) : 'off',   // cutting baked-in black bars (crop.lua)
      sound: /^(node:[0-9.]+:\d+|[A-Za-z0-9_\-\/{}.:@ ]{1,200})$/.test(String(audioDevice || '')) ? String(audioDevice) : '',
      audioDelay: Number.isFinite(Number(audioDelay)) ? Math.max(-5, Math.min(15, Number(audioDelay))) : 0,
    };
    // A network speaker (a BluOS player such as the Powernode) chosen as "node:host:port"
    const nm = String(audioDevice || '').match(/^node:(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
    if (nm) {
      const cast = this.getCast();
      const known = cast && cast.list().find((d) => d.kind === 'bluos' && d.host === nm[1] && String(d.port) === nm[2]);
      if (!known) throw new Error('That speaker was not found on your network. Pick it again in Sound to.');
      if (!this.node.ffmpegPath()) throw new Error('ffmpeg is needed to send film sound to a speaker. Double-click setup-ffmpeg.bat once, then try again.');
      job.node = { host: nm[1], port: Number(nm[2]), name: known.name };
      job.mode = 'decoded';
    }
    // the output's name (for example "NAD T758 (AMD High Definition Audio Device)"), to tell an amplifier from a virtual output
    // An output that has gone (unplugged, renamed) falls back to Default rather than failing.
    if (job.audioDevice) {
      let list = []; try { list = await this.devices(); } catch { /* keep it */ }
      const d = list.find((x) => x.id === job.audioDevice);
      if (!d && list.length) { job.audioDevice = ''; job.sound = ''; } else job.audioDeviceName = d ? d.name : '';
    }
    this.job = job;
    this.live = null;
    this.ontop = null;
    this.report = null;
    this.dropBase = null;
    try { fs.writeFileSync(this.traceFile, ''); } catch { /* fine */ }
    const ipc = WIN ? `\\\\.\\pipe\\player-video-${process.pid}` : path.join(os.tmpdir(), `player-video-${process.pid}.sock`);
    if (!WIN) { try { fs.unlinkSync(ipc); } catch { /* none */ } }
    const url = this.plexOrigin + partKey;
    // Match the screen to the film first, and give the TV a moment to settle on the new rate (HDMI has to re-sync).
    await this.restoreDisplay();
    const sw = await this.switchDisplay(fps);
    this.displayInfo = sw.text || '';
    if (sw.changed) await new Promise((r) => setTimeout(r, Number(this.config.videoSettleMs) || 3000));
    if (this.proc) return; // another film was started while we waited
    const args = this.buildArgs(job, ipc);
    this.trace(`starting "${job.title}" in ${job.mode} mode`);
    this.trace(`mpv: ${this.engine.mpvPath}`);
    this.trace('options: ' + args.filter((a) => !a.startsWith('--http-header-fields')).join(' '));

    // mpv's own complaints (an option it doesn't know, a file it can't open) go to a small file we can read back.
    const errPath = path.join(this.data, 'video-mpv-errors.txt');
    let errFd = 'ignore';
    try { errFd = fs.openSync(errPath, 'w'); } catch { /* not important */ }
    const proc = spawn(this.engine.mpvPath, [...args, url], { stdio: ['ignore', 'ignore', errFd] });
    if (typeof errFd === 'number') { try { fs.closeSync(errFd); } catch { /* fine */ } }
    this.proc = proc;
    let early = '';
    proc.on('error', (e) => { early = e.message; });
    proc.on('exit', (code) => {
      this.trace(`mpv closed (code ${code})`);
      if (code) {
        let why = '';
        try { why = fs.readFileSync(errPath, 'utf8').trim().split(/\r?\n/).slice(-3).join(' | ').replace(/X-Plex-Token[^ ,|]*/g, 'X-Plex-Token=…'); } catch { /* none */ }
        if (why) { this.trace('mpv said: ' + why); this.error = `mpv closed with a problem: ${why}`.slice(0, 300); }
      }
      clearInterval(this.timer);
      this.endNode();
      this.reportEnd();
      this.finish(code);
      this.restoreDisplay();
      this.proc = null; this.sock = null;
      for (const p of this.pending.values()) { clearTimeout(p.t); p.reject(new Error('mpv stopped')); }
      this.pending.clear();
    });

    let sock = null;
    for (let i = 0; i < 80 && !sock; i++) {
      if (early || this.proc !== proc) break;
      sock = await new Promise((res) => { const c = net.connect(ipc); c.once('connect', () => res(c)); c.once('error', () => { c.destroy(); res(null); }); });
      if (!sock) await new Promise((r) => setTimeout(r, 100));
    }
    if (!sock) {
      this.error = early || 'mpv started but did not respond';
      this.trace(this.error);
      try { proc.kill(); } catch { /* gone */ }
      this.restoreDisplay();
      throw new Error(this.error);
    }
    this.sock = sock;
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.request_id && this.pending.has(m.request_id)) {
          const p = this.pending.get(m.request_id); this.pending.delete(m.request_id); clearTimeout(p.t);
          if (m.error === 'success') p.resolve(m.data); else p.reject(new Error(m.error));
        }
      }
    });
    sock.on('error', () => {});
    clearInterval(this.timer);
    this.timer = setInterval(() => this.poll(), 1000);
    if (job.node) await this.beginNode(job, partKey);
  }

  /* ----- film sound sent to a network speaker ----- */
  async beginNode(job, partKey) {
    const n = job.node;
    try {
      const url = `${this.plexOrigin}${partKey}?X-Plex-Token=${encodeURIComponent(this.token())}`;
      await this.node.begin({ host: n.host, port: n.port, src: { url, aid: job.aid || 1 }, start: job.start, boost: job.boost });
    } catch (err) {
      this.error = `Couldn't start the sound on ${n.name}: ${err.message}`;
      this.trace(this.error);
      try { this.proc && this.proc.kill(); } catch { /* gone */ }
      return;
    }
    // (do not wait here: the page is told the film has started; the picture begins once the speaker is playing)
    (async () => {
      const ok = await this.node.waitPlaying(30000);
      if (!this.node.active || !this.sock) return;
      if (!ok) { this.error = `${n.name} did not start playing, so the film is silent.`; this.trace(this.error); }
      try { await this.send(['set_property', 'pause', false]); } catch { /* closing */ }
      this.nodeSync = { pos: job.start, wall: Date.now(), paused: false, busy: false, n: 0 };
      clearInterval(this.nodeTimer);
      this.nodeTimer = setInterval(() => this.nodeTick(), 500);
    })();
  }

  // Keeps the speaker with mpv: copies pause/resume across, and re-starts the speaker after a skip.
  async nodeTick() {
    const s = this.nodeSync;
    if (!s || s.busy || !this.sock || !this.node.active) return;
    let pos, paused, cache;
    try { [pos, paused, cache] = await Promise.all([this.send(['get_property', 'time-pos']), this.send(['get_property', 'pause']), this.send(['get_property', 'paused-for-cache'])]); } catch { return; }
    if (typeof pos !== 'number') return;
    const now = Date.now();
    if (!!paused !== s.paused) {
      s.paused = !!paused;
      if (paused) await this.node.pause(); else await this.node.resume();
      s.pos = pos; s.wall = now; return;
    }
    if (!paused && !cache) {
      const expected = s.pos + (now - s.wall) / 1000;
      if (Math.abs(pos - expected) > 2.5) {             // skipped: start the speaker again from the new place
        s.busy = true;
        this.trace(`skip to ${pos.toFixed(1)}s: restarting the speaker`);
        try {
          await this.send(['set_property', 'pause', true]);
          await this.node.play(pos);
          await this.node.waitPlaying(20000);
          await this.send(['set_property', 'pause', false]);
        } catch (e) { this.trace('resync failed: ' + e.message); }
        s.paused = false; s.busy = false; s.pos = pos; s.wall = Date.now(); return;
      }
    }
    s.pos = pos; s.wall = now;
    if (++s.n % 40 === 0) {   // every ~20 s: a line in the diary, to see how the speaker is doing
      const i = await this.node.info();
      this.trace(`speaker check: film=${pos.toFixed(1)}s speaker=${i.state || '?'} said=${i.secs || '–'}s lag=${this.lagNow ?? '?'}`);
    }
  }

  endNode() {
    clearInterval(this.nodeTimer); this.nodeTimer = null; this.nodeSync = null;
    if (this.node.active) this.node.end().catch(() => {});
  }

  async poll() {
    if (!this.sock) return;
    const vals = await Promise.all(PROPS.map((n) => this.send(['get_property', n]).catch(() => null)));
    const v = Object.fromEntries(PROPS.map((n, i) => [n, vals[i]]));
    this.noteLag(v['audio-delay']);
    // While mpv is opening or closing it answers with nothing. Keep the last real reading instead of overwriting it.
    if (typeof v['time-pos'] !== 'number' || v['audio-codec-name'] == null) return;
    const out = v['audio-out-params'] || {};
    const vp = v['video-params'] || {};
    const ap = v['audio-params'] || {};
    const fmt = String(out.format || '');
    this.live = {
      pos: v['time-pos'], duration: v.duration, paused: !!v.pause, buffering: !!v['paused-for-cache'],
      hwdec: v['hwdec-current'] || '', vo: v['current-vo'] || '', sync: v['video-sync'] || '',
      filmFps: v['container-fps'], displayHz: v['estimated-display-fps'] || v['display-fps'],
      dropped: v['frame-drop-count'], decoderDropped: v['decoder-frame-drop-count'],
      delayed: v['vo-delayed-frame-count'], mistimed: v['mistimed-frame-count'],
      video: vp.w ? { w: vp.w, h: vp.h, pixelformat: vp.pixelformat, gamma: vp.gamma, primaries: vp.primaries } : null,
      audio: {
        codec: v['audio-codec-name'] || '', in: ap.format ? `${ap.channels || ''} ${ap.samplerate || ''} Hz` : '',
        outFormat: fmt, outRate: out.samplerate, outChannels: out.channels,
        passthrough: fmt.startsWith('spdif'), device: v['audio-device'] || '', ao: v['current-ao'] || '',
      },
      cacheMBps: v['cache-speed'] ? Math.round(v['cache-speed'] / 1e5) / 10 : 0,
      cacheSeconds: v['demuxer-cache-duration'],
    };
    // A few frames always go while the window opens and the buffer fills, so also count drops after the first 15 seconds.
    const droppedNow = Number(this.live.dropped || 0) + Number(this.live.decoderDropped || 0);
    if (this.dropBase == null && Number(v['time-pos']) >= 15) this.dropBase = droppedNow;
    this.live.droppedSince = this.dropBase == null ? null : Math.max(0, droppedNow - this.dropBase);
    const now = Date.now();
    this.reportProgress(this.live.paused ? 'paused' : 'playing', false);
    if (now - this.lastTraceAt > 10000) {
      this.lastTraceAt = now;
      const l = this.live;
      this.trace(`pos=${l.pos != null ? Number(l.pos).toFixed(0) : '?'}s film=${l.filmFps || '?'}fps screen=${l.displayHz ? Number(l.displayHz).toFixed(2) : '?'}Hz sync=${l.sync} hwdec=${l.hwdec || 'none'} dropped=${l.dropped} decoder-dropped=${l.decoderDropped} since-15s=${l.droppedSince} delayed=${l.delayed} mistimed=${l.mistimed} audio=${l.audio.codec}->${l.audio.outFormat || '?'} buffering=${l.buffering}`);
    }
  }

  /* ----- telling Plex where the film is up to (so "resume" works and finished films get the watched tick) ----- */
  // Called about once a second while playing; sends to Plex every 10 seconds, and straight away when the state changes.
  reportProgress(state, force) {
    const j = this.job;
    if (!j || !j.ratingKey || this.config.videoReportProgress === false) return;
    const l = this.live;
    if (!l || typeof l.pos !== 'number') return;
    const now = Date.now();
    if (!force && state === j.lastState && now - (j.lastReport || 0) < 10000) return;
    j.lastState = state; j.lastReport = now;
    const total = Number(l.duration) > 0 ? Number(l.duration) : j.length;
    j.lastPos = l.pos; j.lastTotal = total;
    const q = new URLSearchParams({
      ratingKey: j.ratingKey, key: `/library/metadata/${j.ratingKey}`, identifier: 'com.plexapp.plugins.library',
      state, time: String(Math.round(l.pos * 1000)), duration: String(Math.round((total || 0) * 1000)),
    });
    this.plexPut(`/:/timeline?${q}`);
  }

  // When the film closes: a final "stopped" report, and a watched tick if it was nearly finished.
  reportEnd() {
    const j = this.job;
    if (!j || !j.ratingKey || this.config.videoReportProgress === false || typeof j.lastPos !== 'number') return;
    const total = j.lastTotal || j.length;
    const finished = total > 0 && j.lastPos / total >= 0.9;
    const q = new URLSearchParams({
      ratingKey: j.ratingKey, key: `/library/metadata/${j.ratingKey}`, identifier: 'com.plexapp.plugins.library',
      state: 'stopped', time: String(Math.round((finished ? total : j.lastPos) * 1000)), duration: String(Math.round((total || 0) * 1000)),
    });
    this.plexPut(`/:/timeline?${q}`);
    if (finished) this.plexPut(`/:/scrobble?${new URLSearchParams({ key: j.ratingKey, identifier: 'com.plexapp.plugins.library' })}`);
    this.trace(`told Plex: ${finished ? 'finished (watched)' : `stopped at ${Math.round(j.lastPos)} s`}`);
  }

  plexPut(pathAndQuery) {
    const headers = { 'X-Plex-Token': this.token(), 'X-Plex-Client-Identifier': this.clientId || 'plex-client-video', 'X-Plex-Product': 'Player', 'X-Plex-Device': 'Windows', 'X-Plex-Device-Name': 'Player', Accept: 'application/json' };
    fetch(this.plexOrigin + pathAndQuery, { method: 'GET', headers }).catch(() => { /* Plex being unreachable must never disturb the film */ });
  }

  finish(code) {
    const l = this.live;
    if (!l) { this.report = { ended: true, code, note: 'Nothing was reported before mpv closed.' }; return; }
    this.report = {
      ended: true, code, title: this.job && this.job.title, mode: this.job && this.job.mode,
      filmFps: l.filmFps, displayHz: l.displayHz, sync: l.sync, hwdec: l.hwdec,
      dropped: l.dropped, decoderDropped: l.decoderDropped, droppedSince: l.droppedSince, delayed: l.delayed, mistimed: l.mistimed,
      audio: l.audio, video: l.video,
    };
    this.trace('SUMMARY ' + JSON.stringify(this.report));
  }

  async stop() {
    const proc = this.proc;
    if (!proc) return;
    try { await this.send(['quit']); } catch { /* fall through */ }
    await new Promise((res) => {
      const t = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } res(); }, 2000);
      proc.once('exit', () => { clearTimeout(t); res(); });
    });
  }

  shutdown() {
    try { if (this.proc) this.proc.kill(); } catch { /* gone */ }
    this.restoreDisplay(); // puts the screen back; if the helper dies suddenly, Windows and the switcher undo it too
  }
}

module.exports = { VideoPlayer };
