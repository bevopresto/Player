// Many trailers have black bars baked into the picture (a wide film inside a 16:9 frame). Drawn full-bleed over a banner they
// look like a black strip. This looks at a few frames while the trailer plays, works out how much of the top and bottom is
// solid black, and crops the picture to the part that has something in it.
// It looks while the trailer is still invisible and returns a promise that settles once the crop is decided, so the
// caller fades the trailer in already cropped: no jump on screen. Nothing changes after that.
export function trimBars(v) {
  let top = null, bottom = null, taken = 0;
  const cv = document.createElement('canvas');
  const W = 96, H = 54;
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const sample = () => {
    if (!v.isConnected || v.readyState < 2 || !v.videoWidth) return;
    let px;
    try { ctx.drawImage(v, 0, 0, W, H); px = ctx.getImageData(0, 0, W, H).data; } catch { taken = 99; return; }   // a picture the browser won't let us read: leave it alone
    const dark = [];
    for (let y = 0; y < H; y++) {
      let max = 0;
      for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; if (l > max) max = l; }
      dark.push(max < 26);
    }
    if (dark.every(Boolean)) return;                     // an all-black frame (a fade): says nothing about bars
    let t = 0, b = 0;
    while (t < H && dark[t]) t++;
    while (b < H && dark[H - 1 - b]) b++;
    t = Math.min(t, Math.floor(H * 0.3)); b = Math.min(b, Math.floor(H * 0.3));
    top = top == null ? t : Math.min(top, t);          // keep only bars that show up in every look
    bottom = bottom == null ? b : Math.min(bottom, b);
    taken++;
  };
  const f = (n) => (n ? Math.min(30, (n / H) * 100 + 0.6) : 0).toFixed(2);
  return new Promise((done) => {
    const started = performance.now();
    const look = () => {
      if (!v.isConnected) return done();
      sample();
      // three good looks, or give up after 2.5 seconds of black opening frames
      if (taken >= 3 || performance.now() - started > 2500) {
        v.style.objectViewBox = taken && taken < 99 && (top || bottom) ? `inset(${f(top)}% 0 ${f(bottom)}% 0)` : '';
        return requestAnimationFrame(() => done());
      }
      setTimeout(look, 180);
    };
    setTimeout(look, 60);
  });
}
