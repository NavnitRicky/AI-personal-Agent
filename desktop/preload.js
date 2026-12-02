const { contextBridge } = require('electron');

// Safe bridge — expose only what the renderer needs, no Node access.
contextBridge.exposeInMainWorld('api', {
  appName: 'MyPersonalAI',
  platform: process.platform,
});
