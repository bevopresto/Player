// A small player that floats above every other window, so you can keep an eye on what is playing while the main window is
// minimised or hidden. It shows the film (played in its own window by mpv) if one is playing, otherwise the music.
//
//   const mini = createMiniPlayer({ music })
//   music = { get() -> { title, artist, cover, paused, time, dur } or null, prev(), toggle(), next(), seek(seconds) }
//   mini.supported   -> false in a browser that cannot open floating windows (Chrome and Edge can)
//   mini.toggle()    -> open it, or close it if it is already open
//   mini.armAuto()   -> ask the browser to open it by itself when you leave the page while something plays (best effort)
export function createMiniPlayer({ music }) {
  // Inside the Player app (Electron) the browser's floating-window feature is there but doesn't open anything, so the app
  // opens a small always-on-top window of its own instead. In Chrome or Edge, the floating window is used.
  const inApp = typeof window !== 'undefined' && !!window.playerApp;
  const pip = typeof window !== 'undefined' && 'documentPictureInPicture' in window && !inApp;
  const supported = inApp || pip;
  let win = null, timer = 0, busy = false, vs = null, vsAt = 0, shown = '';
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Player': '1' }, body: JSON.stringify(body || {}) }).catch(() => {});
  const status = async () => { try { return await (await fetch('/video/status')).json(); } catch { return null; } };
  const fmt = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };

  const ICON = {
    prev: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M6 5h2v14H6zM20 5.5v13a.8.8 0 0 1-1.2.7L9.5 12.7a.8.8 0 0 1 0-1.4l9.3-6.5A.8.8 0 0 1 20 5.5z"/></svg>',
    next: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M16 5h2v14h-2zM4 5.5v13a.8.8 0 0 0 1.2.7l9.3-6.5a.8.8 0 0 0 0-1.4L5.2 4.8A.8.8 0 0 0 4 5.5z"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5.5v13a.8.8 0 0 0 1.2.7l10-6.5a.8.8 0 0 0 0-1.4l-10-6.5A.8.8 0 0 0 8 5.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4"/></svg>',
    fwd: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v4h-4"/></svg>',
    stop: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
  };
  const CSS = `
    :root{color-scheme:dark;--accent:#E8337C}
    *{box-sizing:border-box}
    html,body{height:100%}
    body{margin:0;background:#121212;color:#f4f4f4;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden;
      display:grid;grid-template-rows:minmax(0,1fr) auto auto auto auto;justify-items:stretch;padding:14px 14px 10px;gap:9px;position:relative}
    .bg{position:fixed;inset:-40px;background:#121212 center/cover no-repeat;filter:blur(34px) saturate(1.4) brightness(.45);z-index:-1;transition:background-image .6s}
    .art{justify-self:center;align-self:center;height:100%;max-width:100%;aspect-ratio:1;border-radius:12px;background:#2a2a2a center/cover no-repeat;
      display:grid;place-items:center;color:#888;font-size:40px;box-shadow:0 12px 34px rgba(0,0,0,.5);transition:transform .5s cubic-bezier(.2,.9,.25,1)}
    .art.bump{animation:bump .55s cubic-bezier(.2,.9,.25,1)}
    @keyframes bump{0%{transform:scale(.9);opacity:.5}60%{transform:scale(1.04);opacity:1}100%{transform:none}}
    .meta{min-width:0;text-align:center}
    .title{font-weight:700;font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sub{color:#bbb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
    .bar{display:grid;grid-template-columns:auto 1fr auto;gap:8px;align-items:center;color:#bbb;font-size:11px;font-variant-numeric:tabular-nums}
    .rail{height:4px;border-radius:3px;background:rgba(255,255,255,.18);position:relative;cursor:pointer;transition:height .2s}
    .rail:hover{height:7px}
    .rail.ro{cursor:default}
    .fill{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:var(--accent);width:0}
    .ctl{display:flex;align-items:center;justify-content:center;gap:10px}
    button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;display:grid;place-items:center;width:38px;height:38px;border-radius:50%;transition:background .2s,transform .35s cubic-bezier(.34,1.56,.64,1)}
    button:hover{background:rgba(255,255,255,.12)}
    button:active{transform:scale(.9);transition-duration:.08s}
    button.main{background:var(--accent);color:#fff;width:46px;height:46px;box-shadow:0 6px 18px rgba(232,51,124,.45)}
    button.main:hover{background:#f04a8c}
    button[hidden]{display:none}
    .foot{display:flex;align-items:center;justify-content:center;gap:8px;color:#999;font-size:11px;min-height:18px}
    .foot:empty{display:none}
    .pin{width:auto;height:24px;border-radius:12px;padding:0 10px;border:1px solid #555;color:#ddd;font-size:11px}
    .pin.on{background:var(--accent);border-color:var(--accent);color:#fff}
    .note{display:none}
    body.video .note{display:inline}
  `;
  const MARK = `
    <div class="bg" id="bg"></div>
    <div class="art" id="art">♪</div>
    <div class="meta"><div class="title" id="title">Nothing playing</div><div class="sub" id="sub">Start music or a film in the Player</div></div>
    <div class="bar"><span id="t0">0:00</span><div class="rail" id="rail"><div class="fill" id="fill"></div></div><span id="t1">0:00</span></div>
    <div class="ctl"><button id="b1" title="" hidden></button><button class="main" id="bm" title="Play or pause" hidden></button><button id="b3" title="" hidden></button><button id="b4" title="Stop the film" hidden></button></div>
    <div class="foot"><span class="note" id="note"></span><button class="pin" id="pin" hidden>Film window on top</button></div>`;

  const get = (id) => win && win.document.getElementById(id);
  const setText = (id, v) => { const e = get(id); if (e && e.textContent !== v) e.textContent = v; };
  const setHtml = (id, v) => { const e = get(id); if (e && e.dataset.k !== v) { e.dataset.k = v; e.innerHTML = v; } };

  function render(m) {
    setText('title', m.title); setText('sub', m.sub);
    const art = get('art');
    const key = m.cover ? `url("${m.cover}")` : '';
    if (art && art.dataset.k !== key) { art.dataset.k = key; art.style.backgroundImage = key; art.textContent = key ? '' : (m.mode === 'video' ? '▶' : '♪'); const bg = get('bg'); if (bg) bg.style.backgroundImage = key; }
    if (art && art.dataset.t !== m.title) { const was = art.dataset.t; art.dataset.t = m.title; if (was) { art.classList.remove('bump'); void art.offsetWidth; art.classList.add('bump'); } }
    win.document.body.classList.toggle('video', m.mode === 'video');
    setText('t0', fmt(m.time)); setText('t1', m.dur ? fmt(m.dur) : '');
    get('fill').style.width = m.dur ? `${Math.min(100, (m.time / m.dur) * 100).toFixed(1)}%` : '0%';
    get('rail').classList.toggle('ro', m.mode !== 'music');
    const b1 = get('b1'), bm = get('bm'), b3 = get('b3'), b4 = get('b4'), pin = get('pin');
    const idle = m.mode === 'idle';
    b1.hidden = bm.hidden = b3.hidden = idle; b4.hidden = m.mode !== 'video'; pin.hidden = m.mode !== 'video';
    if (!idle) {
      setHtml('b1', m.mode === 'video' ? ICON.back : ICON.prev); b1.title = m.mode === 'video' ? 'Back 10 seconds' : 'Previous track';
      setHtml('b3', m.mode === 'video' ? ICON.fwd : ICON.next); b3.title = m.mode === 'video' ? 'Forward 30 seconds' : 'Next track';
      setHtml('bm', m.paused ? ICON.play : ICON.pause);
      setHtml('b4', ICON.stop);
    }
    pin.classList.toggle('on', !!m.ontop); pin.textContent = m.ontop ? 'Film window on top: on' : 'Film window on top: off';
    setText('note', m.mode === 'video' ? 'The film plays in its own window.' : '');
    shown = m.mode;
  }

  async function tick() {
    if (!win || busy) return;
    busy = true;
    try {
      if (Date.now() - vsAt > 900) { vsAt = Date.now(); vs = await status(); }
      if (!win) return;
      let m;
      if (vs && vs.playing) {
        const l = vs.live || {};
        m = { mode: 'video', title: vs.title || 'Film', sub: l.paused ? 'Paused' : l.buffering ? 'Buffering…' : 'Playing', cover: '', paused: !!l.paused, time: l.pos || 0, dur: l.duration || 0, ontop: !!vs.ontop };
      } else {
        const t = music.get();
        m = t ? { mode: 'music', title: t.title || 'Track', sub: [t.artist, t.album].filter(Boolean).join(' · '), cover: t.cover || '', paused: !!t.paused, time: t.time || 0, dur: t.dur || 0, ontop: false }
              : { mode: 'idle', title: 'Nothing playing', sub: 'Start music or a film in the Player', cover: '', paused: true, time: 0, dur: 0, ontop: false };
      }
      render(m);
    } finally { busy = false; }
  }
  const refresh = () => { vsAt = 0; tick(); };

  function wire() {
    const click = (id, fn) => get(id).addEventListener('click', fn);
    click('b1', () => { if (shown === 'video') post('/video/control', { action: 'seek', n: -10 }).then(refresh); else { music.prev(); setTimeout(refresh, 150); } });
    click('b3', () => { if (shown === 'video') post('/video/control', { action: 'seek', n: 30 }).then(refresh); else { music.next(); setTimeout(refresh, 150); } });
    click('bm', () => { if (shown === 'video') post('/video/control', { action: 'pause' }).then(() => setTimeout(refresh, 150)); else { music.toggle(); setTimeout(refresh, 150); } });
    click('b4', () => post('/video/stop').then(() => setTimeout(refresh, 300)));
    click('pin', () => post('/video/control', { action: 'ontop' }).then(() => setTimeout(refresh, 150)));
    get('rail').addEventListener('click', (e) => {
      if (shown !== 'music') return;
      const t = music.get(); if (!t || !t.dur) return;
      const r = e.currentTarget.getBoundingClientRect();
      music.seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * t.dur);
      setTimeout(refresh, 100);
    });
    win.document.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); get('bm').click(); } });
  }

  async function open() {
    if (!supported) return false;
    if (win && !win.closed) { try { win.focus(); } catch { /* fine */ } return true; }
    if (pip) {
      const existing = window.documentPictureInPicture.window;
      if (existing) { win = existing; try { win.focus(); } catch { /* fine */ } return true; }
      try { win = await window.documentPictureInPicture.requestWindow({ width: 300, height: 410 }); } catch { win = null; return false; }
    } else {
      win = window.open('', 'player-mini', 'popup,width=300,height=410');
      if (!win) return false;
      if (win.document.body && win.document.body.dataset.mini) { try { win.focus(); } catch { /* fine */ } return true; }   // already set up
      // the app's own window: watch for it being closed with its close button
      const shut = setInterval(() => { if (!win || win.closed) { clearInterval(shut); clearInterval(timer); win = null; shown = ''; } }, 700);
    }
    win.document.title = 'Mini player';
    const st = win.document.createElement('style'); st.textContent = CSS; win.document.head.appendChild(st);
    win.document.body.innerHTML = MARK;
    win.document.body.dataset.mini = '1';
    wire();
    win.addEventListener('pagehide', () => { clearInterval(timer); win = null; shown = ''; });
    clearInterval(timer); timer = setInterval(tick, 500); vsAt = 0; tick();
    return true;
  }
  function close() { if (win) { try { win.close(); } catch { /* gone */ } } win = null; clearInterval(timer); }
  async function toggle() { if ((win && !win.closed) || (pip && window.documentPictureInPicture.window)) { close(); return false; } return open(); }

  // Chrome can open a floating window by itself when you switch away from a page that is playing media.
  function armAuto() { try { navigator.mediaSession.setActionHandler('enterpictureinpicture', () => { open(); }); } catch { /* not supported in this browser */ } }

  return { supported, open, close, toggle, armAuto, get isOpen() { return !!win; } };
}
