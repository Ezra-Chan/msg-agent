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
    this.executedScripts = [];
    this.deviceEmulation = null;
    this.devToolsOpens = [];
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
  openDevTools(options) { this.devToolsOpens.push(options); }
  enableDeviceEmulation(options) { this.deviceEmulation = options; }
  disableDeviceEmulation() { this.deviceEmulation = null; }
  setZoomFactor(value) { this.zoomFactor = value; }
  getZoomFactor() { return this.zoomFactor; }
  async executeJavaScript(script) { this.executedScripts.push(script); return []; }
  close() { this.emit('close'); this.destroyed = true; this.emit('destroyed'); }
}

class FakeWebContentsView {
  constructor(options = {}) { this.options = options; this.webContents = new FakeWebContents(); this.bounds = { x: 0, y: 0, width: 0, height: 0 }; }
  setBackgroundColor() {}
  setBounds(bounds) { this.bounds = bounds; }
  getBounds() { return this.bounds; }
}

const electronPath = require.resolve('electron');
require(electronPath);
const originalElectron = require.cache[electronPath].exports;
require.cache[electronPath].exports = { WebContentsView: FakeWebContentsView };
const adapterPath = require.resolve('../app/browser/electron-browser-adapter');
delete require.cache[adapterPath];
const { ElectronBrowserAdapter } = require(adapterPath);
const { BrowserService } = require('../app/browser/browser-service');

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

test('网页调用 window.close 只关闭对应页签，不关闭产品窗口', async () => {
  const closed = [];
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {}, library: { closed: (entry) => closed.push(entry) } });
  const window = createMainWindow();
  adapter.setMainWindow(window);
  await adapter.createTab('https://example.com/first');
  const first = adapter.ensureActiveTab();
  await adapter.createTab('https://example.com/second');
  const second = adapter.ensureActiveTab();
  adapter.show();

  let closeCalls = 0;
  second.view.webContents.close = () => { closeCalls += 1; };
  second.view.webContents.emit('close');

  assert.equal(closeCalls, 0);
  assert.equal(window.contentView.children.has(second.view), false);
  assert.equal(window.contentView.children.has(first.view), true);
  assert.equal(adapter.getState().activeTabId, first.id);
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [first.id]);
  assert.deepEqual(closed.map((entry) => entry.url), ['https://example.com/second']);
  assert.equal(window.destroyed, false);

  adapter.closeTab(first.id);
  assert.equal(first.view.webContents.isDestroyed(), true);
  assert.deepEqual(closed.map((entry) => entry.url), ['https://example.com/second', 'https://example.com/first']);
  // 最后一个页签关掉就真的没有页签了，不能再自动补一个关不掉的空白页
  assert.equal(adapter.getState().tabs.length, 0);
  assert.equal(adapter.getState().activeTabId, null);
  assert.equal(window.destroyed, false);
  adapter.destroy();
});

test('关掉最后一个页签不重建空白页，重新打开浏览器时才补新标签页', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://example.com/only');
  adapter.show();

  adapter.closeTab();
  assert.equal(adapter.getState().tabs.length, 0);
  assert.equal(adapter.getState().activeTabId, null);

  adapter.show();
  assert.equal(adapter.getState().tabs.length, 1);
  assert.ok(adapter.getState().activeTabId);
  adapter.destroy();
});

test('同一地址的页内导航不重复写历史或广播状态', async () => {
  const visits = [];
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {}, library: { visit: (entry) => visits.push(entry) } });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('http://xq.5.jd.com/requirements');
  const tab = adapter.ensureActiveTab();
  let stateChanges = 0;
  adapter.setStateListener(() => { stateChanges += 1; });
  for (let index = 0; index < 100; index += 1) tab.view.webContents.emit('did-navigate-in-page', {}, 'http://xq.5.jd.com/requirements', true);
  assert.equal(visits.length, 1);
  assert.equal(stateChanges, 0);
  tab.view.webContents.url = 'http://xq.5.jd.com/projects';
  tab.view.webContents.emit('did-navigate-in-page', {}, tab.view.webContents.url, true);
  assert.equal(visits.length, 2);
  assert.equal(stateChanges, 1);
  adapter.destroy();
});

