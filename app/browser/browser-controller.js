'use strict';

const path = require('path');
const { BrowserWindow, dialog, safeStorage, session, shell } = require('electron');
const { BrowserService } = require('./browser-service');
const { ElectronBrowserAdapter } = require('./electron-browser-adapter');
const { BROWSER_DISPLAY_MODE } = require('./browser-display-mode');
const { createBrowserBridgeServer } = require('./browser-bridge-server');
const { BROWSER_PARTITION, JD_AUTH_PARTITION, JdAuthManager } = require('./jd-auth');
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

const WINDOW_IPC_METHODS = Object.freeze({
  OPEN: 'browser:openWindow',
  EMBED: 'browser:embed',
  CLOSE: 'browser:closeWindow',
});

const AUTH_IPC_METHODS = Object.freeze({
  GET_USER_INFO: 'auth:getUserInfo',
  GET_STATUS: 'auth:getStatus',
  LOGIN: 'auth:login',
  LOGOUT: 'auth:logout',
});

const STATE_METHODS = new Set([
  'open', 'close', 'createTab', 'closeTab', 'selectTab', 'navigate', 'setBounds', 'goBack', 'goForward',
  'reload', 'stop', 'getState', 'openDevTools', 'setZoomFactor', 'setAgentAllowed', 'clearDebugData',
]);

