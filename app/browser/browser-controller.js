'use strict';

const { dialog, shell } = require('electron');
const { BrowserService } = require('./browser-service');
const { ElectronBrowserAdapter } = require('./electron-browser-adapter');
const { createBrowserBridgeServer } = require('./browser-bridge-server');
const {
  setBuiltInBrowserMcpAuthorized,
  setBuiltInBrowserMcpConnection,
} = require('../../lib/browser-mcp-config');

const IPC_METHODS = Object.freeze({
  'browser:open': 'open',
  'browser:close': 'close',
  'browser:createTab': 'createTab',
  'browser:closeTab': 'closeTab',
  'browser:selectTab': 'selectTab',
  'browser:navigate': 'navigate',
  'browser:setBounds': 'setBounds',
  'browser:back': 'goBack',
  'browser:forward': 'goForward',
  'browser:reload': 'reload',
  'browser:stop': 'stop',
  'browser:getState': 'getState',
  'browser:openDevTools': 'openDevTools',
  'browser:setZoomFactor': 'setZoomFactor',
  'browser:setAgentAllowed': 'setAgentAllowed',
  'browser:clearDebugData': 'clearDebugData',
  'browser:getConsoleLogs': 'getConsoleLogs',
  'browser:getRequests': 'getRequests',
  'browser:getResponseBody': 'getResponseBody',
  'browser:takeScreenshot': 'takeScreenshot',
  'browser:getPageSnapshot': 'getPageSnapshot',
});

const STATE_METHODS = new Set([
  'open', 'close', 'createTab', 'closeTab', 'selectTab', 'navigate', 'setBounds', 'goBack', 'goForward',
  'reload', 'stop', 'getState', 'openDevTools', 'setZoomFactor', 'setAgentAllowed', 'clearDebugData',
]);

function createBrowserController({ ipcMain }) {
  const service = new BrowserService(new ElectronBrowserAdapter({ shell, dialog }));
  const bridge = createBrowserBridgeServer(service);
  let mainWindow = null;

  service.setStateListener((state) => {
    setBuiltInBrowserMcpAuthorized(state.visible && state.agentAllowed);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('browser:state', state);
  });
  service.setDebugListener((data) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('browser:debug', data);
  });

  for (const [channel, method] of Object.entries(IPC_METHODS)) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
        return { ok: false, error: '无效的浏览器调用' };
      }
      try {
        const result = await service[method](...args);
        return STATE_METHODS.has(method)
          ? { ok: true, state: result }
          : { ok: true, data: result, state: service.getState() };
      } catch (error) {
        return { ok: false, error: error.message, state: service.getState() };
      }
    });
  }

  return {
    async start() {
      const info = await bridge.start();
      setBuiltInBrowserMcpConnection(info);
    },
    setMainWindow(window) {
      mainWindow = window;
      service.setMainWindow(window);
    },
    destroy() {
      setBuiltInBrowserMcpConnection(null);
      setBuiltInBrowserMcpAuthorized(false);
      bridge.stop().catch(() => {});
      service.destroy();
      for (const channel of Object.keys(IPC_METHODS)) ipcMain.removeHandler(channel);
    },
  };
}

module.exports = { createBrowserController, IPC_METHODS };
