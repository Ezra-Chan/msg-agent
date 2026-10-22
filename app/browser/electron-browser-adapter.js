'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { Menu, WebContentsView } = require('electron');
const { attachSelectionCopyMenu } = require('../selection-copy-menu');
const { isAllowedExternalUrl, isWebUrl } = require('./browser-url');
const { BROWSER_PARTITION, isJdLoginUrl, isJdUrl } = require('./jd-auth');
const { PRODUCT_PREVIEW_RENDERER_URL } = require('./app-preview-protocol');
const { defaultProfile: DEFAULT_DEVICE_PROFILE, initialProfile: INITIAL_DEVICE_PROFILE, customProfile: CUSTOM_DEVICE_PROFILE, maxDimension: MAX_DEVICE_DIMENSION, profiles: DEVICE_PROFILES } = require('./device-profiles.json');

function sortedTabIds(tabs) {
  return [...tabs.values()]
    .sort((left, right) => Number(right.pinned === true) - Number(left.pinned === true))
    .map((tab) => tab.id);
}

function isJdNavigationReturn(url, target) {
  try {
    return new URL(url).hostname === new URL(target).hostname;
  } catch (_) {
    return false;
  }
}

function isBulkCloseProtected(tab) {
  return !tab || tab.pinned === true || tab.appPreview === true;
}

const EMPTY_PAGE_URL = 'about:blank';
const MAX_CONSOLE_LOGS = 500;
const MAX_REQUESTS = 1000;
const MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024;
const MAX_CACHED_RESPONSE_BODY_BYTES = 20 * 1024 * 1024;
const JD_AUTH_FAILURE_STATUSES = new Set([401, 403]);
const NAVIGATION_ABORTED_ERROR_CODE = 'ERR_ABORTED';
const NAVIGATION_ABORTED_ERROR_NUMBER = -3;
const NETWORK_TOTAL_BUFFER_BYTES = 50 * 1024 * 1024;
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const MAX_TABS = 20;
const REDACTED = '[已脱敏]';
const SENSITIVE_HEADER = /(?:authorization|cookie|token|secret|password|passwd|api[-_]?key|access[-_]?key)/i;
const SENSITIVE_QUERY = /(?:token|password|passwd|secret|authorization|api[_-]?key|access[_-]?key)/i;
const CONSOLE_LEVELS = ['verbose', 'info', 'warning', 'error'];

function boundedPush(items, item, limit) {
  items.push(item);
  if (items.length > limit) items.splice(0, items.length - limit);
}

function sanitizeHeaders(headers = {}) {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [
    key,
    SENSITIVE_HEADER.test(key) ? REDACTED : value,
  ]));
}

function sanitizeUrl(input) {
  try {
    const url = new URL(input);
    for (const key of url.searchParams.keys()) {
      if (SENSITIVE_QUERY.test(key)) url.searchParams.set(key, REDACTED);
    }
    return url.toString();
  } catch (_) {
    return String(input || '');
  }
}

function normalizeConsoleLevel(level) {
  if (Number.isInteger(level)) return CONSOLE_LEVELS[level] || 'info';
  const value = String(level || 'info').toLowerCase();
  return value === 'warn' ? 'warning' : value;
}

function parseKeyInput(input) {
  const parts = String(input || '').split('+').map((part) => part.trim()).filter(Boolean);
  const keyCode = parts.pop() || '';
  const modifierMap = {
    alt: 'alt',
    control: 'control',
    ctrl: 'control',
    command: 'meta',
    cmd: 'meta',
    meta: 'meta',
    shift: 'shift',
  };
  const modifiers = parts.map((part) => modifierMap[part.toLowerCase()]).filter(Boolean);
  return { keyCode, modifiers: [...new Set(modifiers)] };
}

function isNavigationAborted(error) {
  return error?.code === NAVIGATION_ABORTED_ERROR_CODE || error?.errno === NAVIGATION_ABORTED_ERROR_NUMBER;
}

class ElectronBrowserAdapter {
  constructor({ shell, dialog, jdAuth = null, library = null }) {
    this.shell = shell;
    this.dialog = dialog;
    this.jdAuth = jdAuth;
    this.library = library;
    this.privatePartition = null;
    this.mainWindow = null;
    this.tabs = new Map();
    this.activeTabId = null;
    this.attached = false;
    this.bounds = null;
    this.tabSequence = 0;
    this.appPreviewTabId = null;
    this.configuredSessions = new WeakSet();
    this.onStateChange = () => {};
    this.onDebugChange = () => {};
  }

  setStateListener(listener) {
    this.onStateChange = typeof listener === 'function' ? listener : () => {};
  }

  setDebugListener(listener) {
    this.onDebugChange = typeof listener === 'function' ? listener : () => {};
  }

  setMainWindow(mainWindow) {
    if (this.mainWindow === mainWindow) return;
    this.detachViews();
    this.mainWindow = mainWindow;
    mainWindow?.once('closed', () => {
      if (this.mainWindow !== mainWindow) return;
      this.detachViews();
    this.mainWindow = null;
    this.attached = false;
    this.overlayOpen = false;
      this.emitState();
    });
    if (this.attached) this.attachActiveView();
  }