test('无协议网址 HTTPS 加载失败后在原标签页改用 HTTP，成功时不回退', async () => {
  const visits = [];
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {}, library: { visit: (entry) => visits.push(entry) } });
  adapter.setMainWindow(createMainWindow());
  const service = new BrowserService(adapter);
  await service.createTab();
  const tab = adapter.ensureActiveTab();
  const webContents = tab.view.webContents;
  const loadURL = webContents.loadURL.bind(webContents);
  const attempts = [];
  webContents.loadURL = async (url) => {
    attempts.push(url);
    if (url.startsWith('https://')) {
      webContents.emit('did-fail-load', {}, -107, 'ERR_SSL_PROTOCOL_ERROR', url, true);
      assert.equal(tab.lastError, '');
      throw new Error('ERR_SSL_PROTOCOL_ERROR');
    }
    await loadURL(url);
  };

  await service.navigate('example.com:8080/path');
  assert.deepEqual(attempts, ['https://example.com:8080/path', 'http://example.com:8080/path']);
  assert.equal(service.getState().url, 'http://example.com:8080/path');
  assert.equal(service.getState().error, '');
  assert.deepEqual(visits.map((entry) => entry.url), ['http://example.com:8080/path']);

  await service.navigate('localhost:3000/demo');
  assert.deepEqual(attempts.slice(2), ['https://localhost:3000/demo', 'http://localhost:3000/demo']);
  assert.equal(service.getState().url, 'http://localhost:3000/demo');

  webContents.loadURL = async (url) => { attempts.push(url); await loadURL(url); };
  await service.navigate('example.org');
  assert.equal(attempts.at(-1), 'https://example.org/');
  assert.equal(service.getState().url, 'https://example.org/');
  service.destroy();
});

test('HTTPS 导航中止时不自动降级到 HTTP', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  const service = new BrowserService(adapter);
  await service.createTab();
  const webContents = adapter.ensureActiveTab().view.webContents;
  const attempts = [];
  webContents.loadURL = async (url) => {
    attempts.push(url);
    throw Object.assign(new Error('ERR_ABORTED'), { code: 'ERR_ABORTED' });
  };

  await assert.rejects(service.navigate('example.com'), /ERR_ABORTED/);
  assert.deepEqual(attempts, ['https://example.com/']);
  service.destroy();
});

test('显式 HTTPS 不降级，无协议网址双重失败只尝试 HTTP 一次', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  const service = new BrowserService(adapter);
  await service.createTab();
  const webContents = adapter.ensureActiveTab().view.webContents;
  const attempts = [];
  webContents.loadURL = async (url) => {
    attempts.push(url);
    webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', url, true);
    throw new Error('ERR_CONNECTION_REFUSED');
  };

  await assert.rejects(service.navigate('https://example.com'), /ERR_CONNECTION_REFUSED/);
  assert.deepEqual(attempts, ['https://example.com/']);
  await assert.rejects(service.navigate('example.com'), /ERR_CONNECTION_REFUSED/);
  assert.deepEqual(attempts.slice(1), ['https://example.com/', 'http://example.com/']);
  assert.match(service.getState().error, /ERR_CONNECTION_REFUSED/);
  service.destroy();
});

test('页面加载完成后保持已附着的网页视图，遮挡变化仍正常切换', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  const window = createMainWindow();
  let removals = 0;
  const removeChildView = window.contentView.removeChildView;
  window.contentView.removeChildView = function remove(view) { removals += 1; removeChildView.call(this, view); };
  adapter.setMainWindow(window);
  adapter.show();
  await adapter.createTab('http://xq.5.jd.com/');
  const tab = adapter.ensureActiveTab();
  const baseline = removals;
  tab.view.webContents.emit('did-stop-loading');
  tab.view.webContents.emit('did-stop-loading');
  assert.equal(removals, baseline);
  assert.equal(window.contentView.children.has(tab.view), true);
  adapter.setOverlayOpen(true);
  assert.equal(window.contentView.children.has(tab.view), false);
  adapter.setOverlayOpen(false);
  assert.equal(window.contentView.children.has(tab.view), true);
  adapter.destroy();
});

