'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { BrowserService, PRODUCT_PREVIEW_URL, sanitizeAgentResponseBody } = require('../app/browser/browser-service');
const { getBrowserWindowState, IPC_METHODS, scaleBrowserBounds } = require('../app/browser/browser-controller');
const { httpFallbackUrl, isAllowedExternalUrl, isAllowedShellUrl, normalizeBrowserUrl } = require('../app/browser/browser-url');
const { normalizeConsoleLevel, parseKeyInput, sanitizeHeaders, sanitizeUrl } = require('../app/browser/electron-browser-adapter');

class FakeBrowserAdapter {
  constructor() {
    this.state = {
      visible: false,
      activeTabId: 'tab-1',
      tabs: [{ id: 'tab-1', title: '', url: '' }],
      url: '',
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      agentAllowed: true,
      error: '',
    };
    this.listener = () => {};
    this.bounds = null;
    this.calls = [];
  }

  setStateListener(listener) { this.listener = listener; }
  setDebugListener() {}
  setMainWindow() {}
  getState() { return { ...this.state }; }
  show() { this.state.visible = true; this.listener(this.getState()); }
  hide() { this.state.visible = false; this.listener(this.getState()); }
  setBounds(bounds) { this.bounds = bounds; }
  async navigate(url) { this.state.url = url; this.listener(this.getState()); }
  async openApp() { this.state.url = PRODUCT_PREVIEW_URL; this.listener(this.getState()); }
  async createTab(url) {
    const id = `tab-${this.state.tabs.length + 1}`;
    this.state.tabs.push({ id, title: '', url: url || '' });
    this.state.activeTabId = id;
    this.state.url = url || '';
  }
  closeTab(tabId) { this.state.tabs = this.state.tabs.filter((tab) => tab.id !== tabId); }
  closeOtherTabs(tabId) { this.calls.push(['closeOtherTabs', tabId]); }
  closeRightTabs(tabId) { this.calls.push(['closeRightTabs', tabId]); }
  pinTab(tabId, pinned) { this.calls.push(['pinTab', tabId, pinned]); }
  selectTab(tabId) { this.state.activeTabId = tabId; }
  setAgentAllowed(allowed) { this.state.agentAllowed = allowed; }
  getConsoleLogs() { return [{ level: 'error', message: 'demo' }]; }
  getRequests() { return [{ id: 'request-1', url: 'https://example.com' }]; }
  goBack() {}
  goForward() {}
  reload(tabId) { this.calls.push(['reload', tabId]); }
  stop() {}
  destroy() {}
}

test('更新退出时不读取已销毁浏览器窗口属性', () => {
  const destroyedWindow = {
    isDestroyed: () => true,
    get id() { throw new Error('Object has been destroyed'); },
    isVisible() { throw new Error('Object has been destroyed'); },
  };
  assert.deepEqual(getBrowserWindowState(destroyedWindow), { windowId: null, visible: false });
  assert.deepEqual(getBrowserWindowState(null), { windowId: null, visible: false });
  assert.deepEqual(getBrowserWindowState({ isDestroyed: () => false, id: 42, isVisible: () => true }), { windowId: 42, visible: true });
});

test('浏览器地址自动补全 https 协议', () => {
  assert.equal(normalizeBrowserUrl('example.com/path'), 'https://example.com/path');
  assert.equal(normalizeBrowserUrl('xq.5.jd.com:443/requirements'), 'https://xq.5.jd.com/requirements');
  assert.equal(normalizeBrowserUrl('example.com:8080/path'), 'https://example.com:8080/path');
  assert.equal(httpFallbackUrl('example.com:8080/path', normalizeBrowserUrl('example.com:8080/path')), 'http://example.com:8080/path');
  assert.equal(httpFallbackUrl('https://example.com', normalizeBrowserUrl('https://example.com')), '');
  assert.equal(httpFallbackUrl('http://example.com', normalizeBrowserUrl('http://example.com')), '');
  assert.equal(httpFallbackUrl('研发工具', normalizeBrowserUrl('研发工具')), '');
});

test('搜索词使用搜索引擎且无痕页签拒绝所有 Agent 工具', async () => {
  assert.equal(normalizeBrowserUrl('研发工具'), 'https://www.bing.com/search?q=%E7%A0%94%E5%8F%91%E5%B7%A5%E5%85%B7');
  const adapter = new FakeBrowserAdapter();
  adapter.state.incognito = true;
  const service = new BrowserService(adapter);
  await assert.rejects(service.invokeAgent('getAgentState'), /无痕页签/);
  await assert.rejects(service.invokeAgent('open', ['https://example.com']), /无痕页签/);
});

