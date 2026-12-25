// Runs in the Player window before the page. It shows a small "Update ready" pill when a new version of
// the app has downloaded (Windows: restart into it; Mac: download the new app).
const { ipcRenderer, contextBridge } = require('electron');

// For the Settings panel's "About" section.
contextBridge.exposeInMainWorld('playerApp', {
  version: () => ipcRenderer.invoke('player:version'),
  checkNow: () => ipcRenderer.invoke('player:check'),
  openData: () => ipcRenderer.send('player:open-data'),
  mac: process.platform === 'darwin',
});

function show(u) {
  let pill = document.getElementById('appUpdatePill');
  if (!u || !u.available) { if (pill) pill.remove(); return; }
  if (!pill) {
    pill = document.createElement('button');
    pill.id = 'appUpdatePill';
    pill.type = 'button';
    pill.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483000;padding:10px 16px;border-radius:999px;border:0;'
      + 'background:#e8337c;color:#fff;font:600 13px/1 system-ui,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);cursor:pointer';
    pill.addEventListener('click', () => {
      if (pill.dataset.mac) { ipcRenderer.send('player:open-update'); return; }
      pill.textContent = 'Restarting…'; ipcRenderer.send('player:install-update');
    });
    document.body.appendChild(pill);
  }
  if (u.mac) pill.dataset.mac = '1';
  pill.textContent = u.mac ? `Player ${u.version} is available · Download` : `Player ${u.version} is ready · Restart to update`;
}
ipcRenderer.on('player:update', (_e, u) => {
  if (document.body) show(u); else window.addEventListener('DOMContentLoaded', () => show(u), { once: true });
});
