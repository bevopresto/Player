// Copies Player's own files (the folder above this one) into desktop/app, ready to be packed into the installer,
// along with mpv and ffmpeg from desktop/vendor (downloaded by the GitHub build; see .github/workflows).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(__dirname, '..', 'app');
const VENDOR = path.join(__dirname, '..', 'vendor');

// What the helper needs at run time. Everything else (desktop, .github, logs, start.bat and friends) stays out.
const KEEP = [
  'server.js', 'engine.js', 'video.js', 'cast.js', 'airplay.js', 'filmnode.js', 'lookup.js',
  'airplay_bridge.py', 'diag.lua', 'osc.lua', 'crop.lua', 'displaymode.ps1', 'config.json', 'player.ico', 'public',
];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const name of KEEP) {
  const from = path.join(ROOT, name);
  if (!fs.existsSync(from)) { console.warn(`  (missing, skipped) ${name}`); continue; }
  fs.cpSync(from, path.join(OUT, name), { recursive: true });
}
for (const tool of ['mpv', 'ffmpeg']) {
  const from = path.join(VENDOR, tool);
  if (fs.existsSync(from)) { fs.cpSync(from, path.join(OUT, tool), { recursive: true }); console.log(`  bundled ${tool}`); }
  else console.warn(`  ${tool} not bundled (no desktop/vendor/${tool}); the app will look for one installed on the PC`);
}
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({ name: 'player-helper', private: true }, null, 2));
console.log(`Prepared ${OUT}`);