test('Electron 浏览器适配层按拖拽目标保存页签顺序', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://example.com/a');
  await adapter.createTab('https://example.com/b');
  await adapter.createTab('https://example.com/c');
  const [first, second, third] = adapter.getState().tabs.map((tab) => tab.id);

  adapter.reorderTab(first, third, 'before');
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [second, first, third]);
  adapter.reorderTab(first, third, 'after');
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [second, third, first]);
  adapter.destroy();
});

test('无痕页签使用临时分区、不同步京东登录、不记录历史或调试内容', async () => {
  let authCalls = 0;
  const visits = [];
  const closed = [];
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {}, jdAuth: { async ensureBrowserLogin() { authCalls += 1; return true; } }, library: { visit: (entry) => visits.push(entry), closed: (entry) => closed.push(entry) } });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://example.jd.com/', { incognito: true });
  const first = adapter.ensureActiveTab();
  assert.equal(authCalls, 0);
  assert.equal(first.view.options.webPreferences.partition.startsWith('persist:'), false);
  const partition = first.view.options.webPreferences.partition;
  first.view.webContents.emit('console-message', {}, 2, 'private message', 1, 'private');
  assert.equal(first.consoleLogs.length, 0);
  assert.equal(first.view.webContents.debugger.isAttached(), false);
  adapter.setAgentAllowed(true);
  assert.equal(adapter.getState().agentAllowed, false);
  await adapter.createTab('https://example.com/', { incognito: true });
  assert.equal(adapter.ensureActiveTab().view.options.webPreferences.partition, partition);
  adapter.closeTab(first.id);
  adapter.closeTab();
  await adapter.createTab('https://example.com/new', { incognito: true });
  assert.notEqual(adapter.ensureActiveTab().view.options.webPreferences.partition, partition);
  assert.deepEqual(visits, []);
  assert.deepEqual(closed, []);
  adapter.destroy();
});

test('Electron 浏览器适配层默认允许 Agent 操作标签页', async () => {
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
  assert.equal(adapter.getState().agentAllowed, true);
  adapter.hide();
  assert.equal(adapter.getState().agentAllowed, true);

  adapter.show();
  adapter.closeTab(firstTabId);
  assert.equal(adapter.getState().tabs.length, 1);
  assert.equal(mainWindow.contentView.children.size, 1);

  for (let index = 1; index < 20; index += 1) await adapter.createTab();
  await assert.rejects(() => adapter.createTab(), /最多只能打开 20 个标签页/);
  adapter.destroy();
});

test('Electron 浏览器适配层同步网页 favicon 并在主导航时清空', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://example.com/');
  const webContents = adapter.ensureActiveTab().view.webContents;

  webContents.emit('page-favicon-updated', {}, ['https://example.com/favicon.ico']);
  assert.equal(adapter.getState().tabs[0].faviconUrl, 'https://example.com/favicon.ico');

  webContents.emit('did-start-navigation', {}, 'https://example.org/', false, true);
  assert.equal(adapter.getState().tabs[0].faviconUrl, '');
  adapter.destroy();
});

test('浏览器标签页使用 Command+N，新建无痕标签页使用 Command+Shift+N', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://example.com/');
  const webContents = adapter.ensureActiveTab().view.webContents;
  const trigger = async (input) => {
    let prevented = false;
    webContents.emit('before-input-event', { preventDefault() { prevented = true; } }, { type: 'keyDown', ...input });
    await new Promise((resolve) => setImmediate(resolve));
    return prevented;
  };

  assert.equal(await trigger({ key: 'n', meta: true, control: false, shift: false }), true);
  assert.equal(adapter.getState().tabs.length, 2);
  assert.equal(adapter.getState().incognito, false);

  assert.equal(await trigger({ key: 'n', meta: true, control: false, shift: true }), true);
  assert.equal(adapter.getState().tabs.length, 3);
  assert.equal(adapter.getState().incognito, true);

  assert.equal(await trigger({ key: 't', meta: true, control: false, shift: false }), false);
  assert.equal(await trigger({ key: 'n', meta: false, control: true, shift: false }), false);
  assert.equal(adapter.getState().tabs.length, 3);
  adapter.destroy();
});

