// Player, the installed Windows app.
// It runs the same helper that start.bat runs (helper/server.js), inside itself, and shows the Player page in its own
// window. Closing the window closes everything, letting go of any speaker it was playing to first.
const { app, BrowserWindow, shell, dialog, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const APP_DIR = path.join(__dirname, 'helper');
const ASSETS = path.join(__dirname, 'assets');
const PORT = 5180;   // not 5173, so the old start.bat version can still run alongside while you switch over

const MAC = process.platform === 'darwin';
// Settings, sign-in and logs live here, so app updates never touch them (on Windows, the same folder the sign-in
// already used; on a Mac, ~/Library/Application Support/PlexPlayer).
const DATA = MAC ? path.join(app.getPath('appData'), 'PlexPlayer')
  : path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'PlexPlayer');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
let helper = null;
let update = { available: false, version: '' };

/* ---------- first run: bring settings across from the old folder version ---------- */
function bringAcross() {
  try { fs.mkdirSync(DATA, { recursive: true }); } catch { /* exists */ }
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const cloud = path.join(home, 'Library', 'CloudStorage');
  let macOneDrive = [];
  if (MAC) { try { macOneDrive = fs.readdirSync(cloud).filter((n) => /^OneDrive/i.test(n)).map((n) => path.join(cloud, n, 'App Development', 'Plex Client')); } catch { /* none */ } }
  const old = [
    'G:\\OneDrive\\App Development\\Plex Client',
    'X:\\OneDrive\\App Development\\Plex Client',
    home && path.join(home, 'OneDrive', 'App Development', 'Plex Client'),
    ...macOneDrive,
  ].filter(Boolean).find((d) => { try { return fs.existsSync(path.join(d, 'config.json')); } catch { return false; } });
  const target = path.join(DATA, 'config.json');
  if (!fs.existsSync(target)) {
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(path.join(old || APP_DIR, 'config.json'), 'utf8')); } catch { /* use the defaults */ }
    delete cfg.mpvPath;   // the app brings its own mpv
    delete cfg.port;
    try { fs.writeFileSync(target, JSON.stringify(cfg, null, 2) + '\n'); } catch { /* defaults it is */ }
  }
  // a Mac that ran the folder version (start.command) kept its Plex sign-in in ~/.plex-player
  if (MAC) {
    try {
      const a = path.join(home, '.plex-player', 'plex-auth.json');
      if (!fs.existsSync(path.join(DATA, 'plex-auth.json')) && fs.existsSync(a)) fs.copyFileSync(a, path.join(DATA, 'plex-auth.json'));
    } catch { /* sign in again */ }
  }
  // remembered sound lags and AirPlay pairings come too, if they are there
  if (old) for (const f of ['sound-delays.json', 'airplay-credentials.json']) {
    try { if (!fs.existsSync(path.join(DATA, f)) && fs.existsSync(path.join(old, f))) fs.copyFileSync(path.join(old, f), path.join(DATA, f)); } catch { /* fine */ }
  }
}

/* ---------- the helper, running inside the app ---------- */
function startHelper() {
  process.env.PLAYER_APP = '1';
  process.env.PLAYER_DATA_DIR = DATA;
  process.env.PORT = String(PORT);
  process.env.PLEX_PLAYER_DATA = DATA;   // the Plex sign-in
  const mpv = MAC ? path.join(APP_DIR, 'mpv', 'mpv.app', 'Contents', 'MacOS', 'mpv') : path.join(APP_DIR, 'mpv', 'mpv.exe');
  const ffmpeg = path.join(APP_DIR, 'ffmpeg', MAC ? 'ffmpeg' : 'ffmpeg.exe');
  if (MAC) {
    // A downloaded app's files are marked "from the internet"; once Player itself is allowed, let its own mpv and ffmpeg run too.
    try { require('child_process').execFileSync('xattr', ['-dr', 'com.apple.quarantine', path.join(APP_DIR, 'mpv'), path.join(APP_DIR, 'ffmpeg')], { stdio: 'ignore' }); } catch { /* not marked, or can't change: fine */ }
  }
  if (fs.existsSync(mpv)) process.env.MPV_PATH = mpv;
  if (fs.existsSync(ffmpeg)) process.env.FFMPEG_PATH = ffmpeg;
  helper = require(path.join(APP_DIR, 'server.js'));
  return helper.ready;
}

/* ---------- the window ---------- */
const boundsFile = path.join(DATA, 'window.json');
function savedBounds() { try { return JSON.parse(fs.readFileSync(boundsFile, 'utf8')); } catch { return null; } }
function saveBounds() {
  if (!win || win.isDestroyed()) return;
  try { fs.writeFileSync(boundsFile, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })); } catch { /* fine */ }
}