test('本地开发地址也先尝试 https 协议', () => {
  assert.equal(normalizeBrowserUrl('localhost:3000/demo'), 'https://localhost:3000/demo');
  assert.equal(normalizeBrowserUrl('127.0.0.1:5173'), 'https://127.0.0.1:5173/');
  assert.equal(httpFallbackUrl('localhost:3000/demo', normalizeBrowserUrl('localhost:3000/demo')), 'http://localhost:3000/demo');
  assert.equal(httpFallbackUrl('127.0.0.1:5173', normalizeBrowserUrl('127.0.0.1:5173')), 'http://127.0.0.1:5173/');
});

test('浏览器拒绝非网页协议', () => {
  assert.throws(() => normalizeBrowserUrl('file:///tmp/demo'), /仅支持 http 和 https/);
  assert.throws(() => normalizeBrowserUrl('javascript:alert(1)'), /仅支持 http 和 https/);
});

test('外部打开仅允许明确的协议白名单', () => {
  assert.equal(isAllowedExternalUrl('mailto:user@example.com'), true);
  assert.equal(isAllowedExternalUrl('tel:+8613800138000'), true);
  assert.equal(isAllowedExternalUrl('file:///tmp/demo'), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('custom-protocol://open'), false);
  assert.equal(isAllowedExternalUrl('https://example.com'), false);
});

test('系统默认应用仅打开安全链接协议', () => {
  assert.equal(isAllowedShellUrl('https://example.com'), true);
  assert.equal(isAllowedShellUrl('http://example.com'), true);
  assert.equal(isAllowedShellUrl('ftp://example.com/file.zip'), true);
  assert.equal(isAllowedShellUrl('mailto:user@example.com'), true);
  assert.equal(isAllowedShellUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedShellUrl('file:///tmp/demo'), false);
});

test('浏览器服务通过适配层打开和导航', async () => {
  const adapter = new FakeBrowserAdapter();
  adapter.navigate = async (url, options) => { adapter.calls.push([url, options]); adapter.state.url = url; };
  const service = new BrowserService(adapter);

  const state = await service.open('example.com');
  assert.equal(state.visible, true);
  assert.equal(state.url, 'https://example.com/');
  assert.equal((await service.navigate('example.com:8080/path')).url, 'https://example.com:8080/path');
  assert.deepEqual(adapter.calls, [
    ['https://example.com/', { fallbackUrl: 'http://example.com/' }],
    ['https://example.com:8080/path', { fallbackUrl: 'http://example.com:8080/path' }],
  ]);
  await service.navigate('https://example.com/path');
  assert.deepEqual(adapter.calls.at(-1), ['https://example.com/path', { fallbackUrl: '' }]);

  adapter.createTab = async (url, options) => { adapter.calls.push([url, options]); };
  await service.createTab('example.org');
  assert.deepEqual(adapter.calls.at(-1), ['https://example.org/', { incognito: false, fallbackUrl: 'http://example.org/' }]);

  service.setBounds({ x: 10, y: 20, width: 800, height: 600 });
  assert.deepEqual(adapter.bounds, { x: 10, y: 20, width: 800, height: 600 });

  assert.equal(service.close().visible, false);
});

test('内置浏览器边界随 App 缩放比例换算为原生坐标', () => {
  assert.deepEqual(scaleBrowserBounds({ x: 10, y: 50, width: 1000, height: 600 }, 1.25), {
    x: 12.5,
    y: 62.5,
    width: 1250,
    height: 750,
  });
  assert.deepEqual(scaleBrowserBounds({ x: 10, y: 50, width: 1000, height: 600 }, 0), {
    x: 10,
    y: 50,
    width: 1000,
    height: 600,
  });
});

test('Agent 默认可操作已打开的内置浏览器', async () => {
  const adapter = new FakeBrowserAdapter();
  const service = new BrowserService(adapter);

  await assert.rejects(() => service.invokeAgent('navigate', ['example.com']), /打开内置浏览器/);
  await service.open();
  await service.invokeAgent('navigate', ['example.com']);
  assert.equal(service.getState().url, 'https://example.com/');
  assert.deepEqual(await service.invokeAgent('getConsoleLogs'), [{ level: 'error', message: 'demo' }]);
  await assert.rejects(() => service.invokeAgent('destroy'), /不支持的浏览器工具/);
});

test('Agent 首次调用浏览器工具时才自动显示内置浏览器', async () => {
  const adapter = new FakeBrowserAdapter();
  const service = new BrowserService(adapter);
  let opened = 0;
  service.setAgentVisibilityHandler(async () => {
    opened += 1;
    await service.open();
  });

  assert.equal(service.getState().visible, false);
  await service.invokeAgent('navigate', ['example.com']);
  assert.equal(opened, 1);
  assert.equal(service.getState().visible, true);
  assert.equal(service.getState().url, 'https://example.com/');

  await service.invokeAgent('getAgentState');
  assert.equal(opened, 1);

  service.close();
  assert.equal(service.getState().visible, false);
  await service.invokeAgent('getAgentState');
  assert.equal(opened, 2);
  assert.equal(service.getState().visible, true);
});