function createBrowserController({ ipcMain }) {
  let mainWindow = null;
  let browserWindow = null;
  let displayMode = BROWSER_DISPLAY_MODE.HIDDEN;
  let destroying = false;
  const getParentWindow = () => {
    if (browserWindow && !browserWindow.isDestroyed() && browserWindow.isVisible()) return browserWindow;
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    return null;
  };
  const jdAuth = new JdAuthManager({
    BrowserWindow,
    safeStorage,
    getParentWindow,
  });
  const service = new BrowserService(new ElectronBrowserAdapter({ shell, dialog, jdAuth }));
  const configuredBridgePort = Number(process.env.MSG_AGENT_BROWSER_BRIDGE_PORT);
  const bridge = createBrowserBridgeServer(service, {
    ...(Number.isInteger(configuredBridgePort) && configuredBridgePort > 0 ? { port: configuredBridgePort } : {}),
    ...(process.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN ? { token: process.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN } : {}),
  });

  const getBrowserState = (state = service.getState()) => ({ ...state, displayMode });

  const sendToRenderers = (channel, payload) => {
    for (const window of [mainWindow, browserWindow]) {
      if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
    }
  };

  const isAllowedSender = (sender) => [mainWindow, browserWindow]
    .some((window) => window && !window.isDestroyed() && sender === window.webContents);

  const loadBrowserRenderer = (window) => {
    if (process.env.MSG_AGENT_DEV) {
      return window.loadURL('http://localhost:5173/index.html?window=browser');
    }
    return window.loadFile(path.join(__dirname, '../renderer/dist/index.html'), { query: { window: 'browser' } });
  };

  const closeBrowser = () => {
    displayMode = BROWSER_DISPLAY_MODE.HIDDEN;
    const state = service.close();
    if (browserWindow && !browserWindow.isDestroyed()) browserWindow.hide();
    return getBrowserState(state);
  };

  const ensureBrowserWindow = () => {
    if (browserWindow && !browserWindow.isDestroyed()) return browserWindow;

    browserWindow = new BrowserWindow({
      width: 1200,
      height: 820,
      minWidth: 300,
      minHeight: 520,
      title: '内置浏览器',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (process.platform !== 'darwin') browserWindow.setMenu(null);

    browserWindow.once('ready-to-show', () => {
      if (displayMode === BROWSER_DISPLAY_MODE.WINDOW && browserWindow && !browserWindow.isDestroyed()) {
        browserWindow.show();
      }
    });
    browserWindow.on('close', (event) => {
      if (destroying) return;
      event.preventDefault();
      closeBrowser();
    });
    browserWindow.once('closed', () => {
      browserWindow = null;
    });
    loadBrowserRenderer(browserWindow).catch((error) => {
      console.error(`[browser] 独立窗口加载失败：${error.message}`);
    });
    return browserWindow;
  };

  const openBrowserWindow = async (url) => {
    const window = ensureBrowserWindow();
    displayMode = BROWSER_DISPLAY_MODE.WINDOW;
    service.setMainWindow(window);
    window.show();
    window.focus();
    return getBrowserState(await service.open(url));
  };

  service.setAgentVisibilityHandler(() => openBrowserWindow());

  const embedBrowser = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('应用窗口尚未就绪');
    displayMode = BROWSER_DISPLAY_MODE.EMBEDDED;
    service.setMainWindow(mainWindow);
    if (browserWindow && !browserWindow.isDestroyed()) browserWindow.hide();
    mainWindow.show();
    mainWindow.focus();
    return getBrowserState(await service.open());
  };

  service.setStateListener((state) => {
    setBuiltInBrowserMcpAuthorized(state.visible && state.agentAllowed);
    sendToRenderers('browser:state', getBrowserState(state));
  });
  service.setDebugListener((data) => sendToRenderers('browser:debug', data));

  for (const [channel, method] of Object.entries(IPC_METHODS)) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的浏览器调用' };
      try {
        if (method === 'close') return { ok: true, state: closeBrowser() };
        const result = await service[method](...args);
        return STATE_METHODS.has(method)
          ? { ok: true, state: getBrowserState(result) }
          : { ok: true, data: result, state: getBrowserState() };
      } catch (error) {
        return { ok: false, error: error.message, state: getBrowserState() };
      }
    });
  }

  ipcMain.handle(AUTH_IPC_METHODS.GET_USER_INFO, async (event) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的登录信息调用' };
    try {
      return { ok: true, userInfo: await jdAuth.getUserInfo() };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle(AUTH_IPC_METHODS.GET_STATUS, async (event) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的登录状态调用' };
    try {
      return { ok: true, ...await jdAuth.getStatus() };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle(AUTH_IPC_METHODS.LOGIN, async (event) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的登录调用' };
    try {
      const loggedIn = await jdAuth.login();
      return { ok: loggedIn, loggedIn, userInfo: loggedIn ? await jdAuth.getUserInfo() : null };
    } catch (error) {
      return { ok: false, loggedIn: false, error: error.message };
    }
  });

  ipcMain.handle(AUTH_IPC_METHODS.LOGOUT, async (event) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的退出登录调用' };
    try {
      await jdAuth.logout();
      return { ok: true, loggedIn: false, userInfo: null };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle(WINDOW_IPC_METHODS.OPEN, async (event, url) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的浏览器调用' };
    try {
      return { ok: true, state: await openBrowserWindow(url) };
    } catch (error) {
      return { ok: false, error: error.message, state: getBrowserState() };
    }
  });
  ipcMain.handle(WINDOW_IPC_METHODS.EMBED, async (event) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的浏览器调用' };
    try {
      return { ok: true, state: await embedBrowser() };
    } catch (error) {
      return { ok: false, error: error.message, state: getBrowserState() };
    }
  });
  ipcMain.handle(WINDOW_IPC_METHODS.CLOSE, (event) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的浏览器调用' };
    return { ok: true, state: closeBrowser() };
  });

  return {
    async start() {
      jdAuth.setSessions({
        authSession: session.fromPartition(JD_AUTH_PARTITION),
        browserSession: session.fromPartition(BROWSER_PARTITION),
      });
      await jdAuth.start();
      const info = await bridge.start();
      setBuiltInBrowserMcpConnection(info);
    },
    ensureJdLogin(returnUrl) {
      return jdAuth.ensureLogin(returnUrl);
    },
    getJdAuthHeaders(url) {
      return jdAuth.getAuthHeaders(url);
    },
    fetchJd(url, options) {
      return jdAuth.fetch(url, options);
    },
    openWindow(url) {
      return openBrowserWindow(url);
    },
    setMainWindow(window) {
      mainWindow = window;
      if (displayMode !== BROWSER_DISPLAY_MODE.WINDOW) service.setMainWindow(window);
    },
    destroy() {
      destroying = true;
      setBuiltInBrowserMcpConnection(null);
      setBuiltInBrowserMcpAuthorized(false);
      bridge.stop().catch(() => {});
      jdAuth.destroy();
      service.destroy();
      if (browserWindow && !browserWindow.isDestroyed()) browserWindow.destroy();
      browserWindow = null;
      for (const channel of [
        ...Object.keys(IPC_METHODS),
        ...Object.values(WINDOW_IPC_METHODS),
        ...Object.values(AUTH_IPC_METHODS),
      ]) {
        ipcMain.removeHandler(channel);
      }
    },
  };
}

module.exports = { AUTH_IPC_METHODS, createBrowserController, IPC_METHODS, WINDOW_IPC_METHODS };
