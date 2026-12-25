// Theme music: a show's theme tune (Plex keeps one for most TV shows) plays softly while you look at the show's page.
// It fades in, fades out when you leave or start an episode, and never plays over music you are already listening to.
//
//   const theme = createTheme({ busy })   busy() -> true while other music is playing
//   theme.play(url)  theme.stop()  theme.on (true/false, remembered)  theme.setOn(v)
export function createTheme({ busy }) {
  const VOL = 0.35;                 // gentle: background music, not a performance
  let audio = null, fade = 0, url = '';
  const readOn = () => { try { return localStorage.getItem('player.themeMusic') !== 'off'; } catch { return true; } };
  let on = readOn();
  window.addEventListener('player:settings', () => { on = readOn(); if (!on) stop(500); });   // switched in Settings

  function ramp(a, to, ms, done) {
    clearInterval(fade);
    const from = a.volume, steps = Math.max(1, Math.round(ms / 40));
    let i = 0;
    fade = setInterval(() => {
      i++;
      try { a.volume = Math.max(0, Math.min(1, from + (to - from) * (i / steps))); } catch { /* gone */ }
      if (i >= steps) { clearInterval(fade); if (done) done(); }
    }, 40);
  }
  function stop(ms = 900) {
    url = '';
    const a = audio; audio = null;
    if (!a) return;
    ramp(a, 0, ms, () => { try { a.pause(); a.removeAttribute('src'); a.load(); } catch { /* gone */ } });
  }
  function play(src) {
    if (!src || !on || busy()) return;
    if (src === url && audio) return;
    stop(400);
    url = src;
    const a = new Audio(src);
    a.volume = 0; a.loop = false;
    audio = a;
    a.addEventListener('ended', () => { if (audio === a) audio = null; });
    a.play().then(() => { if (audio === a) ramp(a, VOL, 1600); }).catch(() => { if (audio === a) audio = null; });
  }
  return {
    play, stop,
    get on() { return on; },
    setOn(v) { on = !!v; try { localStorage.setItem('player.themeMusic', on ? 'on' : 'off'); } catch { /* fine */ } if (!on) stop(500); },
  };
}