test('Agent 可通过受控地址打开带真实 IPC 的产品页面', async () => {
  const adapter = new FakeBrowserAdapter();
  const service = new BrowserService(adapter);
  await service.invokeAgent('open', [PRODUCT_PREVIEW_URL]);

  assert.equal(service.getState().url, PRODUCT_PREVIEW_URL);
  assert.equal(service.getState().visible, true);
});

test('浏览器 MCP 的打开操作使用服务 open 以支持产品预览地址', () => {
  const source = fs.readFileSync('app/browser/browser-mcp-server.js', 'utf8');
  assert.match(source, /browser_open:\s*\(args\)\s*=>\s*\['open',\s*\[args\.url\]\]/);
  assert.match(source, /browser_navigate:\s*\(args\)\s*=>\s*\['navigate',\s*\[args\.url\]\]/);
});

test('调试请求头会脱敏敏感凭证', () => {
  assert.deepEqual(sanitizeHeaders({
    Authorization: 'Bearer secret',
    Cookie: 'session=secret',
    'X-Auth-Token': 'secret',
    Accept: 'application/json',
  }), {
    Authorization: '[已脱敏]',
    Cookie: '[已脱敏]',
    'X-Auth-Token': '[已脱敏]',
    Accept: 'application/json',
  });
});

test('网络请求 URL 会脱敏敏感查询参数', () => {
  assert.equal(
    sanitizeUrl('https://example.com/callback?token=secret&code=visible'),
    'https://example.com/callback?token=%5B%E5%B7%B2%E8%84%B1%E6%95%8F%5D&code=visible',
  );
});

test('发送给 Agent 的 JSON 响应会递归脱敏', () => {
  const result = sanitizeAgentResponseBody({
    body: JSON.stringify({ user: { accessToken: 'secret', name: 'demo' }, password: '123456' }),
    base64Encoded: false,
    size: 1,
  });
  assert.deepEqual(JSON.parse(result.body), {
    user: { accessToken: '[已脱敏]', name: 'demo' },
    password: '[已脱敏]',
  });
  assert.equal(
    sanitizeAgentResponseBody({ body: 'access_token=secret&name=demo', base64Encoded: false }).body,
    'access_token=[已脱敏]&name=demo',
  );
});

test('Electron 数字控制台级别转换为可筛选名称', () => {
  assert.equal(normalizeConsoleLevel(0), 'verbose');
  assert.equal(normalizeConsoleLevel(2), 'warning');
  assert.equal(normalizeConsoleLevel(3), 'error');
  assert.equal(normalizeConsoleLevel('warn'), 'warning');
});

test('Agent 按键支持组合键修饰符', () => {
  assert.deepEqual(parseKeyInput('Control+Shift+R'), { keyCode: 'R', modifiers: ['control', 'shift'] });
  assert.deepEqual(parseKeyInput('Enter'), { keyCode: 'Enter', modifiers: [] });
});

test('Agent 状态仅暴露当前标签页', () => {
  const adapter = new FakeBrowserAdapter();
  adapter.state.tabs.push({ id: 'tab-2', title: '其他页面', url: 'https://private.example.com' });
  const service = new BrowserService(adapter);
  const state = service.getAgentState();
  assert.deepEqual(state.tabs.map((tab) => tab.id), ['tab-1']);
});

test('页签批量关闭与固定操作转发到适配层', () => {
  const adapter = new FakeBrowserAdapter();
  adapter.state.tabs.push({ id: 'tab-2', title: '其他页面', url: 'https://example.com' });
  const service = new BrowserService(adapter);

  service.pinTab('tab-2', true);
  service.reload('tab-2');
  service.closeOtherTabs('tab-1');
  service.closeRightTabs('tab-1');

  assert.deepEqual(adapter.calls, [
    ['pinTab', 'tab-2', true],
    ['reload', 'tab-2'],
    ['closeOtherTabs', 'tab-1'],
    ['closeRightTabs', 'tab-1'],
  ]);
  assert.deepEqual(service.closeOtherTabs('tab-1').tabs.map((tab) => tab.id), ['tab-1', 'tab-2']);
});

test('浏览器 IPC 通道在服务层都有对应方法', () => {
  const service = new BrowserService(new FakeBrowserAdapter());
  const missing = Object.entries(IPC_METHODS)
    .filter(([, method]) => typeof service[method] !== 'function')
    .map(([channel]) => channel);
  assert.deepEqual(missing, []);
});
