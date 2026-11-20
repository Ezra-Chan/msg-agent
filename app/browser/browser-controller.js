'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BrowserLibrary, parseBookmarkHtml, IMPORT_LIMIT } = require('./browser-library');
const { TaskBoardService } = require('../task-board/service');
const { BrowserWindow, Menu, dialog, safeStorage, screen, session, shell } = require('electron');
const { BrowserService } = require('./browser-service');
const { ElectronBrowserAdapter } = require('./electron-browser-adapter');
const { BROWSER_DISPLAY_MODE } = require('./browser-display-mode');
const { createBrowserBridgeServer } = require('./browser-bridge-server');
const { BROWSER_PARTITION, JD_AUTH_PARTITION, JdAuthManager } = require('./jd-auth');
const { installAppPreviewProtocol } = require('./app-preview-protocol');
const {
  setBuiltInBrowserMcpAuthorized,
  setBuiltInBrowserMcpConnection,
} = require('../../lib/browser-mcp-config');

const IPC_METHODS = Object.freeze({
  'browser:open': 'open',
  'browser:close': 'close',
  'browser:createTab': 'createTab',
  'browser:closeTab': 'closeTab',
  'browser:pinTab': 'pinTab',
  'browser:selectTab': 'selectTab',
  'browser:reorderTab': 'reorderTab',
  'browser:navigate': 'navigate',
  'browser:setBounds': 'setBounds',
  'browser:setOverlayOpen': 'setOverlayOpen',
  'browser:back': 'goBack',
  'browser:forward': 'goForward',
  'browser:reload': 'reload',
  'browser:closeOtherTabs': 'closeOtherTabs',
  'browser:closeRightTabs': 'closeRightTabs',
  'browser:stop': 'stop',
  'browser:getState': 'getState',
  'browser:openDevTools': 'openDevTools',
  'browser:setDeviceProfile': 'setDeviceProfile',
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
  'open', 'close', 'createTab', 'closeTab', 'pinTab', 'selectTab', 'reorderTab', 'navigate', 'setBounds', 'setOverlayOpen', 'goBack', 'goForward',
  'reload', 'closeOtherTabs', 'closeRightTabs', 'stop', 'getState', 'openDevTools', 'setDeviceProfile', 'setZoomFactor', 'setAgentAllowed', 'clearDebugData',
]);

function getBrowserWindowState(window) {
  if (!window || window.isDestroyed()) return { windowId: null, visible: false };
  return { windowId: window.id, visible: window.isVisible() };
}

const BOOKMARK_MENU_CHANNEL = 'browser:showBookmarkMenu';
const BOOKMARK_MENU_ACTIONS = new Set(['open', 'edit', 'delete']);
const TAB_MENU_CHANNEL = 'browser:showTabMenu';
const DETACH_TAB_CHANNEL = 'browser:detachTab';
const TRANSFER_TAB_CHANNEL = 'browser:transferTab';

function scaleBrowserBounds(bounds, zoomFactor) {
  const scale = Number(zoomFactor);
  const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    x: Number(bounds?.x || 0) * factor,
    y: Number(bounds?.y || 0) * factor,
    width: Number(bounds?.width || 0) * factor,
    height: Number(bounds?.height || 0) * factor,
  };
}

function bookmarkMenuTemplate(items, sender, depth = 0) {
  if (!Array.isArray(items) || depth > 10) return [];
  return items.slice(0, 500).flatMap((item) => {
    const label = String(item?.title || '').trim().slice(0, 200);
    if (!label) return [];
    const submenu = bookmarkMenuTemplate(item.children, sender, depth + 1);
    if (submenu.length) return [{ label, submenu }];
    if (!BOOKMARK_MENU_ACTIONS.has(item.action) || !item.id) return [];
    return [{
      label,
      click: () => {
        if (!sender.isDestroyed()) sender.send('browser:bookmarkMenuAction', { action: item.action, id: String(item.id) });
      },
    }];
  });
}

