'use strict';

const { httpFallbackUrl, normalizeBrowserUrl } = require('./browser-url');
const { PRODUCT_PREVIEW_URL } = require('./app-preview-protocol');

const SENSITIVE_FIELD = /(?:token|password|passwd|secret|authorization|cookie|api[_-]?key|access[_-]?key)/i;
const REDACTED = '[已脱敏]';

function redactSensitiveFields(value) {
  if (Array.isArray(value)) return value.map(redactSensitiveFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    SENSITIVE_FIELD.test(key) ? REDACTED : redactSensitiveFields(item),
  ]));
}

function sanitizeAgentResponseBody(result) {
  if (!result || result.base64Encoded || typeof result.body !== 'string') return result;
  try {
    const parsed = JSON.parse(result.body);
    const body = JSON.stringify(redactSensitiveFields(parsed));
    return { ...result, body, size: Buffer.byteLength(body) };
  } catch (_) {
    const body = result.body.replace(
      /((?:token|password|passwd|secret|authorization|cookie|api[_-]?key|access[_-]?key)\s*[=:]\s*)([^&\s,;]+)/gi,
      `$1${REDACTED}`,
    );
    return { ...result, body, size: Buffer.byteLength(body) };
  }
}

const AGENT_METHODS = new Set([
  'getAgentState', 'open', 'navigate', 'goBack', 'goForward', 'reload', 'stop', 'getPageSnapshot', 'click', 'fill',
  'pressKey', 'getConsoleLogs', 'getRequests', 'getResponseBody', 'takeScreenshot', 'waitFor',
]);

class BrowserService {
  constructor(adapter) {
    this.adapter = adapter;
    this.state = adapter.getState();
    this.onStateChange = () => {};
    this.onDebugChange = () => {};
    adapter.setStateListener((state) => {
      this.state = state;
      this.onStateChange(state);
    });
    adapter.setDebugListener?.((data) => this.onDebugChange(data));
  }

  setStateListener(listener) { this.onStateChange = typeof listener === 'function' ? listener : () => {}; }
  setDebugListener(listener) { this.onDebugChange = typeof listener === 'function' ? listener : () => {}; }
  setAgentVisibilityHandler(handler) { this.ensureAgentVisible = typeof handler === 'function' ? handler : null; }
  setMainWindow(mainWindow) { this.adapter.setMainWindow(mainWindow); }

  async open(input) {
    this.adapter.show();
    if (input === PRODUCT_PREVIEW_URL) {
      await this.adapter.openApp();
      return this.getState();
    }
    const url = normalizeBrowserUrl(input);
    if (url) await this.adapter.navigate(url, { fallbackUrl: httpFallbackUrl(input, url) });
    return this.getState();
  }

  close() { this.adapter.hide(); return this.getState(); }

  async createTab(input) {
    const options = input && typeof input === 'object' ? input : { url: input };
    const url = normalizeBrowserUrl(options.url);
    await this.adapter.createTab(url, { incognito: options.incognito === true, fallbackUrl: httpFallbackUrl(options.url, url) });
    return this.getState();
  }

  closeTab(tabId, options) { this.adapter.closeTab(tabId, options); return this.getState(); }
  closeOtherTabs(tabId) { this.adapter.closeOtherTabs(tabId); return this.getState(); }
  closeRightTabs(tabId) { this.adapter.closeRightTabs(tabId); return this.getState(); }
  selectTab(tabId) { this.adapter.selectTab(tabId); return this.getState(); }
  reorderTab(tabId, targetTabId, position) { this.adapter.reorderTab(tabId, targetTabId, position); return this.getState(); }
  transferTabTo(targetService, tabId, targetTabId, position) { return this.adapter.transferTabTo(targetService.adapter, tabId, targetTabId, position); }
  pinTab(tabId, pinned) { this.adapter.pinTab(tabId, pinned); return this.getState(); }

  async navigate(input) {
    if (input === PRODUCT_PREVIEW_URL) {
      await this.adapter.openApp();
      return this.getState();
    }
    const url = normalizeBrowserUrl(input);
    if (!url) throw new Error('请输入网页地址');
    await this.adapter.navigate(url, { fallbackUrl: httpFallbackUrl(input, url) });
    return this.getState();
  }

  setBounds(bounds) { this.adapter.setBounds(bounds); return this.getState(); }
  setOverlayOpen(open) { this.adapter.setOverlayOpen(open); return this.getState(); }
  goBack() { this.adapter.goBack(); return this.getState(); }
  goForward() { this.adapter.goForward(); return this.getState(); }
  reload(tabId) { this.adapter.reload(tabId); return this.getState(); }
  stop() { this.adapter.stop(); return this.getState(); }
  openDevTools() { this.adapter.openDevTools(); return this.getState(); }
  setDeviceProfile(profile, size) { this.adapter.setDeviceProfile(profile, size); return this.getState(); }
  setZoomFactor(factor) { this.adapter.setZoomFactor(factor); return this.getState(); }
  setAgentAllowed(allowed) { this.adapter.setAgentAllowed(allowed); return this.getState(); }
  clearDebugData() { this.adapter.clearDebugData(); return this.getState(); }
  getConsoleLogs(options) { return this.adapter.getConsoleLogs(options); }
  getRequests(options) { return this.adapter.getRequests(options); }
  getResponseBody(requestId) { return this.adapter.getResponseBody(requestId); }
  takeScreenshot(options) { return this.adapter.takeScreenshot(options); }
  getPageSnapshot() { return this.adapter.getPageSnapshot(); }
  click(target) { return this.adapter.click(target); }
  fill(target, value) { return this.adapter.fill(target, value); }
  pressKey(key) { this.adapter.pressKey(key); return true; }
  waitFor(options) { return this.adapter.waitFor(options); }

  getAgentState() {
    const state = this.getState();
    return { ...state, tabs: (state.tabs || []).filter((tab) => tab.id === state.activeTabId) };
  }

  async invokeAgent(method, args = []) {
    if (this.getState().incognito) throw new Error('无痕页签不向 Agent 开放，请先切换普通页签');
    if (!AGENT_METHODS.has(method) || typeof this[method] !== 'function') throw new Error('不支持的浏览器工具');
    if (!this.getState().visible && this.ensureAgentVisible) await this.ensureAgentVisible();
    if (method !== 'open' && !this.getState().visible) throw new Error('请先打开内置浏览器');
    const result = await this[method](...args);
    return method === 'getResponseBody' ? sanitizeAgentResponseBody(result) : result;
  }

  getState() { this.state = this.adapter.getState(); return this.state; }
  destroy() { this.adapter.destroy(); }
}

module.exports = { BrowserService, AGENT_METHODS, PRODUCT_PREVIEW_URL, sanitizeAgentResponseBody };