test('网页按 F12 打开当前页的原生 DevTools', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://example.com/');
  const webContents = adapter.ensureActiveTab().view.webContents;
  let prevented = false;
  webContents.emit('before-input-event', { preventDefault() { prevented = true; } }, { type: 'keyDown', key: 'F12' });
  assert.equal(prevented, true);
  assert.deepEqual(webContents.devToolsOpens, [{ mode: 'detach' }]);
  webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyUp', key: 'F12' });
  assert.equal(webContents.devToolsOpens.length, 1);
  await adapter.createTab('', { incognito: true });
  const privateContents = adapter.ensureActiveTab().view.webContents;
  let privatePrevented = false;
  privateContents.emit('before-input-event', { preventDefault() { privatePrevented = true; } }, { type: 'keyDown', key: 'F12' });
  assert.equal(privatePrevented, true);
  assert.deepEqual(privateContents.devToolsOpens, [{ mode: 'detach' }]);
  adapter.openDevTools();
  assert.equal(privateContents.devToolsOpens.length, 2);
  adapter.destroy();
});

test('设备模拟按页签切换，并随可用视口调整尺寸', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  adapter.show();
  await adapter.createTab('https://example.com/');
  adapter.setBounds({ x: 100, y: 200, width: 1000, height: 900 });
  const firstTabId = adapter.getState().activeTabId;
  const firstTab = adapter.ensureActiveTab();

  adapter.setDeviceProfile('mobile');
  assert.equal(adapter.getState().deviceProfile, 'mobile');
  assert.deepEqual(firstTab.view.getBounds(), { x: 405, y: 228, width: 390, height: 844 });
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.screenSize, { width: 390, height: 844 });
  assert.equal(firstTab.view.webContents.deviceEmulation.screenPosition, 'mobile');

  adapter.setDeviceProfile('tablet');
  assert.deepEqual(firstTab.view.getBounds(), { x: 262, y: 200, width: 675, height: 900 });
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.screenSize, { width: 768, height: 1024 });
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.viewSize, { width: 768, height: 1024 });
  adapter.setBounds({ x: 10, y: 20, width: 360, height: 600 });
  assert.deepEqual(firstTab.view.getBounds(), { x: 10, y: 80, width: 360, height: 480 });
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.screenSize, { width: 768, height: 1024 });
  assert.equal(firstTab.view.webContents.deviceEmulation.scale, 360 / 768);

  adapter.setDeviceProfile('custom', { width: 1280, height: 720 });
  assert.deepEqual(adapter.getState().deviceSize, { width: 1280, height: 720 });
  assert.deepEqual(firstTab.view.getBounds(), { x: 10, y: 219, width: 360, height: 202 });
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.screenSize, { width: 1280, height: 720 });
  assert.throws(() => adapter.setDeviceProfile('custom', { width: 0, height: 720 }), /自定义分辨率/);
  assert.throws(() => adapter.setDeviceProfile('custom', { width: 1.5, height: 720 }), /自定义分辨率/);
  assert.throws(() => adapter.setDeviceProfile('custom', { width: 10001, height: 720 }), /自定义分辨率/);
  assert.equal(adapter.getState().deviceProfile, 'custom');

  await adapter.createTab('https://example.org/');
  assert.equal(adapter.getState().deviceProfile, 'desktop');
  adapter.setBounds({ x: 10, y: 20, width: 640, height: 500 });
  assert.equal(firstTab.view.webContents.deviceEmulation.scale, 202 / 720);
  adapter.selectTab(firstTabId);
  assert.equal(adapter.getState().deviceProfile, 'custom');
  assert.deepEqual(adapter.getState().tabs.find((tab) => tab.id === firstTabId).deviceSize, { width: 1280, height: 720 });
  assert.deepEqual(firstTab.view.getBounds(), { x: 10, y: 90, width: 640, height: 360 });
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.screenSize, { width: 1280, height: 720 });
  assert.equal(firstTab.view.webContents.deviceEmulation.scale, 640 / 1280);
  adapter.setDeviceProfile('mobile');
  adapter.setDeviceProfile('custom');
  assert.deepEqual(firstTab.view.webContents.deviceEmulation.screenSize, { width: 1280, height: 720 });
  adapter.setDeviceProfile('desktop');
  adapter.setBounds({ x: 10, y: 20, width: 360, height: 600 });
  assert.deepEqual(firstTab.view.getBounds(), { x: 10, y: 20, width: 360, height: 600 });
  assert.equal(firstTab.view.webContents.deviceEmulation, null);
  assert.throws(() => adapter.setDeviceProfile('unknown'), /不支持的设备类型/);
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
  const activeTab = adapter.ensureActiveTab();
  adapter.setMainWindow(standaloneWindow);

  assert.equal(embeddedWindow.contentView.children.size, 0);
  assert.equal(standaloneWindow.contentView.children.has(activeTab.view), true);
  assert.equal(activeTab.view.webContents.isDestroyed(), false);
  assert.equal(adapter.getState().url, 'https://example.com/retained');
  assert.equal(adapter.getState().agentAllowed, true);
  adapter.destroy();
});

