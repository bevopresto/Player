// One "audio" object for the whole app. It plays through either:
//   - the browser (the normal <audio> element), or
//   - the exclusive-mode engine: the helper runs mpv, which can take over the sound device, or
//   - a BluOS player on the network: the helper tells it which track to fetch and watches what it does.
// The rest of the app doesn't need to know which one is in use.

export class Output {
  constructor(media) {
    this.media = media;
    this.mode = 'browser';
    this.h = {};
    this.state = null;      // what the engine last reported
    this.onState = null;    // called whenever that changes
    this.es = null;
    this._src = '';
    this._nextSrc = '';
    this._loaded = false;
    this._paused = true;
    this._ended = false;
    this._time = 0;
    this._dur = 0;
    this._vol = 1;
    this._muted = false;
    this.rateCap = false;   // true = play hi-res files at 48 kHz or 44.1 kHz
    this.trackRate = 0;     // sample rate of the track being started
    this.trackMeta = null;  // title / artist / album of the track being started (AirPlay speakers show them)
    this.trackDur = 0;      // length of the track being started, in seconds (a cast player needs it to know when it ends)
    for (const t of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'error']) {
      media.addEventListener(t, () => { if (this.mode === 'browser') this.emit(t); });
    }
  }

  // true whenever the helper (not the browser) is making the sound: the engine or a BluOS player
  get engine() { return this.mode !== 'browser'; }
  get cast() { return this.mode === 'cast'; }

  addEventListener(type, fn) { (this.h[type] || (this.h[type] = [])).push(fn); }
  emit(type, extra) { for (const fn of this.h[type] || []) fn(Object.assign({ type }, extra)); }

  /* ----- the parts of <audio> the app uses ----- */
  get src() { return this._src; }
  set src(url) {
    this._src = url; this._ended = false; this._time = 0; this._dur = 0;
    if (!this.engine) { this.media.src = url; return; }
    this.startAt(url, 0);
  }
  getAttribute(name) {
    if (name !== 'src') return this.media.getAttribute(name);
    return this.engine ? (this._src || null) : this.media.getAttribute('src');
  }
  removeAttribute(name) {
    if (name !== 'src') return this.media.removeAttribute(name);
    this._src = ''; this._loaded = false; this._ended = false; this._time = 0; this._dur = 0; this._paused = true;
    if (this.engine) this.post({ cmd: 'stop' }); else this.media.removeAttribute('src');
  }
  load() { if (!this.engine) this.media.load(); }

  get currentTime() { return this.engine ? this._time : this.media.currentTime; }
  set currentTime(t) {
    if (!this.engine) { this.media.currentTime = t; return; }
    this._time = t;
    if (this._loaded) this.post({ cmd: 'seek', time: t });
  }
  get duration() { return this.engine ? (this._dur || NaN) : this.media.duration; }
  get paused() { return this.engine ? this._paused : this.media.paused; }
  get ended() { return this.engine ? this._ended : this.media.ended; }

  get volume() { return this._vol; }
  set volume(v) {
    this._vol = v;
    if (this.engine) { if (!this._quiet) this.post({ cmd: 'volume', value: Math.round(v * 1000) / 10 }); } else this.media.volume = v;
  }
  get muted() { return this._muted; }
  set muted(m) {
    this._muted = !!m;
    if (this.engine) this.post({ cmd: 'mute', value: !!m }); else this.media.muted = !!m;
  }

  play() {
    if (!this.engine) {
      if (!this.media.getAttribute('src') && this._src) { this.media.src = this._src; this.media.currentTime = this._time || 0; }
      return this.media.play();
    }
    if (!this._loaded || this._ended) { if (this._src) this.startAt(this._src, this._ended ? 0 : this._time); return Promise.resolve(); }
    this.post({ cmd: 'pause', value: false });
    this.setPaused(false);
    return Promise.resolve();
  }
  pause() {
    if (!this.engine) return this.media.pause();
    this.post({ cmd: 'pause', value: true });
    this.setPaused(true);
  }
  async setSinkId(id) { if (!this.engine) return this.media.setSinkId(id); }

  /* ----- the engine side ----- */
  setPaused(p) {
    if (this._paused === p) return;
    this._paused = p;
    this.emit(p ? 'pause' : 'play');
  }

  startAt(url, start) {
    this._loaded = true; this._ended = false; this._time = start || 0;
    this._paused = true; // the 'play' below announces the change
    this.post({ cmd: 'load', url, start: start || 0, duration: this.trackDur || 0, ...(this.cast && this.trackMeta ? this.trackMeta : {}), rate: this.rateCap && this.trackRate > 48000 ? (this.trackRate % 44100 === 0 ? 44100 : 48000) : 0 });
    queueMicrotask(() => this.setPaused(false));
  }

  // Tells the engine which track follows, so it can move on without a gap.
  // While casting, the helper moves on to the next tracks by itself, so the music keeps going even if this page is frozen
  // (browsers put minimised pages to sleep). items: [{ id, url, duration, title, artist, album }] for the tracks after this one.
  setCastQueue(items) {
    this._castUrls = items.map((i) => i.url);
    if (this.cast) this.post({ cmd: 'queue', items });
  }
  preloadNext(url) {
    this._nextSrc = url || '';
    if (this.engine && this._loaded) this.post({ cmd: 'next', url: url || null });
  }

  async post(body) {
    try {
      const r = await fetch(this.cast ? '/cast/cmd' : '/engine/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!j.ok && body.cmd === 'load') { this._loaded = false; this.emit('error', { message: j.error }); }
      return j;
    } catch (err) {
      if (body.cmd === 'load') { this._loaded = false; this.emit('error', { message: err.message }); }
      return { ok: false, error: err.message };
    }
  }

  onEvent(ev) {
    if (ev.type === 'state') {
      const s = ev.state;
      this.state = s;
      if (!s.idle) this.setPaused(!!s.paused);
      if (this.cast && !s.idle && s.trackId != null && String(s.trackId) !== this._tid) { this._tid = String(s.trackId); this.emit('castsync', { id: s.trackId }); }
      if (s.duration && s.duration !== this._dur) { this._dur = s.duration; this.emit('durationchange'); }
    } else if (ev.type === 'time') {
      this._time = ev.time || 0;
      if (ev.duration && ev.duration !== this._dur) { this._dur = ev.duration; this.emit('durationchange'); }
      this.emit('timeupdate');
    } else if (ev.type === 'advanced') {
      if (this.cast && this._castUrls && this._castUrls.length) this._src = this._castUrls.shift();
      else this._src = this._nextSrc;
      this._nextSrc = ''; this._time = 0; this._dur = 0; this._tid = ev.id != null ? String(ev.id) : this._tid;
      this.emit('advanced', { id: ev.id });
    } else if (ev.type === 'ended') {
      this._ended = true; this._loaded = false; this._time = this._dur || this._time;
      this.emit('ended');
    } else if (ev.type === 'error') {
      this._loaded = false;
      this.emit('error', { message: ev.message });
    }
    if (this.onState) this.onState(ev);
  }

  // Switches between the browser and the engine. Playback carries on from the same point.
  // mode: 'browser' | 'engine'. exclusive only matters for the engine.
  async setMode(mode, { exclusive = true } = {}) {
    if (this.cast && mode !== 'cast') await this.leaveCast();
    if (mode === 'engine') {
      if (this.mode !== 'engine') {
        const t = this.currentTime, was = !this.paused;
        let snap;
        try { snap = await (await fetch(`/engine/status?start=1`)).json(); } catch { snap = null; }
        if (!snap || !snap.available) return { ok: false, error: "mpv wasn't found. See the README to add it." };
        if (!snap.running) return { ok: false, error: snap.error || 'mpv would not start' };
        this.media.pause();
        this.media.removeAttribute('src'); this.media.load();
        this.mode = 'engine';
        this._time = t; this._loaded = false; this._paused = true; this._ended = false;
        this.es = new EventSource('/engine/events');
        this.es.onmessage = (m) => { try { this.onEvent(JSON.parse(m.data)); } catch { /* ignore */ } };
        this.state = snap;
        this.volume = this._vol; this.muted = this._muted;
        await this.post({ cmd: 'exclusive', value: !!exclusive });
        if (was && this._src) this.startAt(this._src, t);
        else if (this.onState) this.onState({ type: 'state' });
      } else {
        await this.post({ cmd: 'exclusive', value: !!exclusive });
      }
      return { ok: true };
    }
    if (this.mode === 'engine') {
      const t = this._time, was = !this._paused && !this._ended;
      this.post({ cmd: 'stop' });
      if (this.es) { this.es.close(); this.es = null; }
      this.mode = 'browser';
      this.state = null; this._loaded = false;
      this.media.volume = this._vol; this.media.muted = this._muted;
      if (this._src) { this.media.src = this._src; this.media.currentTime = t; if (was) this.media.play().catch(() => {}); }
      if (this.onState) this.onState({ type: 'state' });
    }
    return { ok: true };
  }

  /* ----- casting to a BluOS player ----- */
  // Moves the sound to the player. Playback carries on from the same point.
  async toCast(target, src) {
    const t = this.currentTime, was = !this.paused && !this._ended;
    let r;
    try {
      r = await (await fetch('/cast/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify({ cmd: 'select', id: target.id, host: target.host, port: target.port }) })).json();
    } catch (err) { return { ok: false, error: err.message }; }
    if (!r.ok) return { ok: false, code: r.code, error: r.error || "Couldn't reach that player." };
    if (this.mode === 'browser') { this.media.pause(); this.media.removeAttribute('src'); this.media.load(); }
    else if (this.mode === 'engine') this.post({ cmd: 'stop' });
    if (this.es) { this.es.close(); this.es = null; }
    this.mode = 'cast';
    this._time = t; this._loaded = false; this._paused = true; this._ended = false;
    this.es = new EventSource('/cast/events');
    this.es.onmessage = (m) => { try { this.onEvent(JSON.parse(m.data)); } catch { /* ignore */ } };
    this.state = { cast: true, target: { name: r.name, id: target.id, host: target.host, port: target.port }, volume: r.volume };
    if (src) this._src = src;   // the original file, in case the browser had been given a converted copy
    if (was && this._src) this.startAt(this._src, t);
    if (this.onState) this.onState({ type: 'state' });
    return { ok: true, name: r.name, volume: r.volume };
  }
  // Brings the sound back to this computer's browser, from the same point.
  async leaveCast() {
    if (!this.cast) return;
    const t = this._time, was = !this._paused && !this._ended;
    await this.post({ cmd: 'release' });
    if (this.es) { this.es.close(); this.es = null; }
    this.mode = 'browser';
    this.state = null; this._loaded = false;
    this.media.volume = this._vol; this.media.muted = this._muted;
    if (this._src) { this.media.src = this._src; this.media.currentTime = t; if (was) this.media.play().catch(() => {}); }
    if (this.onState) this.onState({ type: 'state' });
  }
  // Changes the stored volume without telling the player (used when the app copies the player's own level).
  quietVolume(v) { this._quiet = true; try { this.volume = v; } finally { this._quiet = false; } }

  retarget(url) { this._src = url; }
  presetVolume(v) { this._vol = v; }
  setDevice(name) { return this.post({ cmd: 'device', name }); }
}