function createWindow(addr) {
  const b = savedBounds() || {};
  win = new BrowserWindow({
    width: b.width || 1440, height: b.height || 900, x: b.x, y: b.y,
    minWidth: 720, minHeight: 500,
    title: `Player`,
    icon: path.join(ASSETS, 'icon.ico'),
    backgroundColor: '#111111',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      backgroundThrottling: false,   // music keeps going (and moves to the next track) while the window is minimised
    },
  });
  win.setMenuBarVisibility(false);
  if (b.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.on('page-title-updated', (e) => e.preventDefault());
  win.setTitle(`Player ${app.getVersion()}`);
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((ev) => win.on(ev, saveBounds));

  // Links to other websites open in the normal browser. The mini player (a small floating window) stays in the app.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // the mini player: a small square window that stays on top of everything
    if (frameName === 'player-mini') return { action: 'allow', overrideBrowserWindowOptions: { width: 300, height: 410, minWidth: 220, minHeight: 300, alwaysOnTop: true, autoHideMenuBar: true, backgroundColor: '#121212', title: 'Mini player', minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: false, icon: path.join(__dirname, 'assets', 'icon.png') } };
    if (url === 'about:blank' || url === '') return { action: 'allow', overrideBrowserWindowOptions: { alwaysOnTop: true, autoHideMenuBar: true, backgroundColor: '#161616' } };
    if (/^https?:/i.test(url) && !url.startsWith(addr)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(addr)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); }
  });
  win.webContents.on('did-finish-load', pushUpdate);
  win.loadURL(addr);
}

/* ---------- updates (installed app only; it checks the GitHub release page) ---------- */
let autoUpdater = null, macCheck = null;
function newer(a, b) {   // is version a later than b?
  const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
// A Mac app that isn't signed with a paid Apple certificate can't replace itself, so on a Mac Player only checks for
// a new version and offers the download (open it and drag Player into Applications, as the first time).
function setupMacUpdates() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const check = macCheck = async () => {
    try {
      const r = await fetch('https://api.github.com/repos/bevopresto/Player/releases/latest', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Player' } });
      if (!r.ok) return;
      const rel = await r.json();
      const v = String(rel.tag_name || '').replace(/^v/, '');
      const dmg = (rel.assets || []).find((a) => a.name === `Player-${v}-mac-${arch}.dmg`);
      if (v && dmg && newer(v, app.getVersion())) { update = { available: true, version: v, mac: true, url: dmg.browser_download_url }; pushUpdate(); return { state: 'available', version: v }; }
      return { state: 'latest' };
    } catch { return { state: 'error' }; /* no internet: try later */ }
  };
  setTimeout(check, 15000);
  setInterval(check, 6 * 60 * 60 * 1000);
}
ipcMain.on('player:open-update', () => { if (update.mac && update.url) shell.openExternal(update.url); });
function setupUpdates() {
  if (!app.isPackaged) return;
  if (MAC) return setupMacUpdates();
  try { autoUpdater = require('electron-updater').autoUpdater; } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => { update = { available: true, version: info.version }; pushUpdate(); });
  autoUpdater.on('error', () => { /* no internet, or GitHub busy: try again later */ });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 15000);
  setInterval(check, 60 * 60 * 1000);
}
function pushUpdate() { if (win && !win.isDestroyed()) win.webContents.send('player:update', update); }
ipcMain.on('player:install-update', () => {
  if (!autoUpdater || !update.available) return;
  quitting = true;
  shutDown().then(() => autoUpdater.quitAndInstall(false, true));
});

// For the Settings panel: the version, a "Check now" button and "Open data folder".
ipcMain.handle('player:version', () => app.getVersion());
ipcMain.handle('player:check', async () => {
  if (!app.isPackaged) return { state: 'dev' };
  if (update.available) return { state: update.mac ? 'available' : 'ready', version: update.version };
  if (MAC) return macCheck ? macCheck() : { state: 'error' };
  if (!autoUpdater) return { state: 'error' };
  try {
    const r = await autoUpdater.checkForUpdates();
    const v = r && r.updateInfo && r.updateInfo.version;
    return v && newer(v, app.getVersion()) ? { state: 'downloading', version: v } : { state: 'latest' };
  } catch { return { state: 'error' }; }
});
ipcMain.on('player:open-data', () => { shell.openPath(DATA); });

/* ---------- closing: let go of speakers, stop mpv, then quit ---------- */
let quitting = false, shutting = null;
function shutDown() {
  if (!shutting) shutting = Promise.race([
    Promise.resolve(helper && helper.closeDown ? helper.closeDown() : null).catch(() => {}),
    new Promise((r) => setTimeout(r, 4000)),
  ]);
  return shutting;
}
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  shutDown().then(() => app.exit(0));
});
app.on('window-all-closed', () => app.quit());
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(async () => {
  if (!MAC) app.setAppUserModelId('com.bev.player');
  bringAcross();
  let addr;
  try { addr = await startHelper(); }
  catch (err) {
    const busy = err && err.code === 'EADDRINUSE';
    dialog.showErrorBox('Player couldn\u2019t start', busy
      ? `Something else is already using port ${PORT}. Player may already be open (check the taskbar), then try again.`
      : `The helper inside Player didn\u2019t start: ${err && err.message ? err.message : err}`);
    app.exit(1);
    return;
  }
  createWindow(addr);
  setupUpdates();
});
