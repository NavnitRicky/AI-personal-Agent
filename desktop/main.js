const { app, BrowserWindow, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Phase 10 hardening: chat/markdown content is untrusted, so the
  // renderer must never navigate away from the app or open new
  // windows inside Electron. External http(s) links open in the
  // user's real browser instead; everything else is denied.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowed =
      url.startsWith('file://') ||
      url.startsWith('data:text/html') ||
      (process.env.NODE_ENV === 'development' &&
        url.startsWith(process.env.VITE_DEV_URL || 'http://localhost:5173'));
    if (!allowed) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  const devUrl = process.env.VITE_DEV_URL || 'http://localhost:5173';
  if (process.env.NODE_ENV === 'development') {
    win.loadURL(devUrl);
  } else {
    // Packaged layout differs from the source layout: electron-builder
    // copies files to the app root, so main.js sits next to
    // frontend/dist in the package instead of in desktop/. Try the
    // source layout first, then the packaged layout.
    const distIndex =
      [path.join(__dirname, '../frontend/dist/index.html'), path.join(__dirname, 'frontend/dist/index.html')].find((p) =>
        fs.existsSync(p)
      ) || path.join(__dirname, '../frontend/dist/index.html');
    if (!fs.existsSync(distIndex)) {
      // Never open a blank window: tell the user what is missing and
      // how to fix it, in the window and in a dialog.
      dialog.showErrorBox(
        'MyPersonalAI frontend is not built',
        'The desktop app needs the built frontend at frontend/dist/index.html.\n\n' +
          'Run "npm run build" in frontend/ first, then start the desktop app again.\n\n' +
          '(Or run "npm run dev:desktop" to use the development server instead.)'
      );
      win.loadURL(
        'data:text/html;charset=utf-8,' +
          encodeURIComponent(
            '<!DOCTYPE html><html><head><meta charset="utf-8"><title>MyPersonalAI — frontend not built</title>' +
              '<style>body{font-family:system-ui,sans-serif;background:#111827;color:#f9fafb;padding:40px;line-height:1.6}code{background:#1f2937;padding:2px 6px;border-radius:6px}</style></head>' +
              '<body><h1>MyPersonalAI — frontend not built</h1>' +
              '<p>The desktop app needs the built frontend at <code>frontend/dist/index.html</code>.</p>' +
              '<p>Build it first: <code>npm run build</code> in <code>frontend/</code>, then start the desktop app again.</p>' +
              '<p>Or run <code>npm run dev:desktop</code> to use the development server instead.</p>' +
              '</body></html>'
          )
      );
      return;
    }
    win.loadFile(distIndex);
  }
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// macOS: clicking the Dock icon after all windows are closed must
// reopen the window. Without this the app keeps running with no way
// back in (audit issue 11).
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
