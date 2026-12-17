'use strict';
/* Starts airplay_bridge.py (Python + the pyatv library) and talks to it. Everything AirPlay-related goes through here. */
const { spawn } = require('child_process');
const path = require('path');
const EventEmitter = require('events');

class AirPlay extends EventEmitter {
  constructor({ root, data, config, trace }) {
    super();
    this.root = root;
    this.data = data || root;
    this.config = config;
    this.trace = trace || (() => {});
    this.proc = null;
    this.ready = null;       // promise: resolves when the bridge says hello
    this.error = null;       // { code, message } when it can't run
    this.n = 0;
    this.waiting = new Map();
  }

  candidates() {
    const list = [];
    if (this.config && this.config.python) list.push([String(this.config.python), []]);
    if (process.platform === 'win32') list.push(['python', []], ['py', ['-3']], ['python3', []]);
    else list.push(['python3', []], ['python', []]);
    return list;
  }

  tryStart([cmd, pre]) {
    return new Promise((resolve) => {
      let child;
      let done = false;
      const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
      try {
        child = spawn(cmd, [...pre, '-u', path.join(this.root, 'airplay_bridge.py'), path.join(this.data, 'airplay-credentials.json')], { cwd: this.root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (err) { return resolve({ ok: false, code: 'NO_PYTHON', message: err.message }); }
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish({ ok: false, code: 'TIMEOUT', message: 'The AirPlay helper did not start.' }); }, 20000);
      let buf = '';
      child.on('error', (err) => finish({ ok: false, code: 'NO_PYTHON', message: err.code === 'ENOENT' ? `${cmd} is not installed` : err.message }));
      child.stderr.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) this.trace('py: ' + l.slice(0, 400)); });
      child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { continue; }
          if (m.event === 'hello') {
            if (m.ok) { this.proc = child; finish({ ok: true }); } else finish({ ok: false, code: m.code || 'NO_PYATV', message: m.error || '' });
          } else if (m.event) this.emit('event', m);
          else if (m.id != null && this.waiting.has(m.id)) { const w = this.waiting.get(m.id); this.waiting.delete(m.id); w(m); }
        }
      });
      child.on('exit', (code) => {
        this.trace(`py exited (${code})`);
        if (this.proc === child) { this.proc = null; this.ready = null; this.emit('event', { event: 'bridge_exit' }); }
        for (const w of this.waiting.values()) w({ ok: false, error: 'The AirPlay helper stopped.' });
        this.waiting.clear();
        finish({ ok: false, code: 'NO_PYTHON', message: `${cmd} exited (${code})` });
      });
    });
  }

  start() {
    if (this.proc) return Promise.resolve();
    if (this.ready) return this.ready;
    this.ready = (async () => {
      let last = null;
      for (const c of this.candidates()) {
        const r = await this.tryStart(c);
        this.trace(`python ${c[0]} ${c[1].join(' ')} -> ${r.ok ? 'ok' : r.code + ' ' + r.message}`);
        if (r.ok) { this.error = null; return; }
        if (r.code === 'NO_PYATV') { last = r; break; }   // Python works, the library is missing: no point trying others
        if (!last) last = r;
      }
      this.error = { code: last.code, message: last.message };
      this.ready = null;
      throw new Error(last.code === 'NO_PYATV' ? 'AirPlay support is not installed yet.' : 'Python was not found on this computer.');
    })();
    return this.ready;
  }

  async call(cmd, args = {}, timeout = 30000) {
    await this.start();
    const id = ++this.n;
    const reply = new Promise((resolve) => {
      const t = setTimeout(() => { this.waiting.delete(id); resolve({ ok: false, error: 'The AirPlay helper did not answer.' }); }, timeout);
      this.waiting.set(id, (m) => { clearTimeout(t); resolve(m); });
    });
    this.proc.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
    const m = await reply;
    return m;
  }

  shutdown() { try { if (this.proc) this.proc.kill(); } catch { /* gone */ } }
}

module.exports = { AirPlay };