test('Electron 浏览器快照排除隐藏和不可交互节点', async () => {
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
  });
  adapter.setMainWindow(createMainWindow());
  adapter.show();
  await adapter.navigate('https://example.com/');
  await adapter.getPageSnapshot();

  const script = adapter.ensureActiveTab().view.webContents.executedScripts.at(-1);
  assert.match(script, /style\.pointerEvents === 'none'/);
  assert.match(script, /Number\(style\.opacity\) === 0/);
  assert.match(script, /getAttribute\('aria-hidden'\) === 'true'/);
  assert.match(script, /hasAttribute\('inert'\)/);
  adapter.destroy();
});

test('Electron 浏览器适配层用独立受控标签加载真实产品页', async () => {
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
  });
  adapter.setMainWindow(createMainWindow());
  adapter.show();

  await adapter.openApp();
  const appTab = adapter.ensureActiveTab();
  assert.equal(appTab.appPreview, true);
  assert.match(appTab.view.options.webPreferences.preload, /app\/preload\.js$/);
  assert.equal(appTab.view.webContents.getURL(), 'msg-agent://app/?window=app-preview');

  await adapter.navigate('https://example.com/');
  const webTab = adapter.ensureActiveTab();
  assert.equal(webTab.appPreview, false);
  assert.equal(webTab.view.options.webPreferences.preload, undefined);
  assert.equal(appTab.view.webContents.getURL().startsWith('msg-agent:'), true);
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

test('Electron 浏览器适配层允许已鉴权的京东页面完成重定向链', async () => {
  let ensureBrowserLoginCount = 0;
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
    jdAuth: {
      async ensureBrowserLogin() {
        ensureBrowserLoginCount += 1;
        return true;
      },
    },
  });
  adapter.setMainWindow(createMainWindow());
  adapter.show();
  const tab = adapter.ensureActiveTab();
  let redirectPrevented = false;
  tab.view.webContents.loadURL = async function loadURL(url) {
    this.emit('will-redirect', {
      preventDefault() { redirectPrevented = true; },
    }, 'https://www.jd.com/redirected');
    this.url = url;
  };

  await adapter.navigate('https://item.jd.com/100.html');

  assert.equal(redirectPrevented, false);
  assert.equal(ensureBrowserLoginCount, 1);
  assert.equal(tab.jdNavigationAllowed, false);
  adapter.destroy();
});