  ensureWindow() {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) throw new Error('应用窗口尚未就绪');
  }

  createTabRecord({ appPreview = false, incognito = false } = {}) {
    this.ensureWindow();
    if (this.tabs.size >= MAX_TABS) throw new Error(`最多只能打开 ${MAX_TABS} 个标签页`);
    const id = `tab-${Date.now()}-${++this.tabSequence}`;
    if (incognito && !this.privatePartition) this.privatePartition = `msg-agent-private-${randomUUID()}`;
    const view = new WebContentsView({
      webPreferences: {
        partition: incognito ? this.privatePartition : BROWSER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        ...(appPreview ? { preload: path.join(__dirname, '../preload.js') } : {}),
      },
    });
    const tab = {
      id,
      view,
      consoleLogs: [],
      requests: new Map(),
      requestOrder: [],
      responseBodies: new Map(),
      responseBodyPromises: new Map(),
      responseBodyBytes: 0,
      snapshotRefs: new Map(),
      agentAllowed: !incognito,
      incognito,
      lastError: '',
      debuggerListenersBound: false,
      viewListeners: [],
      debuggerListeners: [],
      partition: incognito ? this.privatePartition : BROWSER_PARTITION,
      jdNavigationAllowed: false,
      jdNavigationTarget: '',
      jdAuthRecoveryAttempted: false,
      jdAuthRecoveryPromise: null,
      jdSsoAttempted: false,
      jdSsoReturned: false,
      appPreview,
      appPreviewUrl: '',
      faviconUrl: '',
      lastVisitedUrl: '',
      deviceProfile: DEFAULT_DEVICE_PROFILE,
      deviceSize: null,
      navigationAttempt: 0,
      httpsFallbackPending: false,
    };
    this.tabs.set(id, tab);
    this.bindView(tab);
    return tab;
  }

  ensureActiveTab() {
    let tab = this.tabs.get(this.activeTabId);
    if (!tab || tab.view.webContents.isDestroyed()) {
      tab = this.createTabRecord();
      this.activeTabId = tab.id;
    }
    return tab;
  }

  bindView(tab) {
    const { view } = tab;
    const webContents = view.webContents;
    const on = (event, listener) => {
      webContents.on(event, listener);
      tab.viewListeners.push([event, listener]);
    };
    view.setBackgroundColor('#ffffff');
    this.configureSession(webContents.session);
    tab.selectionCopyCleanup = attachSelectionCopyMenu(webContents, { Menu, getWindow: () => this.mainWindow });
    on('close', () => {
      if (this.tabs.get(tab.id) === tab) this.closeTab(tab.id, { closeWebContents: false });
    });
    on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F12') {
        event.preventDefault();
        webContents.openDevTools({ mode: 'detach' });
        return;
      }
      if (tab.appPreview) return;
      if (!(input.meta || input.control)) return;
      const key = String(input.key).toLowerCase();
      if (key === 'l') {
        event.preventDefault();
        this.mainWindow?.webContents?.send('browser:focusAddress');
      } else if (key === 'w') {
        event.preventDefault();
        this.closeTab(tab.id);
      } else if (input.meta && key === 'n') {
        event.preventDefault();
        this.createTab('', { incognito: input.shift }).catch(() => {});
      }
    });
    webContents.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) this.createTab(url, { incognito: tab.incognito }).catch(() => {});
      else if (isAllowedExternalUrl(url)) this.shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    const guardNavigation = (event, url, isRedirect = false) => {
      if (url === EMPTY_PAGE_URL) return;
      if (tab.appPreview) {
        if (url === tab.appPreviewUrl) return;
        event.preventDefault();
        if (isWebUrl(url)) this.createTab(url).catch(() => {});
        else if (isAllowedExternalUrl(url)) this.shell.openExternal(url).catch(() => {});
        return;
      }
      if (!tab.incognito && this.jdAuth && isJdUrl(url)) {
        if (isJdLoginUrl(url) && tab.jdNavigationTarget) {
          if (tab.jdSsoReturned) {
            event.preventDefault();
            tab.lastError = '京东单点登录后仍未获得页面访问权限，请检查登录状态后重试';
            this.emitState();
            return;
          }
          if (!isRedirect || tab.jdAuthRecoveryAttempted || tab.jdSsoAttempted) {
            tab.jdSsoAttempted = true;
            return;
          }
          event.preventDefault();
          this.recoverJdNavigation(tab).catch((error) => {
            tab.lastError = error.message;
            this.emitState();
          });
          return;
        }
        if (tab.jdSsoAttempted) {
          tab.jdSsoReturned ||= isJdNavigationReturn(url, tab.jdNavigationTarget);
          return;
        }
        if (tab.jdNavigationAllowed) return;
        event.preventDefault();
        this.loadTabUrl(tab, url).catch((error) => {
          tab.lastError = error.message;
          this.emitState();
        });
        return;
      }
      if (isWebUrl(url)) return;
      event.preventDefault();
      if (isAllowedExternalUrl(url)) this.shell.openExternal(url).catch(() => {});
    };
    on('will-navigate', (event, url) => guardNavigation(event, url));
    on('will-redirect', (event, url) => guardNavigation(event, url, true));
    on('did-start-loading', () => {
      tab.lastError = '';
      tab.snapshotRefs.clear();
      this.emitState();
    });
    on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame === false || isInPlace) return;
      tab.faviconUrl = '';
      this.emitState();
    });
    on('did-stop-loading', () => {
      if (this.attached && this.activeTabId === tab.id) this.attachActiveView();
      this.emitState();
    });
    const recordVisit = (_event, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      const currentUrl = webContents.getURL();
      if (currentUrl === tab.lastVisitedUrl) return;
      tab.lastVisitedUrl = currentUrl;
      if (tab.jdSsoAttempted && tab.jdNavigationTarget) {
        tab.jdSsoReturned ||= isJdNavigationReturn(currentUrl, tab.jdNavigationTarget);
      }
      if (!tab.incognito && !tab.appPreview) {
        try { this.library?.visit({ url: currentUrl, title: webContents.getTitle() }); } catch (_) {}
      }
      this.emitState();
    };
    on('did-navigate', recordVisit);
    on('did-navigate-in-page', recordVisit);
    on('page-title-updated', () => this.emitState());
    on('page-favicon-updated', (_event, favicons) => {
      tab.faviconUrl = Array.isArray(favicons) ? String(favicons.find(Boolean) || '') : '';
      this.emitState();
    });
    on('render-process-gone', (_event, details) => {
      tab.lastError = `页面进程异常退出：${details.reason}`;
      this.emitState();
    });
    on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      if (tab.httpsFallbackPending) return;
      tab.lastError = `页面加载失败：${description}`;
      this.emitState();
    });
    on('console-message', (_event, level, message, line, sourceId) => {
      if (tab.incognito) return;
      const details = typeof level === 'object' ? level : { level, message, lineNumber: line, sourceId };
      boundedPush(tab.consoleLogs, {
        id: `${Date.now()}-${tab.consoleLogs.length}`,
        level: normalizeConsoleLevel(details.level),
        message: String(details.message || ''),
        source: String(details.sourceId || ''),
        line: Number(details.lineNumber || 0),
        timestamp: Date.now(),
      }, MAX_CONSOLE_LOGS);
      this.emitDebug(tab);
    });
    on('devtools-closed', () => this.attachDebugger(tab));
    on('destroyed', () => {
      if (this.activeTabId === tab.id) this.activeTabId = null;
      this.tabs.delete(tab.id);
      this.emitState();
    });
    this.attachDebugger(tab);
  }

  unbindView(tab) {
    const webContents = tab.view.webContents;
    tab.selectionCopyCleanup?.();
    tab.selectionCopyCleanup = null;
    for (const [event, listener] of tab.viewListeners || []) webContents.removeListener(event, listener);
    for (const [event, listener] of tab.debuggerListeners || []) webContents.debugger.removeListener(event, listener);
    tab.viewListeners = [];
    tab.debuggerListeners = [];
    tab.debuggerListenersBound = false;
  }

  configureSession(browserSession) {
    if (this.configuredSessions.has(browserSession)) return;
    this.configuredSessions.add(browserSession);
    browserSession.setPermissionCheckHandler(() => false);
    browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    browserSession.on('will-download', (_event, item) => {
      item.pause();
      this.dialog.showSaveDialog(this.mainWindow, {
        title: '确认网页下载',
        defaultPath: item.getFilename(),
      }).then((result) => {
        if (result.canceled || !result.filePath) {
          item.cancel();
          return;
        }
        item.setSavePath(result.filePath);
        item.resume();
      }).catch(() => item.cancel());
    });
  }

  attachDebugger(tab) {
    if (tab.incognito) return;
    const webContents = tab.view.webContents;
    if (webContents.isDestroyed()) return;
    try {
      if (!webContents.debugger.isAttached()) {
        webContents.debugger.attach('1.3');
        webContents.debugger.sendCommand('Network.enable', {
          maxTotalBufferSize: NETWORK_TOTAL_BUFFER_BYTES,
          maxResourceBufferSize: MAX_RESPONSE_BODY_BYTES,
        }).catch(() => {});
        webContents.debugger.sendCommand('Page.enable').catch(() => {});
      }
      if (!tab.debuggerListenersBound) {
        tab.debuggerListenersBound = true;
        const messageListener = (_event, method, params) => this.handleDebuggerMessage(tab, method, params);
        const detachListener = () => this.emitState();
        tab.debuggerListeners = [['message', messageListener], ['detach', detachListener]];
        webContents.debugger.on('message', messageListener);
        webContents.debugger.on('detach', detachListener);
      }
    } catch (_) {}
  }

  handleDebuggerMessage(tab, method, params = {}) {
    if (method === 'Network.requestWillBeSent') {
      const request = params.request || {};
      const item = {
        id: params.requestId,
        method: request.method || 'GET',
        url: sanitizeUrl(request.url || ''),
        type: params.type || '',
        status: null,
        requestHeaders: sanitizeHeaders(request.headers),
        responseHeaders: {},
        startedAt: Date.now(),
        duration: null,
        size: null,
        error: '',
      };
      this.deleteCachedResponseBody(tab, params.requestId);
      tab.responseBodyPromises.delete(params.requestId);
      if (!tab.requests.has(params.requestId)) tab.requestOrder.push(params.requestId);
      tab.requests.set(params.requestId, item);
      while (tab.requestOrder.length > MAX_REQUESTS) {
        const expiredRequestId = tab.requestOrder.shift();
        tab.requests.delete(expiredRequestId);
        this.deleteCachedResponseBody(tab, expiredRequestId);
        tab.responseBodyPromises.delete(expiredRequestId);
      }
      this.emitDebug(tab);
      return;
    }
    const item = tab.requests.get(params.requestId);
    if (!item) return;
    if (method === 'Network.responseReceived') {
      const response = params.response || {};
      Object.assign(item, {
        status: response.status,
        statusText: response.statusText || '',
        mimeType: response.mimeType || '',
        responseHeaders: sanitizeHeaders(response.headers),
        remoteIPAddress: response.remoteIPAddress || '',
      });
      if (params.type === 'Document' && JD_AUTH_FAILURE_STATUSES.has(response.status) && isJdUrl(response.url || '')) {
        this.recoverJdNavigation(tab).catch((error) => {
          tab.lastError = error.message;
          this.emitState();
        });
      }
    } else if (method === 'Network.loadingFinished') {
      item.duration = Date.now() - item.startedAt;
      item.size = Number(params.encodedDataLength || 0);
      if (item.size <= MAX_RESPONSE_BODY_BYTES) this.cacheResponseBody(tab, params.requestId).catch(() => {});
    } else if (method === 'Network.loadingFailed') {
      item.duration = Date.now() - item.startedAt;
      item.error = params.errorText || '请求失败';
    } else {
      return;
    }
    this.emitDebug(tab);
  }

  deleteCachedResponseBody(tab, requestId) {
    const cached = tab.responseBodies.get(requestId);
    if (cached) tab.responseBodyBytes -= cached.size;
    tab.responseBodies.delete(requestId);
  }

  storeResponseBody(tab, requestId, responseBody) {
    this.deleteCachedResponseBody(tab, requestId);
    tab.responseBodies.set(requestId, responseBody);
    tab.responseBodyBytes += responseBody.size;
    for (const cachedRequestId of tab.requestOrder) {
      if (tab.responseBodyBytes <= MAX_CACHED_RESPONSE_BODY_BYTES) break;
      this.deleteCachedResponseBody(tab, cachedRequestId);
    }
  }

  cacheResponseBody(tab, requestId) {
    const cached = tab.responseBodies.get(requestId);
    if (cached) return Promise.resolve(cached);
    const pending = tab.responseBodyPromises.get(requestId);
    if (pending) return pending;
    const request = tab.requests.get(requestId);
    if (!request) return Promise.reject(new Error('请求记录不存在或已过期'));

    const promise = tab.view.webContents.debugger.sendCommand('Network.getResponseBody', { requestId })
      .then((result) => {
        if (tab.requests.get(requestId) !== request) throw new Error('请求记录不存在或已过期');
        const bytes = Buffer.byteLength(result.body || '', result.base64Encoded ? 'base64' : 'utf8');
        if (bytes > MAX_RESPONSE_BODY_BYTES) throw new Error('响应正文超过 2 MB，已拒绝读取');
        const responseBody = { body: result.body || '', base64Encoded: result.base64Encoded === true, size: bytes };
        this.storeResponseBody(tab, requestId, responseBody);
        return responseBody;
      })
      .finally(() => {
        if (tab.responseBodyPromises.get(requestId) === promise) tab.responseBodyPromises.delete(requestId);
      });
    tab.responseBodyPromises.set(requestId, promise);
    return promise;
  }

  attachActiveView() {
    // 关掉最后一个页签后不能再借 ensureActiveTab 造出空白页，否则浏览器会停在无页签可关的空工作区
    const tab = this.tabs.get(this.activeTabId);
    if (!tab || tab.view.webContents.isDestroyed()) return null;
    if (!this.attached) return tab;
    if (!this.overlayOpen && tab.view.webContents.getURL() !== EMPTY_PAGE_URL
      && tab.view.webContents.getURL() && Array.from(this.mainWindow.contentView.children).includes(tab.view)) return tab;
    this.detachViews();
    if (this.overlayOpen) return tab;
    if (!tab.view.webContents.getURL() || tab.view.webContents.getURL() === EMPTY_PAGE_URL) return tab;
    this.mainWindow.contentView.addChildView(tab.view);
    if (this.bounds) tab.view.setBounds(this.viewBounds(tab));
    if (tab.deviceProfile !== DEFAULT_DEVICE_PROFILE) this.applyDeviceEmulation(tab);
    return tab;
  }

  detachViews(window = this.mainWindow) {
    if (!window || window.isDestroyed()) return;
    for (const tab of this.tabs.values()) {
      try { window.contentView.removeChildView(tab.view); } catch (_) {}
    }
  }

  show() {
    this.ensureWindow();
    this.attached = true;
    this.ensureActiveTab();
    this.attachActiveView();
    this.emitState();
  }

  hide() {
    this.detachViews();
    this.attached = false;
    this.emitState();
  }

  setOverlayOpen(open) {
    this.overlayOpen = open === true;
    if (this.attached) this.attachActiveView();
    this.emitState();
  }

  viewBounds(tab) {
    const profile = this.deviceDimensions(tab);
    if (!profile.width || !this.bounds) return this.bounds;
    const scale = Math.min(1, this.bounds.width / profile.width, this.bounds.height / profile.height);
    const width = Math.max(1, Math.floor(profile.width * scale));
    const height = Math.max(1, Math.floor(profile.height * scale));
    return {
      x: this.bounds.x + Math.floor((this.bounds.width - width) / 2),
      y: this.bounds.y + Math.floor((this.bounds.height - height) / 2),
      width,
      height,
    };
  }

  deviceDimensions(tab) {
    return tab.deviceProfile === CUSTOM_DEVICE_PROFILE
      ? { ...tab.deviceSize, deviceScaleFactor: 1 }
      : DEVICE_PROFILES[tab.deviceProfile];
  }

  applyDeviceEmulation(tab) {
    const profile = this.deviceDimensions(tab);
    if (!profile.width) {
      tab.view.webContents.disableDeviceEmulation();
      return;
    }
    const bounds = this.viewBounds(tab);
    const screenSize = { width: profile.width, height: profile.height };
    tab.view.webContents.enableDeviceEmulation({
      screenPosition: 'mobile',
      screenSize,
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: profile.deviceScaleFactor,
      viewSize: screenSize,
      scale: bounds ? Math.min(bounds.width / profile.width, bounds.height / profile.height) : 1,
    });
  }

  setDeviceProfile(profile, size) {
    if (!Object.hasOwn(DEVICE_PROFILES, profile)) throw new Error('不支持的设备类型');
    const tab = this.ensureActiveTab();
    if (tab.appPreview) throw new Error('产品预览页不支持设备模拟');
    if (size !== undefined) {
      if (profile !== CUSTOM_DEVICE_PROFILE || !['width', 'height'].every((key) => Number.isInteger(size?.[key]) && size[key] >= 1 && size[key] <= MAX_DEVICE_DIMENSION)) {
        throw new Error(`自定义分辨率需为 1–${MAX_DEVICE_DIMENSION} 的整数`);
      }
      tab.deviceSize = { width: size.width, height: size.height };
    } else if (profile === CUSTOM_DEVICE_PROFILE && !tab.deviceSize) {
      const current = DEVICE_PROFILES[tab.deviceProfile];
      const fallback = DEVICE_PROFILES[INITIAL_DEVICE_PROFILE];
      tab.deviceSize = { width: current.width || fallback.width, height: current.height || fallback.height };
    }
    tab.deviceProfile = profile;
    this.applyDeviceEmulation(tab);
    if (this.bounds && this.attached) this.setBounds(this.bounds);
    this.emitState();
  }

  setBounds(bounds) {
    const nextBounds = {
      x: Math.max(0, Math.round(Number(bounds?.x) || 0)),
      y: Math.max(0, Math.round(Number(bounds?.y) || 0)),
      width: Math.max(0, Math.round(Number(bounds?.width) || 0)),
      height: Math.max(0, Math.round(Number(bounds?.height) || 0)),
    };
    this.bounds = nextBounds;
    const tab = this.tabs.get(this.activeTabId);
    if (this.attached && tab && nextBounds.width > 0 && nextBounds.height > 0) {
      const viewBounds = this.viewBounds(tab);
      const currentBounds = tab.view.getBounds();
      if (currentBounds.x === viewBounds.x && currentBounds.y === viewBounds.y
        && currentBounds.width === viewBounds.width && currentBounds.height === viewBounds.height) {
        return;
      }
      tab.view.setBounds(viewBounds);
      if (tab.deviceProfile !== DEFAULT_DEVICE_PROFILE) this.applyDeviceEmulation(tab);
    }
  }

