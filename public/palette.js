// Picks up to three strong colours from an album cover and turns them into the CSS variables
// that tint the Play button, the soft hover on outlined pills, and the cursor-light borders.
// A white, grey or black cover has too little colour, so it returns null, and the app's pink gradient is used instead.

function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (d) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hsl2rgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

function luminance(c) {
  const v = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}

const rgb = (c) => `rgb(${c.join(',')})`;

export function paletteFromImage(img) {
  try {
    const N = 32, B = 12;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = N;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, N, N);
    const px = ctx.getImageData(0, 0, N, N).data;

    const bins = Array.from({ length: B }, (_, k) => ({ k, w: 0, r: 0, g: 0, b: 0 }));
    let total = 0;
    for (let i = 0; i < px.length; i += 4) {
      const [h, s, l] = rgb2hsl(px[i], px[i + 1], px[i + 2]);
      const w = s * (1 - Math.abs(2 * l - 1));
      if (w < 0.08) continue;
      const bin = bins[Math.min(B - 1, Math.floor(h * B))];
      bin.w += w; bin.r += px[i] * w; bin.g += px[i + 1] * w; bin.b += px[i + 2] * w;
      total += w;
    }
    if (total / (N * N) < 0.12) return null;

    const picks = [];
    for (const bin of [...bins].sort((a, b) => b.w - a.w)) {
      if (picks.length >= 3 || bin.w < total * 0.08) continue;
      const near = picks.some((p) => { const d = Math.abs(p.k - bin.k); return Math.min(d, B - d) < 2; });
      if (!near) picks.push(bin);
    }
    picks.sort((a, b) => a.k - b.k);

    let cols = picks.map((p) => {
      const [h, s, l] = rgb2hsl(p.r / p.w, p.g / p.w, p.b / p.w);
      return hsl2rgb(h, Math.max(0.65, s), Math.min(0.52, Math.max(0.4, l)));
    });
    if (cols.length === 1) {
      const [h, s, l] = rgb2hsl(...cols[0]);
      cols = [hsl2rgb(h, s, Math.max(0.3, l - 0.1)), cols[0], hsl2rgb(h, s, Math.min(0.62, l + 0.1))];
    }

    const avg = [0, 1, 2].map((j) => cols.reduce((sum, c) => sum + c[j], 0) / cols.length);
    const mid = cols[Math.floor(cols.length / 2)];
    // Three stops, blending a middle one when the cover only gave two colours.
    const three = cols.length === 3 ? cols : [cols[0], cols[0].map((v, j) => Math.round((v + cols[1][j]) / 2)), cols[1]];

    return {
      // built from the three colours, so changing album fades smoothly from one set to the next (see @property in styles.css)
      '--play-bg': 'linear-gradient(100deg,var(--pc1),var(--pc2),var(--pc3))',
      '--play-fg': luminance(avg) > 0.4 ? '#1D1B22' : '#fff',
      '--play-glow': 'color-mix(in srgb,var(--lit-hue) 60%,transparent)',
      '--lit-hue': rgb(mid),
      '--pc1': rgb(three[0]),
      '--pc2': rgb(three[1]),
      '--pc3': rgb(three[2]),
      '--tint-on': '15%',
    };
  } catch {
    return null;
  }
}

// Used when a cover has no usable colour (black, white, grey, or no artwork at all).
const PINK = ['#C81E6E', '#E8337C', '#FF6B9A'];
const PINK_PALETTE = {
  '--play-bg': 'linear-gradient(100deg,var(--pc1),var(--pc2),var(--pc3))',
  '--play-fg': '#fff',
  '--play-glow': 'color-mix(in srgb,var(--lit-hue) 60%,transparent)',
  '--lit-hue': '#E8337C',
  '--pc1': PINK[0],
  '--pc2': PINK[1],
  '--pc3': PINK[2],
  '--tint-on': '15%',
};

const VARS = ['--play-bg', '--play-fg', '--play-glow', '--lit-hue', '--pc1', '--pc2', '--pc3', '--tint-on'];

// Puts a palette on one element (and everything inside it). null means the pink gradient.
export function applyPalette(element, palette) {
  for (const v of VARS) element.style.removeProperty(v);
  for (const [k, v] of Object.entries(palette || PINK_PALETTE)) element.style.setProperty(k, v);
}