test('Electron 浏览器适配层遇到 SSO 重定向时清理浏览器登录态并重试原页面', async () => {
  let ensureBrowserLoginCount = 0;
  let clearBrowserLoginCookiesCount = 0;
  const loadedUrls = [];
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: { async showSaveDialog() { return { canceled: true }; } },
    jdAuth: {
      async ensureBrowserLogin() {
        ensureBrowserLoginCount += 1;
        return true;
      },
      async clearBrowserLoginCookies() {
        clearBrowserLoginCookiesCount += 1;
      },
    },
  });
  adapter.setMainWindow(createMainWindow());
  adapter.show();
  const tab = adapter.ensureActiveTab();
  let redirectPrevented = false;
  tab.view.webContents.loadURL = async function loadURL(url) {
    loadedUrls.push(url);
    if (loadedUrls.length === 1) {
      this.emit('will-redirect', {
        preventDefault() { redirectPrevented = true; },
      }, `https://ssa.jd.com/sso/login?ReturnUrl=${encodeURIComponent(url)}`);
      const error = new Error('navigation aborted');
      error.code = 'ERR_ABORTED';
      throw error;
    }
    this.url = url;
  };

  await adapter.navigate('https://item.jd.com/100.html');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(redirectPrevented, true);
  assert.equal(clearBrowserLoginCookiesCount, 1);
  assert.equal(ensureBrowserLoginCount, 2);
  assert.deepEqual(loadedUrls, [
    'https://item.jd.com/100.html',
    'https://item.jd.com/100.html',
  ]);
  adapter.handleDebuggerMessage(tab, 'Network.requestWillBeSent', {
    requestId: 'reloaded-document', type: 'Document', request: { method: 'GET', url: loadedUrls[1], headers: {} },
  });
  adapter.handleDebuggerMessage(tab, 'Network.responseReceived', {
    requestId: 'reloaded-document', type: 'Document', response: { status: 200, url: loadedUrls[1], headers: {} },
  });
  assert.equal(tab.jdAuthRecoveryAttempted, true);
  tab.view.webContents.emit('will-redirect', { preventDefault() { redirectPrevented = true; } }, 'https://ssa.jd.com/sso/login');
  assert.equal(tab.jdSsoAttempted, true);
  assert.equal(clearBrowserLoginCookiesCount, 1);
  adapter.destroy();
});

test('日常浏览器从 HTTP 经 SSO 返回 HTTPS 后停止重复跳转', async () => {
  let recoveryCount = 0;
  const adapter = new ElectronBrowserAdapter({
    shell: { async openExternal() {} },
    dialog: {},
    jdAuth: {
      async ensureBrowserLogin() { return true; },
      async clearBrowserLoginCookies() { recoveryCount += 1; },
    },
  });
  adapter.setMainWindow(createMainWindow());
  const service = new BrowserService(adapter);
  const url = 'http://xq.5.jd.com/';
  const loginUrl = `http://ssa.jd.com/sso/login?ReturnUrl=${encodeURIComponent(url)}`;
  const returnedUrl = 'https://xq.5.jd.com/';
  await service.createTab({ url });
  const tab = adapter.ensureActiveTab();
  const webContents = tab.view.webContents;
  let prevented = false;
  const event = () => ({ preventDefault() { prevented = true; } });

  webContents.emit('will-navigate', event(), loginUrl);
  assert.equal(prevented, false);
  assert.equal(recoveryCount, 0);
  assert.equal(tab.jdSsoAttempted, true);

  webContents.emit('will-redirect', event(), 'https://other.jd.com/');
  assert.equal(tab.jdSsoReturned, false);
  webContents.emit('will-redirect', event(), returnedUrl);
  assert.equal(prevented, false);
  assert.equal(tab.jdSsoReturned, true);

  adapter.handleDebuggerMessage(tab, 'Network.requestWillBeSent', {
    requestId: 'document', type: 'Document', request: { method: 'GET', url: returnedUrl, headers: {} },
  });
  adapter.handleDebuggerMessage(tab, 'Network.responseReceived', {
    requestId: 'document', type: 'Document', response: { status: 200, url: returnedUrl, headers: {} },
  });
  assert.equal(tab.jdSsoAttempted, true);
  prevented = false;
  webContents.emit('will-redirect', event(), loginUrl);
  assert.equal(prevented, true);
  assert.match(tab.lastError, /单点登录后仍未获得页面访问权限/);
  await service.navigate(url);
  prevented = false;
  webContents.emit('will-navigate', event(), loginUrl);
  assert.equal(prevented, false);
  webContents.url = returnedUrl;
  webContents.emit('did-navigate', {}, returnedUrl);
  assert.equal(tab.jdSsoReturned, true);
  prevented = false;
  webContents.emit('will-navigate', event(), loginUrl);
  assert.equal(prevented, true);
  service.destroy();
});

