'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notch', {
  onStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('notch:status', listener);
    return () => ipcRenderer.removeListener('notch:status', listener);
  },
  openApp: () => ipcRenderer.send('notch:open'),
  setInteractive: (interactive) => ipcRenderer.send('notch:interactive', !!interactive),
});