function createBrowserController({ ipcMain }) {
  let mainWindow = null;
  let browserWindow = null;
  const detachedBrowserServices = new Map();
  let userDisplayMode = BROWSER_DISPLAY_MODE.HIDDEN;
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
  const library = new BrowserLibrary();
  const taskBoard = new TaskBoardService(jdAuth);
  const userService = new BrowserService(new ElectronBrowserAdapter({ shell, dialog, jdAuth, library }));
  const agentService = new BrowserService(new ElectronBrowserAdapter({ shell, dialog, jdAuth }));
  const serviceScopes = new WeakMap([[userService, 'user'], [agentService, 'agent']]);
  let restored = false;
  let restoring = false;
  const restoreTabs = () => {
    if (restored) return;
    restored = true;
    restoring = true;
    const saved = library.get().openTabs.slice(0, 18);
    for (const tab of saved) userService.createTab(tab.url).catch(() => {});
    restoring = false;
  };
  const configuredBridgePort = Number(process.env.MSG_AGENT_BROWSER_BRIDGE_PORT);
  const bridge = createBrowserBridgeServer(agentService, {
    ...(Number.isInteger(configuredBridgePort) && configuredBridgePort > 0 ? { port: configuredBridgePort } : {}),
    ...(process.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN ? { token: process.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN } : {}),
  });

  const windowForService = (targetService) => {
    if (targetService === agentService) return browserWindow;
    if (targetService === userService) return mainWindow;
    for (const [window, service] of detachedBrowserServices) if (service === targetService) return window;
    return null;
  };
  const getBrowserState = (targetService, state = targetService.getState()) => {
    const windowState = getBrowserWindowState(windowForService(targetService));
    return {
      ...state,
      windowId: windowState.windowId,
      dragScope: serviceScopes.get(targetService) || 'user',
      displayMode: targetService === userService
        ? userDisplayMode
        : (windowState.visible ? BROWSER_DISPLAY_MODE.WINDOW : BROWSER_DISPLAY_MODE.HIDDEN),
    };
  };
  const sendToWindow = (window, channel, payload) => {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
  };
  const ownsPreviewSender = (targetService, sender) => [...targetService.adapter.tabs.values()]
    .some((tab) => tab.appPreview && tab.view.webContents === sender && !sender.isDestroyed() && sender.getURL() === tab.appPreviewUrl);
  const serviceForSender = (sender) => {
    if (browserWindow && !browserWindow.isDestroyed() && sender === browserWindow.webContents) return agentService;
    if (ownsPreviewSender(agentService, sender)) return agentService;
    if (mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents) return userService;
    if (ownsPreviewSender(userService, sender)) return userService;
    for (const [window, service] of detachedBrowserServices) {
      if (!window.isDestroyed() && sender === window.webContents) return service;
      if (ownsPreviewSender(service, sender)) return service;
    }
    return null;
  };
  const serviceForWindowId = (windowId) => {
    const id = Number(windowId);
    if (!Number.isInteger(id)) return null;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.id === id) return userService;
    if (browserWindow && !browserWindow.isDestroyed() && browserWindow.id === id) return agentService;
    for (const [window, service] of detachedBrowserServices) {
      if (!window.isDestroyed() && window.id === id) return service;
    }
    return null;
  };
  const isAllowedSender = (sender) => serviceForSender(sender) !== null;


  const loadBrowserRenderer = (window) => {
    if (process.env.MSG_AGENT_DEV) {
      return window.loadURL('http://localhost:5173/index.html?window=browser');
    }
    return window.loadFile(path.join(__dirname, '../renderer/dist/index.html'), { query: { window: 'browser' } });
  };

  const closeUserBrowser = () => {
    userDisplayMode = BROWSER_DISPLAY_MODE.HIDDEN;
    return getBrowserState(userService, userService.close());
  };

  const closeAgentBrowser = () => {
    const state = agentService.close();
    if (browserWindow && !browserWindow.isDestroyed()) browserWindow.hide();
    return getBrowserState(agentService, state);
  };

  // 最后一个网页页签关闭后整体收起浏览器并回到会话页签，
  // 否则会留下一个没有页签、也无法再用 ⌘W 关掉的空工作区。
  const closeBrowserOnLastTab = (targetService, state) => {
    if (state.tabs.length > 0 || !state.visible) return false;
    if (targetService === agentService) {
      closeAgentBrowser();
      return true;
    }
    if (targetService === userService) {
      closeUserBrowser();
      return true;
    }
    const window = windowForService(targetService);
    if (window && !window.isDestroyed()) {
      setImmediate(() => { if (!window.isDestroyed()) window.close(); });
      return true;
    }
    return false;
  };


  const ensureBrowserWindow = () => {
    if (browserWindow && !browserWindow.isDestroyed()) return browserWindow;

    browserWindow = new BrowserWindow({
      width: 1200,
      height: 820,
      minWidth: 760,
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
      if (agentService.getState().visible && browserWindow && !browserWindow.isDestroyed()) {
        browserWindow.show();
      }
    });
    browserWindow.on('close', (event) => {
      if (destroying) return;
      event.preventDefault();
      closeAgentBrowser();
    });
    browserWindow.once('closed', () => {
      browserWindow = null;
    });
    loadBrowserRenderer(browserWindow).catch((error) => {
      console.error(`[browser] 独立窗口加载失败：${error.message}`);
    });
    return browserWindow;
  };

  const detachTabToWindow = async (sourceService, tabId, point = {}) => {
    const tab = sourceService.getState().tabs.find((item) => item.id === tabId && !item.appPreview);
    if (!tab) throw new Error('浏览器标签页不存在');
    const display = screen.getDisplayNearestPoint({ x: Math.round(Number(point.x) || 0), y: Math.round(Number(point.y) || 0) });
    const workArea = display.workArea;
    const width = Math.min(1200, workArea.width);
    const height = Math.min(820, workArea.height);
    const detachedWindow = new BrowserWindow({
      x: Math.max(workArea.x, Math.min(Math.round(Number(point.x) || workArea.x) - 120, workArea.x + workArea.width - width)),
      y: Math.max(workArea.y, Math.min(Math.round(Number(point.y) || workArea.y) - 20, workArea.y + workArea.height - height)),
      width,
      height,
      minWidth: 760,
      minHeight: 520,
      title: tab.title || '内置浏览器',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (process.platform !== 'darwin') detachedWindow.setMenu(null);
    const detachedService = new BrowserService(new ElectronBrowserAdapter({ shell, dialog, jdAuth, library }));
    serviceScopes.set(detachedService, serviceScopes.get(sourceService) || 'user');
    detachedBrowserServices.set(detachedWindow, detachedService);
    detachedService.setMainWindow(detachedWindow);
    detachedService.setStateListener((state) => {
      if (destroying) return;
      if (closeBrowserOnLastTab(detachedService, state)) return;
      sendToWindow(detachedWindow, 'browser:state', getBrowserState(detachedService, state));
    });
    detachedService.setDebugListener((data) => sendToWindow(detachedWindow, 'browser:debug', data));
    detachedWindow.once('ready-to-show', () => detachedWindow.show());
    detachedWindow.once('closed', () => {
      detachedBrowserServices.delete(detachedWindow);
      detachedService.destroy();
    });
    await loadBrowserRenderer(detachedWindow);
    sourceService.transferTabTo(detachedService, tabId);
    await detachedService.open();
    return getBrowserState(sourceService);
  };

  const transferTabToService = async (targetService, payload = {}, targetTabId = '', position = 'before') => {
    const sourceService = serviceForWindowId(payload.windowId);
    const tabId = String(payload.tabId || '');
    if (!sourceService || !tabId) throw new Error('拖拽的浏览器标签页无效');
    if (serviceScopes.get(sourceService) !== serviceScopes.get(targetService)) throw new Error('任务浏览器与日常浏览器不能互相转移页签');
    if (sourceService === targetService) {
      if (targetTabId && tabId !== targetTabId) sourceService.reorderTab(tabId, targetTabId, position);
      return getBrowserState(targetService);
    }
    sourceService.transferTabTo(targetService, tabId, targetTabId, position);
    await targetService.open();
    const sourceWindow = windowForService(sourceService);
    if (sourceWindow && detachedBrowserServices.has(sourceWindow) && sourceService.getState().tabs.length === 0) {
      setImmediate(() => { if (!sourceWindow.isDestroyed()) sourceWindow.close(); });
    }
    return getBrowserState(targetService);
  };

  const openAgentWindow = async (url) => {
    const window = ensureBrowserWindow();
    agentService.setMainWindow(window);
    window.show();
    window.focus();
    await agentService.open();
    if (url) await agentService.createTab(url);
    return getBrowserState(agentService);
  };

  agentService.setAgentVisibilityHandler(() => openAgentWindow());

  const embedBrowser = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('应用窗口尚未就绪');
    userDisplayMode = BROWSER_DISPLAY_MODE.EMBEDDED;
    userService.setMainWindow(mainWindow);
    mainWindow.show();
    mainWindow.focus();
    restoreTabs();
    return getBrowserState(userService, await userService.open());
  };

  userService.setStateListener((state) => {
    if (destroying) return;
    if (closeBrowserOnLastTab(userService, state)) return;
    if (restored && !restoring && !destroying) {
      try { library.remember(state.tabs); } catch (_) {}
    }
    sendToWindow(mainWindow, 'browser:state', getBrowserState(userService, state));
  });
  userService.setDebugListener((data) => sendToWindow(mainWindow, 'browser:debug', data));
  agentService.setStateListener((state) => {
    if (destroying) return;
    if (closeBrowserOnLastTab(agentService, state)) return;
    setBuiltInBrowserMcpAuthorized(state.visible && state.agentAllowed);
    sendToWindow(browserWindow, 'browser:state', getBrowserState(agentService, state));
  });
  agentService.setDebugListener((data) => sendToWindow(browserWindow, 'browser:debug', data));

  const workspaceMethods = {
    'taskBoard:load': () => taskBoard.load({ force: true }),
    'taskBoard:list': () => taskBoard.load(),
    'taskBoard:lookupRequirement': (payload) => taskBoard.lookupRequirement(payload),
    'taskBoard:updateLocalFields': (payload) => taskBoard.updateLocalFields(payload),
    'taskBoard:upsertCustomTask': (payload) => taskBoard.upsertCustomTask(payload),
    'taskBoard:deleteCustomTask': (payload) => taskBoard.deleteCustomTask(payload),
    'taskBoard:importLocalData': (payload) => taskBoard.importLocalData(payload),
    'browser:library': () => library.get(),
    'browser:updateLibrary': (payload) => library.update(payload),
    'browser:chromeProfiles': () => library.profiles(),
    'browser:importBookmarks': (items) => library.import(items),
    'browser:previewBookmarks': async (profileId) => {
      if (profileId) return library.readChrome(profileId);
      const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: 'Chrome 书签 HTML', extensions: ['html', 'htm'] }] });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (fs.statSync(file).size > IMPORT_LIMIT) throw new Error('书签文件超过 10 MB');
      return parseBookmarkHtml(fs.readFileSync(file, 'utf8'));
    },
  };
  for (const [channel, handler] of Object.entries(workspaceMethods)) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的工作台调用' };
      try { return { ok: true, data: await handler(...args) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
  }

  ipcMain.handle(BOOKMARK_MENU_CHANNEL, async (event, payload) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的书签菜单调用' };
    const template = bookmarkMenuTemplate(payload?.items, event.sender);
    if (!template.length) return { ok: true, data: false };
    const window = BrowserWindow.fromWebContents(event.sender) || getParentWindow();
    if (!window || window.isDestroyed()) return { ok: false, error: '浏览器窗口不可用' };
    return new Promise((resolve) => {
      Menu.buildFromTemplate(template).popup({
        window,
        x: Math.max(0, Math.round(Number(payload?.x) || 0)),
        y: Math.max(0, Math.round(Number(payload?.y) || 0)),
        callback: () => resolve({ ok: true, data: true }),
      });
    });
  });

  ipcMain.handle(TAB_MENU_CHANNEL, async (event, payload) => {
    if (!isAllowedSender(event.sender)) return { ok: false, error: '无效的页签菜单调用' };
    const targetService = serviceForSender(event.sender);
    const tabId = String(payload?.tabId || '');
    const tab = targetService.getState().tabs.find((item) => item.id === tabId && !item.appPreview);
    if (!tab) return { ok: false, error: '浏览器标签页不存在' };
    const window = BrowserWindow.fromWebContents(event.sender) || getParentWindow();
    if (!window || window.isDestroyed()) return { ok: false, error: '浏览器窗口不可用' };
    const run = (action) => Promise.resolve().then(action).catch((error) => {
      console.error(`[browser] 页签菜单操作失败：${error.message}`);
    });
    const template = [
      { label: '重新加载', click: () => run(() => targetService.reload(tabId)) },
      { label: '复制', click: () => run(() => targetService.createTab({ url: tab.url === 'about:blank' ? '' : tab.url, incognito: tab.incognito })) },
      { label: tab.pinned ? '取消固定' : '固定', click: () => run(() => targetService.pinTab(tabId, !tab.pinned)) },
      { type: 'separator' },
      { label: '关闭', click: () => run(() => targetService.closeTab(tabId)) },
      { label: '关闭其他页签', click: () => run(() => targetService.closeOtherTabs(tabId)) },
      { label: '关闭右侧页签', click: () => run(() => targetService.closeRightTabs(tabId)) },
    ];
    return new Promise((resolve) => {
      Menu.buildFromTemplate(template).popup({
        window,
        x: Math.max(0, Math.round(Number(payload?.x) || 0)),
        y: Math.max(0, Math.round(Number(payload?.y) || 0)),
        callback: () => resolve({ ok: true, data: true }),
      });
    });
  });

  for (const [channel, method] of Object.entries(IPC_METHODS)) {
    ipcMain.handle(channel, async (event, ...args) => {
      const targetService = serviceForSender(event.sender);
      if (!targetService) return { ok: false, error: '无效的浏览器调用' };
      try {
        if (method === 'close') {
          return { ok: true, state: targetService === agentService ? closeAgentBrowser() : closeUserBrowser() };
        }
        if (method === 'createTab' && targetService === userService) restoreTabs();
        const methodArgs = method === 'setBounds'
          ? [scaleBrowserBounds(args[0], event.sender.getZoomFactor?.())]
          : args;
        const result = await targetService[method](...methodArgs);
        return STATE_METHODS.has(method)
          ? { ok: true, state: getBrowserState(targetService, result) }
          : { ok: true, data: result, state: getBrowserState(targetService) };
      } catch (error) {
        return { ok: false, error: error.message, state: getBrowserState(targetService) };
      }
    });
  }

  ipcMain.handle(DETACH_TAB_CHANNEL, async (event, tabId, point) => {
    const sourceService = serviceForSender(event.sender);
    if (!sourceService) return { ok: false, error: '无效的浏览器调用' };
    try { return { ok: true, state: await detachTabToWindow(sourceService, tabId, point) }; }
    catch (error) { return { ok: false, error: error.message, state: getBrowserState(sourceService) }; }
  });
  ipcMain.handle(TRANSFER_TAB_CHANNEL, async (event, payload, targetTabId, position) => {
    const targetService = serviceForSender(event.sender);
    if (!targetService) return { ok: false, error: '无效的浏览器调用' };
    try { return { ok: true, state: await transferTabToService(targetService, payload, targetTabId, position) }; }
    catch (error) { return { ok: false, error: error.message, state: getBrowserState(targetService) }; }
  });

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
      return { ok: true, state: await openAgentWindow(url) };
    } catch (error) {
      return { ok: false, error: error.message, state: getBrowserState(agentService) };
    }
  });
  ipcMain.handle(WINDOW_IPC_METHODS.EMBED, async (event) => {
    if (serviceForSender(event.sender) !== userService) return { ok: false, error: '验收浏览器不能移入主窗口' };
    try {
      return { ok: true, state: await embedBrowser() };
    } catch (error) {
      return { ok: false, error: error.message, state: getBrowserState(userService) };
    }
  });
  ipcMain.handle(WINDOW_IPC_METHODS.CLOSE, (event) => {
    const targetService = serviceForSender(event.sender);
    if (!targetService) return { ok: false, error: '无效的浏览器调用' };
    return { ok: true, state: targetService === agentService ? closeAgentBrowser() : closeUserBrowser() };
  });

  return {
    async start() {
      const browserSession = session.fromPartition(BROWSER_PARTITION);
      await installAppPreviewProtocol(browserSession);
      jdAuth.setSessions({
        authSession: session.fromPartition(JD_AUTH_PARTITION),
        browserSession,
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
    loadTaskBoard(options) {
      return taskBoard.load(options);
    },
    updateTaskBoardLocalFields(payload) {
      return taskBoard.updateLocalFields(payload);
    },
    openAgentWindow(url) {
      return openAgentWindow(url);
    },
    openWindow(url) {
      return openAgentWindow(url);
    },
    setMainWindow(window) {
      mainWindow = window;
      userService.setMainWindow(window);
      restoreTabs();
    },
    destroy() {
      destroying = true;
      setBuiltInBrowserMcpConnection(null);
      setBuiltInBrowserMcpAuthorized(false);
      bridge.stop().catch(() => {});
      jdAuth.destroy();
      userService.destroy();
      agentService.destroy();
      for (const [window, service] of detachedBrowserServices) {
        service.destroy();
        if (!window.isDestroyed()) window.destroy();
      }
      detachedBrowserServices.clear();
      if (browserWindow && !browserWindow.isDestroyed()) browserWindow.destroy();
      browserWindow = null;
      for (const channel of [
        ...Object.keys(IPC_METHODS),
        ...Object.values(WINDOW_IPC_METHODS),
        ...Object.values(AUTH_IPC_METHODS),
        ...Object.keys(workspaceMethods),
        BOOKMARK_MENU_CHANNEL,
        TAB_MENU_CHANNEL,
        DETACH_TAB_CHANNEL,
        TRANSFER_TAB_CHANNEL,
      ]) {
        ipcMain.removeHandler(channel);
      }
    },
  };
}

module.exports = { AUTH_IPC_METHODS, createBrowserController, getBrowserWindowState, IPC_METHODS, scaleBrowserBounds, WINDOW_IPC_METHODS };