test('Electron 浏览器适配层遇到主文档 401 或 403 时仅恢复一次并重试原页面', async () => {
  for (const status of [401, 403]) {
    let ensureBrowserLoginCount = 0;
    let clearBrowserLoginCookiesCount = 0;
    const adapter = new ElectronBrowserAdapter({
      shell: { async openExternal() {} },
      dialog: { async showSaveDialog() { return { canceled: true }; } },
      jdAuth: {
        async ensureBrowserLogin() {
          ensureBrowserLoginCount += 1;
          return true;
        },
        async clearBrowserLoginCookies() {
          clearBrowserLoginCookiesCount += 1;
        },
      },
    });
    adapter.setMainWindow(createMainWindow());
    adapter.show();
    const tab = adapter.ensureActiveTab();
    const url = `https://item.jd.com/${status}.html`;
    await adapter.navigate(url);

    adapter.handleDebuggerMessage(tab, 'Network.requestWillBeSent', {
      requestId: `document-${status}`,
      type: 'Document',
      request: { method: 'GET', url, headers: {} },
    });
    adapter.handleDebuggerMessage(tab, 'Network.responseReceived', {
      requestId: `document-${status}`,
      type: 'Document',
      response: { status, url, headers: {} },
    });
    adapter.handleDebuggerMessage(tab, 'Network.responseReceived', {
      requestId: `document-${status}`,
      type: 'Document',
      response: { status, url, headers: {} },
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(clearBrowserLoginCookiesCount, 1);
    assert.equal(ensureBrowserLoginCount, 2);
    assert.equal(tab.view.webContents.getURL(), url);
    adapter.destroy();
  }
});

test('关闭其他页签保留固定页签，关闭右侧页签按页签栏展示顺序计算', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://a.example.com/');
  await adapter.createTab('https://b.example.com/');
  await adapter.createTab('https://c.example.com/');
  const [first, second, third] = adapter.getState().tabs.map((tab) => tab.id);

  adapter.pinTab(third, true);
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [third, first, second]);

  adapter.closeOtherTabs(first);
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [third, first]);

  await adapter.createTab('https://d.example.com/');
  const fourth = adapter.getState().activeTabId;
  adapter.closeRightTabs(third);
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [third]);
  adapter.destroy();
});

test('固定页签排在最后打开时，关闭右侧页签仍按展示顺序关闭其右侧页签', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.createTab('https://a.example.com/');
  await adapter.createTab('https://b.example.com/');
  const [first, second] = adapter.getState().tabs.map((tab) => tab.id);
  adapter.pinTab(second, true);

  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [second, first]);
  adapter.closeRightTabs(second);
  assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [second]);
  adapter.destroy();
});

test('批量关闭页签不关闭产品预览页签', async () => {
  const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  adapter.setMainWindow(createMainWindow());
  await adapter.openApp();
  await adapter.createTab('https://example.com/');
  const webTabId = adapter.getState().activeTabId;

  adapter.closeOtherTabs(webTabId);
  const remaining = adapter.getState().tabs;
  assert.deepEqual(remaining.map((tab) => tab.appPreview), [true, false]);
  adapter.destroy();
});

