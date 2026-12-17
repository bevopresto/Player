// Player, the installed Windows app.
// It runs the same helper that start.bat runs (helper/server.js), inside itself, and shows the Player page in its own
// window. Closing the window closes everything, letting go of any speaker it was playing to first.
const { app, BrowserWindow, shell, dialog, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const APP_DIR = path.join(__dirname, 'helper');
const ASSETS = path.join(__dirname, 'assets');
const PORT = 5180;   // not 5173, so the old start.bat version can still run alongside while you switch over

// Settings, sign-in and logs live here, so app updates never touch them (the same folder the sign-in already used).
const DATA = path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'PlexPlayer');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
let helper = null;
let update = { available: false, version: '' };

/* ---------- first run: bring settings across from the old folder version ---------- */
function bringAcross() {
  try { fs.mkdirSync(DATA, { recursive: true }); } catch { /* exists */ }
  const home = process.env.USERPROFILE || '';
  const old = [
    'G:\\OneDrive\\App Development\\Plex Client',
    'X:\\OneDrive\\App Development\\Plex Client',
    home && path.join(home, 'OneDrive', 'App Development', 'Plex Client'),
  ].filter(Boolean).find((d) => { try { return fs.existsSync(path.join(d, 'config.json')); } catch { return false; } });
  const target = path.join(DATA, 'config.json');
  if (!fs.existsSync(target)) {
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(path.join(old || APP_DIR, 'config.json'), 'utf8')); } catch { /* use the defaults */ }
    delete cfg.mpvPath;   // the app brings its own mpv
    delete cfg.port;
    try { fs.writeFileSync(target, JSON.stringify(cfg, null, 2) + '\n'); } catch { /* defaults it is */ }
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
  const mpv = path.join(APP_DIR, 'mpv', 'mpv.exe');
  if (fs.existsSync(mpv)) process.env.MPV_PATH = mpv;
  const ffmpeg = path.join(APP_DIR, 'ffmpeg', 'ffmpeg.exe');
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
  win.webContents.setWindowOpenHandler(({ url }) => {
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
let autoUpdater = null;
function setupUpdates() {
  if (!app.isPackaged) return;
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
  app.setAppUserModelId('com.bev.player');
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