async recoverJdNavigation(tab) {
    if (tab.jdAuthRecoveryPromise) return tab.jdAuthRecoveryPromise;
    if (!this.jdAuth || !tab.jdNavigationTarget || tab.jdAuthRecoveryAttempted) return false;
    tab.jdAuthRecoveryAttempted = true;
    tab.jdAuthRecoveryPromise = (async () => {
      await this.jdAuth.clearBrowserLoginCookies();
      await this.loadTabUrl(tab, tab.jdNavigationTarget, { preserveRecoveryState: true });
      return true;
    })().finally(() => {
      tab.jdAuthRecoveryPromise = null;
    });
    return tab.jdAuthRecoveryPromise;
  }

  async loadTabUrl(tab, url, { preserveRecoveryState = false, fallbackUrl = '' } = {}) {
    const attempt = ++tab.navigationAttempt;
    tab.httpsFallbackPending = false;
    if (!isJdUrl(url) || isJdLoginUrl(url)) {
      tab.jdNavigationTarget = '';
      tab.jdAuthRecoveryAttempted = false;
      tab.jdSsoAttempted = false;
      tab.jdSsoReturned = false;
    }
    if (!tab.incognito && this.jdAuth && isJdUrl(url) && !isJdLoginUrl(url)) {
      tab.jdNavigationTarget = url;
      if (!preserveRecoveryState) {
        tab.jdAuthRecoveryAttempted = false;
        tab.jdSsoAttempted = false;
        tab.jdSsoReturned = false;
      }
      const authenticated = await this.jdAuth.ensureBrowserLogin(url);
      if (!authenticated) throw new Error('京东账号未登录');
      tab.jdNavigationAllowed = true;
    }
    try {
      tab.httpsFallbackPending = Boolean(fallbackUrl);
      await tab.view.webContents.loadURL(url);
    } catch (error) {
      if (fallbackUrl && !isNavigationAborted(error) && tab.navigationAttempt === attempt) {
        await this.loadTabUrl(tab, fallbackUrl);
        return;
      }
      if (!tab.jdAuthRecoveryAttempted || !isNavigationAborted(error)) throw error;
    } finally {
      if (tab.navigationAttempt === attempt) tab.httpsFallbackPending = false;
      tab.jdNavigationAllowed = false;
    }
  }

  async createTab(url, options = {}) {
    const tab = this.createTabRecord(options);
    this.activeTabId = tab.id;
    if (this.attached) this.attachActiveView();
    if (url) await this.loadTabUrl(tab, url, options);
    this.emitState();
    return this.getState();
  }

  async openApp() {
    let tab = this.tabs.get(this.appPreviewTabId);
    if (!tab || tab.view.webContents.isDestroyed()) {
      tab = this.createTabRecord({ appPreview: true });
      this.appPreviewTabId = tab.id;
    }
    this.activeTabId = tab.id;
    if (this.attached) this.attachActiveView();
    const url = process.env.MSG_AGENT_DEV
      ? 'http://localhost:5173/index.html?window=app-preview'
      : PRODUCT_PREVIEW_RENDERER_URL;
    tab.appPreviewUrl = url;
    if (tab.view.webContents.getURL() !== url) await this.loadTabUrl(tab, url);
    this.emitState();
    return this.getState();
  }

  selectTab(tabId) {
    if (!this.tabs.has(tabId)) throw new Error('浏览器标签页不存在');
    this.activeTabId = tabId;
    if (this.attached) this.attachActiveView();
    this.emitState();
  }

  reorderTab(tabId, targetTabId, position = 'before') {
    if (!this.tabs.has(tabId) || !this.tabs.has(targetTabId)) throw new Error('浏览器标签页不存在');
    if (tabId === targetTabId) return;
    const order = sortedTabIds(this.tabs).filter((id) => id !== tabId);
    const targetIndex = order.indexOf(targetTabId);
    order.splice(targetIndex + (position === 'after' ? 1 : 0), 0, tabId);
    this.tabs = new Map(order.map((id) => [id, this.tabs.get(id)]));
    this.emitState();
  }

  transferTabTo(targetAdapter, tabId, targetTabId = '', position = 'before') {
    if (!targetAdapter || targetAdapter === this) {
      if (targetTabId && tabId !== targetTabId) this.reorderTab(tabId, targetTabId, position);
      return this.getState();
    }
    const tab = this.tabs.get(tabId);
    if (!tab || tab.appPreview) throw new Error('浏览器标签页不存在');
    targetAdapter.ensureWindow();
    if (targetAdapter.tabs.size >= MAX_TABS) throw new Error(`最多只能打开 ${MAX_TABS} 个标签页`);
    if (targetTabId && !targetAdapter.tabs.has(targetTabId)) throw new Error('目标浏览器标签页不存在');

    this.unbindView(tab);
    try { this.mainWindow?.contentView.removeChildView(tab.view); } catch (_) {}
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) this.activeTabId = this.tabs.keys().next().value || null;
    if (tab.incognito && this.privatePartition === tab.partition
      && ![...this.tabs.values()].some((item) => item.partition === tab.partition)) this.privatePartition = null;
    if (this.attached && this.tabs.size) this.attachActiveView();

    if (targetAdapter.tabs.has(tab.id)) {
      do { tab.id = `tab-${Date.now()}-${++targetAdapter.tabSequence}`; } while (targetAdapter.tabs.has(tab.id));
    }
    targetAdapter.tabs.set(tab.id, tab);
    if (tab.incognito && !targetAdapter.privatePartition) targetAdapter.privatePartition = tab.partition;
    targetAdapter.bindView(tab);
    const order = sortedTabIds(targetAdapter.tabs).filter((id) => id !== tab.id);
    if (targetTabId) {
      const targetIndex = order.indexOf(targetTabId);
      order.splice(targetIndex + (position === 'after' ? 1 : 0), 0, tab.id);
    } else {
      order.push(tab.id);
    }
    targetAdapter.tabs = new Map(order.map((id) => [id, targetAdapter.tabs.get(id)]));
    targetAdapter.activeTabId = tab.id;
    if (targetAdapter.attached) targetAdapter.attachActiveView();
    this.emitState();
    targetAdapter.emitState();
    return targetAdapter.getState();
  }

  closeTab(tabId = this.activeTabId, options = {}) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const wasActive = this.activeTabId === tabId;
    // 关掉当前页签后聚焦最近的一个：优先右边那个(删掉后正好顶上同一个位置)，
    // 关的是最后一个就退回左边。按展示顺序(钉住的在前)算，不是 Map 的插入顺序。
    const order = wasActive ? sortedTabIds(this.tabs) : null;
    const nearestTabId = order
      ? (order[order.indexOf(tabId) + 1] || order[order.indexOf(tabId) - 1] || null)
      : null;
    if (options.remember !== false && !tab.incognito && !tab.appPreview) {
      try { this.library?.closed({ url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle() }); } catch (_) {}
    }
    try { this.mainWindow?.contentView.removeChildView(tab.view); } catch (_) {}
    this.tabs.delete(tabId);
    if (tab.incognito && ![...this.tabs.values()].some((item) => item.incognito && item.view.webContents.session === tab.view.webContents.session)) {
      const privateSession = tab.view.webContents.session;
      Promise.all([privateSession.clearStorageData?.(), privateSession.clearCache?.(), privateSession.closeAllConnections?.()]).catch(() => {});
    }
    if (tab.incognito && ![...this.tabs.values()].some((item) => item.incognito)) this.privatePartition = null;
    if (tabId === this.appPreviewTabId) this.appPreviewTabId = null;
    if (wasActive) this.activeTabId = nearestTabId;
    if (options.closeWebContents !== false && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    if (this.attached) this.attachActiveView();
    this.emitState();
  }

  async navigate(url, options = {}) {
    let tab = this.ensureActiveTab();
    if (tab.appPreview) {
      tab = this.createTabRecord();
      this.activeTabId = tab.id;
      if (this.attached) this.attachActiveView();
    }
    tab.lastError = '';
    await this.loadTabUrl(tab, url, options);
    this.emitState();
  }

  goBack() {
    const history = this.ensureActiveTab().view.webContents.navigationHistory;
    if (history.canGoBack()) history.goBack();
  }

  goForward() {
    const history = this.ensureActiveTab().view.webContents.navigationHistory;
    if (history.canGoForward()) history.goForward();
  }

  reload(tabId = this.activeTabId) {
    const tab = tabId ? this.tabs.get(tabId) : this.ensureActiveTab();
    if (!tab) throw new Error('浏览器标签页不存在');
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.reload();
  }

  pinTab(tabId, pinned = true) {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error('浏览器标签页不存在');
    tab.pinned = pinned === true;
    this.emitState();
  }

  // 固定页签与产品预览页签不参与批量关闭，与 Chrome 行为一致
  closeOtherTabs(tabId) {
    if (!this.tabs.has(tabId)) throw new Error('浏览器标签页不存在');
    for (const id of sortedTabIds(this.tabs)) {
      if (id === tabId || isBulkCloseProtected(this.tabs.get(id))) continue;
      this.closeTab(id);
    }
  }

  closeRightTabs(tabId) {
    const order = sortedTabIds(this.tabs);
    const index = order.indexOf(tabId);
    if (index < 0) throw new Error('浏览器标签页不存在');
    for (const id of order.slice(index + 1)) {
      if (isBulkCloseProtected(this.tabs.get(id))) continue;
      this.closeTab(id);
    }
  }
  stop() { this.ensureActiveTab().view.webContents.stop(); }

  openDevTools() {
    this.ensureActiveTab().view.webContents.openDevTools({ mode: 'detach' });
  }

  setZoomFactor(factor) {
    const value = Math.min(3, Math.max(0.5, Number(factor) || 1));
    this.ensureActiveTab().view.webContents.setZoomFactor(value);
    this.emitState();
  }

  setAgentAllowed(allowed) {
    const tab = this.ensureActiveTab();
    tab.agentAllowed = !tab.incognito && allowed === true;
    this.emitState();
  }

  clearDebugData() {
    const tab = this.ensureActiveTab();
    tab.consoleLogs = [];
    tab.requests.clear();
    tab.requestOrder = [];
    tab.responseBodies.clear();
    tab.responseBodyPromises.clear();
    tab.responseBodyBytes = 0;
    this.emitDebug(tab);
  }

  getConsoleLogs(options = {}) {
    const query = String(options.query || '').toLowerCase();
    const levels = new Set(Array.isArray(options.levels) ? options.levels.map(String) : []);
    return this.ensureActiveTab().consoleLogs.filter((item) => (
      (!query || `${item.message} ${item.source}`.toLowerCase().includes(query))
      && (!levels.size || levels.has(item.level))
    ));
  }

  getRequests(options = {}) {
    const tab = this.ensureActiveTab();
    const query = String(options.query || '').toLowerCase();
    return tab.requestOrder.map((id) => tab.requests.get(id)).filter((item) => (
      item && (!query || `${item.method} ${item.url} ${item.status || ''}`.toLowerCase().includes(query))
    ));
  }

  async getResponseBody(requestId) {
    const tab = this.ensureActiveTab();
    const request = tab.requests.get(requestId);
    if (!request) throw new Error('请求记录不存在或已过期');
    if (request.size > MAX_RESPONSE_BODY_BYTES) throw new Error('响应正文超过 2 MB，已拒绝读取');
    const cached = tab.responseBodies.get(requestId);
    if (cached) return cached;
    this.attachDebugger(tab);
    if (!tab.view.webContents.debugger.isAttached()) throw new Error('调试连接不可用，请关闭原生 DevTools 后重试');
    try {
      return await this.cacheResponseBody(tab, requestId);
    } catch (error) {
      if (/No resource (?:with given identifier )?found/i.test(error.message)) {
        throw new Error('响应正文已被浏览器回收，请刷新页面后重试');
      }
      throw error;
    }
  }

  async takeScreenshot(options = {}) {
    const tab = this.ensureActiveTab();
    let buffer;
    if (options.fullPage) {
      this.attachDebugger(tab);
      if (!tab.view.webContents.debugger.isAttached()) throw new Error('调试连接不可用，请关闭原生 DevTools 后重试');
      const result = await tab.view.webContents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true, fromSurface: true,
      });
      buffer = Buffer.from(result.data, 'base64');
    } else {
      buffer = (await tab.view.webContents.capturePage()).toPNG();
    }
    if (!options.save && buffer.length > MAX_SCREENSHOT_BYTES) throw new Error('截图超过 10 MB，请缩小页面范围后重试');
    if (options.save) {
      const result = await this.dialog.showSaveDialog(this.mainWindow, {
        title: '保存网页截图',
        defaultPath: `网页截图-${Date.now()}.png`,
        filters: [{ name: 'PNG 图片', extensions: ['png'] }],
      });
      if (!result.canceled && result.filePath) await fs.promises.writeFile(result.filePath, buffer);
      return { canceled: result.canceled, filePath: result.filePath || '' };
    }
    return { data: buffer.toString('base64'), mimeType: 'image/png' };
  }

  async getPageSnapshot() {
    const tab = this.ensureActiveTab();
    const nodes = await tab.view.webContents.executeJavaScript(`(() => {
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        for (let current = element; current && current.nodeType === Node.ELEMENT_NODE; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none' || Number(style.opacity) === 0) return false;
          if (current.getAttribute('aria-hidden') === 'true' || current.hasAttribute('inert')) return false;
        }
        return true;
      };
      const selector = (element) => {
        if (element.id) return '#' + CSS.escape(element.id);
        const parts = [];
        let current = element;
        while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body) {
          let part = current.tagName.toLowerCase();
          const siblings = current.parentElement ? [...current.parentElement.children].filter((item) => item.tagName === current.tagName) : [];
          if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')';
          parts.unshift(part);
          current = current.parentElement;
        }
        return 'body > ' + parts.join(' > ');
      };
      const candidates = [...document.querySelectorAll('a,button,input,textarea,select,[role],[contenteditable="true"],summary')];
      return candidates.filter(visible).slice(0, 500).map((element, index) => {
        const rect = element.getBoundingClientRect();
        return {
          ref: 'node-' + (index + 1), selector: selector(element), tag: element.tagName.toLowerCase(),
          role: element.getAttribute('role') || '',
          name: String(element.getAttribute('aria-label') || element.innerText || element.getAttribute('placeholder') || '').slice(0, 500),
          value: 'value' in element && element.type !== 'password' ? String(element.value || '').slice(0, 500) : '',
          disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true'),
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        };
      });
    })()`, true);
    tab.snapshotRefs = new Map(nodes.map((node) => [node.ref, node.selector]));
    return { url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle(), nodes };
  }

  resolveSelector(target) {
    const tab = this.ensureActiveTab();
    const value = String(target || '');
    return tab.snapshotRefs.get(value) || value;
  }

  async click(target) {
    const selector = this.resolveSelector(target);
    return this.ensureActiveTab().view.webContents.executeJavaScript(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('未找到页面元素');
      element.scrollIntoView({ block: 'center', inline: 'center' });
      element.focus({ preventScroll: true });
      for (const type of ['pointerover', 'mouseover', 'pointerenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        const EventType = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
        element.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true, view: window }));
      }
      element.click();
      return true;
    })()`, true);
  }

  async fill(target, value) {
    const selector = this.resolveSelector(target);
    return this.ensureActiveTab().view.webContents.executeJavaScript(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('未找到页面元素');
      element.focus();
      const nextValue = ${JSON.stringify(String(value ?? ''))};
      if (element.isContentEditable) {
        element.textContent = nextValue;
      } else {
        const prototype = element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (setter) setter.call(element, nextValue);
        else element.value = nextValue;
      }
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, true);
  }

  pressKey(key) {
    const webContents = this.ensureActiveTab().view.webContents;
    const input = parseKeyInput(key);
    if (!input.keyCode) throw new Error('请输入按键');
    webContents.sendInputEvent({ type: 'keyDown', ...input });
    webContents.sendInputEvent({ type: 'keyUp', ...input });
  }

  async waitFor(options = {}) {
    const selector = options.selector ? String(options.selector) : '';
    const text = options.text ? String(options.text) : '';
    if (!selector && !text) throw new Error('selector 和 text 至少提供一项');
    const tab = this.ensureActiveTab();
    const timeout = Math.min(30000, Math.max(100, Number(options.timeout) || 5000));
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeout) {
      if (this.activeTabId !== tab.id || !tab.agentAllowed) throw new Error('当前标签页已切换或 Agent 授权已撤销');
      if (tab.view.webContents.isDestroyed()) throw new Error('等待期间标签页已关闭');
      const found = await tab.view.webContents.executeJavaScript(`(() => {
        if (${JSON.stringify(selector)}) return Boolean(document.querySelector(${JSON.stringify(selector)}));
        return document.body?.innerText.includes(${JSON.stringify(text)}) || false;
      })()`, true);
      if (found) return true;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`等待页面内容超时（${timeout}ms）`);
  }

  // 与页签栏展示顺序一致：固定页签在前，其余保持打开顺序
  sortedTabs() {
    return [...this.tabs.values()].sort((left, right) => Number(right.pinned === true) - Number(left.pinned === true));
  }

  getState(extra = {}) {
    const active = this.tabs.get(this.activeTabId);
    const webContents = active?.view.webContents;
    const available = webContents && !webContents.isDestroyed();
    const history = available ? webContents.navigationHistory : null;
    const url = available ? webContents.getURL() : '';
    return {
      visible: this.attached,
      activeTabId: this.activeTabId,
      tabs: this.sortedTabs().map((tab) => ({
        id: tab.id,
        incognito: tab.incognito,
        appPreview: tab.appPreview,
        title: tab.view.webContents.isDestroyed() ? '' : tab.view.webContents.getTitle(),
        url: tab.view.webContents.isDestroyed() ? '' : tab.view.webContents.getURL(),
        faviconUrl: tab.faviconUrl || '',
        deviceProfile: tab.deviceProfile,
        deviceSize: tab.deviceSize,
        loading: !tab.view.webContents.isDestroyed() && tab.view.webContents.isLoading(),
        pinned: tab.pinned === true,
      })),
      url: url === EMPTY_PAGE_URL ? '' : url,
      incognito: active?.incognito === true,
      title: available ? webContents.getTitle() : '',
      loading: available ? webContents.isLoading() : false,
      canGoBack: history ? history.canGoBack() : false,
      canGoForward: history ? history.canGoForward() : false,
      zoomFactor: available ? webContents.getZoomFactor() : 1,
      deviceProfile: active?.deviceProfile || DEFAULT_DEVICE_PROFILE,
      deviceSize: active?.deviceSize || null,
      agentAllowed: active?.agentAllowed === true,
      consoleCount: active?.consoleLogs.length || 0,
      requestCount: active?.requestOrder.length || 0,
      error: active?.lastError || '',
      ...extra,
    };
  }

  emitState(extra) { this.onStateChange(this.getState(extra)); }

  emitDebug(tab) {
    if (tab.id !== this.activeTabId) return;
    this.onDebugChange({ tabId: tab.id, consoleCount: tab.consoleLogs.length, requestCount: tab.requestOrder.length });
  }

  destroyTabs() {
    this.hide();
    const tabs = [...this.tabs.values()];
    this.tabs.clear();
    this.activeTabId = null;
    for (const tab of tabs) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
  }

  destroy() {
    this.destroyTabs();
    this.mainWindow = null;
  }
}

module.exports = {
  ElectronBrowserAdapter,
  normalizeConsoleLevel,
  parseKeyInput,
  sanitizeHeaders,
  MAX_CONSOLE_LOGS,
  MAX_REQUESTS,
  MAX_RESPONSE_BODY_BYTES,
  MAX_TABS,
  sanitizeUrl,
};