test('跨窗口迁移复用原始页签视图并将事件切换到目标适配器', async () => {
  const source = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  const target = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
  const sourceWindow = createMainWindow();
  const targetWindow = createMainWindow();
  source.setMainWindow(sourceWindow);
  target.setMainWindow(targetWindow);
  await source.createTab('https://example.com/form');
  source.show();

  const tab = source.ensureActiveTab();
  const originalView = tab.view;
  const originalHistory = tab.view.webContents.navigationHistory;
  tab.view.webContents.runtimeState = { formValue: '未提交内容', scrollTop: 640 };
  let sourceStateChanges = 0;
  let targetStateChanges = 0;
  source.setStateListener(() => { sourceStateChanges += 1; });
  target.setStateListener(() => { targetStateChanges += 1; });

  source.transferTabTo(target, tab.id);
  target.show();

  assert.equal(source.getState().tabs.length, 0);
  assert.equal(target.ensureActiveTab().view, originalView);
  assert.equal(target.ensureActiveTab().view.webContents.navigationHistory, originalHistory);
  assert.deepEqual(target.ensureActiveTab().view.webContents.runtimeState, { formValue: '未提交内容', scrollTop: 640 });
  assert.equal(sourceWindow.contentView.children.has(originalView), false);
  assert.equal(targetWindow.contentView.children.has(originalView), true);

  const sourceChangesBeforeTitle = sourceStateChanges;
  const targetChangesBeforeTitle = targetStateChanges;
  originalView.webContents.emit('page-title-updated');
  assert.equal(sourceStateChanges, sourceChangesBeforeTitle);
  assert.equal(targetStateChanges, targetChangesBeforeTitle + 1);

  const targetChangesBeforeDebugger = targetStateChanges;
  originalView.webContents.debugger.emit('detach');
  assert.equal(sourceStateChanges, sourceChangesBeforeTitle);
  assert.equal(targetStateChanges, targetChangesBeforeDebugger + 1);

  originalView.webContents.emit('close');
  assert.notEqual(target.ensureActiveTab().view, originalView);
  assert.equal(targetWindow.contentView.children.has(originalView), false);
  assert.equal(source.getState().tabs.length, 0);
  assert.equal(targetWindow.destroyed, false);

  source.destroy();
  target.destroy();
});

test('关闭页签后聚焦最近的一个：优先右边，关最后一个则退回左边', async () => {
  // 每个场景都用全新适配层，避免页签在场景间残留
  const withTabs = async (count) => {
    const adapter = new ElectronBrowserAdapter({ shell: { async openExternal() {} }, dialog: {} });
    adapter.setMainWindow(createMainWindow());
    const ids = [];
    for (let index = 0; index < count; index += 1) {
      await adapter.createTab(`https://example.com/${index + 1}`);
      ids.push(adapter.getState().activeTabId);
    }
    assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), ids, '初始展示顺序应与打开顺序一致');
    return { adapter, ids };
  };

  // 3 个页签，关第 3 个(最后一个) → 聚焦第 2 个
  {
    const { adapter, ids: [, two, three] } = await withTabs(3);
    adapter.selectTab(three);
    adapter.closeTab(three);
    assert.equal(adapter.getState().activeTabId, two);
    adapter.destroy();
  }

  // 关第 2 个(中间) → 聚焦原第 3 个，而不是回到第 1 个
  {
    const { adapter, ids: [, two, three] } = await withTabs(3);
    adapter.selectTab(two);
    adapter.closeTab(two);
    assert.equal(adapter.getState().activeTabId, three);
    adapter.destroy();
  }

  // 关第 1 个 → 聚焦第 2 个
  {
    const { adapter, ids: [one, two] } = await withTabs(3);
    adapter.selectTab(one);
    adapter.closeTab(one);
    assert.equal(adapter.getState().activeTabId, two);
    adapter.destroy();
  }

  // 关的不是当前页签 → 焦点不动
  {
    const { adapter, ids: [one, , three] } = await withTabs(3);
    adapter.selectTab(one);
    adapter.closeTab(three);
    assert.equal(adapter.getState().activeTabId, one);
    adapter.destroy();
  }

  // 钉住的页签排在最前，“最近”要按展示顺序算而不是打开顺序
  {
    const { adapter, ids: [one, , three] } = await withTabs(3);
    adapter.pinTab(three, true);
    assert.deepEqual(adapter.getState().tabs.map((tab) => tab.id), [three, one, adapter.getState().tabs[2].id]);
    adapter.selectTab(three);
    adapter.closeTab(three);
    assert.equal(adapter.getState().activeTabId, one);
    adapter.destroy();
  }

  // 关掉仅剩的一个 → 没有可聚焦的页签
  {
    const { adapter, ids: [only] } = await withTabs(1);
    adapter.selectTab(only);
    adapter.closeTab(only);
    assert.equal(adapter.getState().activeTabId, null);
    adapter.destroy();
  }
});
