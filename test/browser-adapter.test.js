'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

class FakeDebugger extends EventEmitter {
  constructor() {
    super();
    this.attached = false;
    this.commands = [];
    this.commandHandlers = new Map();
  }

  attach() { this.attached = true; }
  isAttached() { return this.attached; }
  async sendCommand(method, params) {
    this.commands.push({ method, params });
    const handler = this.commandHandlers.get(method);
    return handler ? handler(params) : {};
  }
}

class FakeSession extends EventEmitter {
  setPermissionCheckHandler(handler) { this.permissionCheckHandler = handler; }
  setPermissionRequestHandler(handler) { this.permissionRequestHandler = handler; }
}

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.session = new FakeSession();
    this.debugger = new FakeDebugger();
    this.url = '';
    this.title = '';
    this.loading = false;
    this.destroyed = false;
    this.zoomFactor = 1;
    this.navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      goBack() {},
      goForward() {},
    };
  }

  setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
  async loadURL(url) {
    this.loading = true;
    this.emit('did-start-loading');
    this.url = url;
    this.title = new URL(url).hostname;
    this.emit('did-navigate');
    this.loading = false;
    this.emit('did-stop-loading');
  }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  isLoading() { return this.loading; }
  isDestroyed() { return this.destroyed; }
  reload() {}
  stop() {}
  openDevTools() {}
  setZoomFactor(value) { this.zoomFactor = value; }
  getZoomFactor() { return this.zoomFactor; }
  close() { this.destroyed = true; this.emit('destroyed'); }
}

class FakeWebContentsView {
  constructor() { this.webContents = new FakeWebContents(); }
  setBackgroundColor() {}
  setBounds(bounds) { this.bounds = bounds; }
}

const electronPath = require.resolve('electron');
require(electronPath);
const originalElectron = require.cache[electronPath].exports;
require.cache[electronPath].exports = { WebContentsView: FakeWebContentsView };
const adapterPath = require.resolve('../app/browser/electron-browser-adapter');
delete require.cache[adapterPath];
const { ElectronBrowserAdapter } = require(adapterPath);

test.after(() => {
  require.cache[electronPath].exports = originalElectron;
  delete require.cache[adapterPath];
});

function createMainWindow() {
  const window = new EventEmitter();
  window.destroyed = false;
  window.isDestroyed = () => window.destroyed;
  window.contentView = {
    children: new Set(),
    addChildView(view) { this.children.add(view); },
    removeChildView(view) { this.children.delete(view); },
  };
  return window;
}

test('Electron 浏览器适配层维护多标签与授权生命周期', async () => {
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
  });
  const mainWindow = createMainWindow();
  adapter.setMainWindow(mainWindow);
  adapter.show();

  await adapter.navigate('http://localhost:3000/');
  const firstTabId = adapter.getState().activeTabId;
  await adapter.createTab('https://example.com/');
  assert.equal(adapter.getState().tabs.length, 2);

  adapter.selectTab(firstTabId);
  adapter.setAgentAllowed(true);
  assert.equal(adapter.getState().agentAllowed, true);
  adapter.hide();
  assert.equal(adapter.getState().agentAllowed, false);

  adapter.show();
  adapter.closeTab(firstTabId);
  assert.equal(adapter.getState().tabs.length, 1);
  assert.equal(mainWindow.contentView.children.size, 1);

  for (let index = 1; index < 20; index += 1) await adapter.createTab();
  await assert.rejects(() => adapter.createTab(), /最多只能打开 20 个标签页/);
  adapter.destroy();
});

test('Electron 浏览器适配层切换宿主窗口时保留标签页状态', async () => {
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
  });
  const embeddedWindow = createMainWindow();
  const standaloneWindow = createMainWindow();
  adapter.setMainWindow(embeddedWindow);
  adapter.show();
  await adapter.navigate('https://example.com/retained');
  adapter.setAgentAllowed(true);

  const activeTab = adapter.ensureActiveTab();
  adapter.setMainWindow(standaloneWindow);

  assert.equal(embeddedWindow.contentView.children.size, 0);
  assert.equal(standaloneWindow.contentView.children.has(activeTab.view), true);
  assert.equal(activeTab.view.webContents.isDestroyed(), false);
  assert.equal(adapter.getState().url, 'https://example.com/retained');
  assert.equal(adapter.getState().agentAllowed, true);
  adapter.destroy();
});

test('Electron 浏览器适配层采集并脱敏调试数据', async () => {
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
  });
  adapter.setMainWindow(createMainWindow());
  adapter.show();
  const tab = adapter.ensureActiveTab();

  tab.view.webContents.emit('console-message', {}, 3, 'boom', 8, 'app.js');
  assert.equal(adapter.getConsoleLogs()[0].level, 'error');

  adapter.handleDebuggerMessage(tab, 'Network.requestWillBeSent', {
    requestId: 'request-1',
    type: 'Fetch',
    request: {
      method: 'GET',
      url: 'https://example.com/api?token=secret',
      headers: { Authorization: 'Bearer secret' },
    },
  });
  const request = adapter.getRequests()[0];
  assert.match(request.url, /%5B%E5%B7%B2%E8%84%B1%E6%95%8F%5D/);
  assert.equal(request.requestHeaders.Authorization, '[已脱敏]');

  let prevented = false;
  tab.view.webContents.emit('will-redirect', { preventDefault() { prevented = true; } }, 'file:///tmp/secret');
  assert.equal(prevented, true);
  adapter.destroy();
});

test('Electron 浏览器适配层在请求完成时缓存响应正文', async () => {
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
  });
  adapter.setMainWindow(createMainWindow());
  adapter.show();
  const tab = adapter.ensureActiveTab();
  let responseBodyReads = 0;
  tab.view.webContents.debugger.commandHandlers.set('Network.getResponseBody', async () => {
    responseBodyReads += 1;
    if (responseBodyReads > 1) throw new Error('No resource with given identifier found');
    return { body: '{"ok":true}', base64Encoded: false };
  });

  adapter.handleDebuggerMessage(tab, 'Network.requestWillBeSent', {
    requestId: 'request-with-body',
    type: 'XHR',
    request: { method: 'GET', url: 'https://example.com/api', headers: {} },
  });
  adapter.handleDebuggerMessage(tab, 'Network.loadingFinished', {
    requestId: 'request-with-body',
    encodedDataLength: 11,
  });

  assert.deepEqual(await adapter.getResponseBody('request-with-body'), {
    body: '{"ok":true}',
    base64Encoded: false,
    size: 11,
  });
  assert.equal(responseBodyReads, 1);
  assert.equal(
    tab.view.webContents.debugger.commands.find((command) => command.method === 'Network.enable').params.maxResourceBufferSize,
    2 * 1024 * 1024,
  );
  adapter.destroy();
});
