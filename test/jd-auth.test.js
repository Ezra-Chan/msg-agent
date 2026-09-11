'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const {
  JD_AUTH_COOKIE_NAME,
  JD_AUTH_PARTITION,
  JdAuthManager,
  buildJdLoginUrl,
  isJdLoginUrl,
  isJdUrl,
  normalizeUserInfo,
} = require('../app/browser/jd-auth');

class FakeCookies extends EventEmitter {
  constructor(cookies = []) {
    super();
    this.items = [...cookies];
  }

  async get(filter = {}) {
    return this.items.filter((cookie) => {
      if (filter.name && cookie.name !== filter.name) return false;
      if (!filter.url) return true;
      const hostname = new URL(filter.url).hostname;
      return hostname === cookie.domain.replace(/^\./, '') || hostname.endsWith(cookie.domain);
    });
  }

  async set(details) {
    const cookie = { ...details };
    delete cookie.url;
    this.items = this.items.filter((item) => item.name !== cookie.name || item.domain !== cookie.domain);
    this.items.push(cookie);
    this.emit('changed', {}, cookie, 'explicit', false);
  }

  async remove(url, name) {
    const hostname = new URL(url).hostname;
    const removedCookies = this.items.filter((cookie) => (
      cookie.name === name
      && (hostname === cookie.domain.replace(/^\./, '') || hostname.endsWith(cookie.domain))
    ));
    this.items = this.items.filter((cookie) => !removedCookies.includes(cookie));
    for (const cookie of removedCookies) this.emit('changed', {}, cookie, 'explicit', true);
  }
}

class FakeBrowserWindow extends EventEmitter {
  static instances = [];

  constructor(options) {
    super();
    this.options = options;
    this.destroyed = false;
    this.visible = false;
    this.webContents = new EventEmitter();
    FakeBrowserWindow.instances.push(this);
  }

  async loadURL(url) { this.url = url; }
  isDestroyed() { return this.destroyed; }
  show() { this.visible = true; }
  focus() {}

  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
}

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value, 'utf8'),
  decryptString: (value) => value.toString('utf8'),
};

function createToken(value, overrides = {}) {
  return {
    name: JD_AUTH_COOKIE_NAME,
    value,
    domain: '.jd.com',
    path: '/',
    secure: true,
    httpOnly: true,
    expirationDate: Date.now() / 1000 + 3600,
    ...overrides,
  };
}

function createManager(authCookies, browserCookies, storePath, authSession = {}) {
  return new JdAuthManager({
    authSession: { cookies: authCookies, ...authSession },
    browserSession: { cookies: browserCookies },
    BrowserWindow: FakeBrowserWindow,
    safeStorage: fakeSafeStorage,
    getParentWindow: () => null,
    storePath,
  });
}

function createStore(t) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-jd-auth-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  return path.join(tempDir, 'jd-auth.json');
}

function readStoredToken(storePath) {
  const stored = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  return JSON.parse(fakeSafeStorage.decryptString(Buffer.from(stored.encryptedToken, 'base64')));
}

test.beforeEach(() => {
  FakeBrowserWindow.instances = [];
});

test('京东登录地址使用生产 SSO 并携带 ReturnUrl', () => {
  const returnUrl = 'https://youshu.jd.com/report?id=1';
  assert.equal(
    buildJdLoginUrl(returnUrl),
    `https://ssa.jd.com/sso/login?ReturnUrl=${encodeURIComponent(returnUrl)}`,
  );
  assert.equal(isJdLoginUrl(buildJdLoginUrl(returnUrl)), true);
  assert.equal(isJdUrl('https://api.jd.com/user'), true);
  assert.equal(isJdUrl('https://example.com/'), false);
});

test('启动时只把加密 token 恢复到产品登录会话', async (t) => {
  const storePath = createStore(t);
  fs.writeFileSync(storePath, JSON.stringify({
    version: 1,
    encryptedToken: Buffer.from(JSON.stringify(createToken('stored-token'))).toString('base64'),
  }));
  const authCookies = new FakeCookies();
  const browserCookies = new FakeCookies();
  const manager = createManager(authCookies, browserCookies, storePath);

  await manager.start();

  assert.equal((await manager.getTokenCookie()).value, 'stored-token');
  assert.equal(await manager.getTokenCookie(manager.browserSession), null);
  assert.equal(FakeBrowserWindow.instances.length, 0);
  manager.destroy();
});

test('产品无登录态时使用独立会话弹窗登录并保存 token', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies();
  const browserCookies = new FakeCookies();
  const manager = createManager(authCookies, browserCookies, storePath);

  const loginPromise = manager.ensureLogin('https://item.jd.com/100.html');
  await new Promise((resolve) => setImmediate(resolve));
  const loginWindow = FakeBrowserWindow.instances[0];
  assert.equal(loginWindow.url, buildJdLoginUrl('https://item.jd.com/100.html'));
  assert.equal(loginWindow.options.webPreferences.partition, JD_AUTH_PARTITION);

  await authCookies.set({ url: 'https://jd.com/', ...createToken('product-token') });

  assert.equal(await loginPromise, true);
  assert.equal(loginWindow.destroyed, true);
  assert.equal(readStoredToken(storePath).value, 'product-token');
  assert.equal(await manager.getTokenCookie(manager.browserSession), null);
  manager.destroy();
});

test('浏览器无登录态时主动注入产品 token', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([createToken('product-token')]);
  const browserCookies = new FakeCookies([
    { name: 'ssa.ticket', value: 'stale-ticket', domain: '.jd.com', path: '/', secure: true },
    { name: 'xingyun-lang', value: 'zh_CN', domain: '.jd.com', path: '/', secure: true },
  ]);
  const manager = createManager(authCookies, browserCookies, storePath);

  assert.equal(await manager.ensureBrowserLogin('https://item.jd.com/100.html'), true);

  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'product-token');
  assert.equal(browserCookies.items.some((cookie) => cookie.name === 'ssa.ticket'), false);
  assert.equal(browserCookies.items.find((cookie) => cookie.name === 'xingyun-lang')?.value, 'zh_CN');
  assert.equal(FakeBrowserWindow.instances.length, 0);
  manager.destroy();
});

test('浏览器已有不同账号登录态时由产品登录态覆盖', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([
    createToken('product-token'),
    { name: 'jd.erp.lang', value: 'zh_CN', domain: '.jd.com', path: '/', secure: true },
    { name: 'foreign-cookie', value: 'private', domain: '.example.com', path: '/', secure: true },
  ]);
  const browserCookies = new FakeCookies([
    createToken('browser-token'),
    { name: 'ssa.ticket', value: 'old-ticket', domain: '.jd.com', path: '/', secure: true },
    { name: 'sso.jd.com', value: 'old-sso', domain: '.jd.com', path: '/', secure: true },
    { name: 'xingyun-lang', value: 'en_US', domain: '.jd.com', path: '/', secure: true },
  ]);
  const manager = createManager(authCookies, browserCookies, storePath);

  assert.equal(await manager.ensureBrowserLogin('https://item.jd.com/100.html'), true);

  assert.equal((await manager.getTokenCookie()).value, 'product-token');
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'product-token');
  assert.equal(browserCookies.items.find((cookie) => cookie.name === 'jd.erp.lang')?.value, 'zh_CN');
  assert.equal(browserCookies.items.some((cookie) => cookie.name === 'foreign-cookie'), false);
  assert.equal(browserCookies.items.some((cookie) => cookie.name === 'ssa.ticket'), false);
  assert.equal(browserCookies.items.some((cookie) => cookie.name === 'sso.jd.com'), false);
  assert.equal(browserCookies.items.find((cookie) => cookie.name === 'xingyun-lang')?.value, 'en_US');
  manager.destroy();
});

test('浏览器与产品 token 一致时保留已有业务 Cookie', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([createToken('shared-token')]);
  const browserCookies = new FakeCookies([
    createToken('shared-token'),
    { name: 'xingyun-lang', value: 'zh_CN', domain: '.jd.com', path: '/', secure: true },
  ]);
  const manager = createManager(authCookies, browserCookies, storePath);

  assert.equal(await manager.ensureBrowserLogin('https://item.jd.com/100.html'), true);

  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'shared-token');
  assert.equal(browserCookies.items.find((cookie) => cookie.name === 'xingyun-lang')?.value, 'zh_CN');
  manager.destroy();
});

test('浏览器内部重新登录不会覆盖产品登录态', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies();
  const browserCookies = new FakeCookies();
  const manager = createManager(authCookies, browserCookies, storePath);
  await manager.start();
  await authCookies.set({ url: 'https://jd.com/', ...createToken('product-token') });

  await browserCookies.set({ url: 'https://jd.com/', ...createToken('browser-token') });
  const headers = await manager.getAuthHeaders('https://api.jd.com/user');

  assert.match(headers.Cookie, /ssa\.global\.ticket=product-token/);
  assert.equal(readStoredToken(storePath).value, 'product-token');
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'browser-token');
  manager.destroy();
});

test('产品登录态失效重登时不清理浏览器 token', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([createToken('expired-product-token')]);
  const browserCookies = new FakeCookies([createToken('browser-token')]);
  const manager = createManager(authCookies, browserCookies, storePath);
  await manager.start();

  const loginPromise = manager.login('https://item.jd.com/100.html', { force: true });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(await manager.getTokenCookie(), null);
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'browser-token');

  await authCookies.set({ url: 'https://jd.com/', ...createToken('renewed-product-token') });
  assert.equal(await loginPromise, true);
  assert.equal((await manager.getTokenCookie()).value, 'renewed-product-token');
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'browser-token');
  manager.destroy();
});

test('产品京东请求鉴权失败时仅在产品会话重登并重试', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([createToken('expired-product-token')]);
  const browserCookies = new FakeCookies([createToken('browser-token')]);
  const requests = [];
  const manager = createManager(authCookies, browserCookies, storePath, {
    async fetch(url, options) {
      requests.push({ url, options });
      return requests.length === 1 ? { status: 403, url } : { status: 200, url };
    },
  });
  await manager.start();

  const requestPromise = manager.fetch('https://api.jd.com/user', { method: 'GET' });
  await new Promise((resolve) => setImmediate(resolve));
  await authCookies.set({ url: 'https://jd.com/', ...createToken('renewed-product-token') });

  const response = await requestPromise;
  assert.equal(response.status, 200);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.credentials, 'include');
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'browser-token');
  manager.destroy();
});

test('清理浏览器失效登录态不影响产品登录态和业务 Cookie', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies();
  const browserCookies = new FakeCookies([
    createToken('expired-browser-token'),
    { name: 'ssa.ticket', value: 'expired-ticket', domain: '.jd.com', path: '/', secure: true },
    { name: 'X-JACP-TOKEN', value: 'expired-jacp', domain: '.jd.com', path: '/', secure: true },
    { name: 'xingyun-lang', value: 'zh_CN', domain: '.jd.com', path: '/', secure: true },
  ]);
  const manager = createManager(authCookies, browserCookies, storePath);
  await manager.start();
  await authCookies.set({ url: 'https://jd.com/', ...createToken('product-token') });

  await manager.clearBrowserLoginCookies();

  assert.equal((await manager.getTokenCookie()).value, 'product-token');
  assert.equal(await manager.getTokenCookie(manager.browserSession), null);
  assert.equal(browserCookies.items.some((cookie) => cookie.name === 'ssa.ticket'), false);
  assert.equal(browserCookies.items.some((cookie) => cookie.name === 'X-JACP-TOKEN'), false);
  assert.equal(browserCookies.items.find((cookie) => cookie.name === 'xingyun-lang')?.value, 'zh_CN');
  assert.equal(readStoredToken(storePath).value, 'product-token');
  manager.destroy();
});

test('退出产品账号不清理内置浏览器登录态', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies();
  const browserCookies = new FakeCookies([createToken('browser-token')]);
  const manager = createManager(authCookies, browserCookies, storePath, {
    async fetch(url) {
      return {
        ok: true,
        status: 200,
        url,
        async json() {
          return { code: 200, data: { name: '张三', organizationName: '京东集团-前端研发部' } };
        },
      };
    },
  });
  await manager.start();
  await authCookies.set({ url: 'https://jd.com/', ...createToken('product-token') });

  assert.equal((await manager.getStatus()).loggedIn, true);
  await manager.logout();

  assert.equal((await manager.getStatus()).loggedIn, false);
  assert.equal(await manager.getTokenCookie(), null);
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'browser-token');
  assert.equal(fs.existsSync(storePath), false);
  manager.destroy();
});

test('状态检查发现产品 Token 失效时不弹登录窗并返回未登录', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies();
  const browserCookies = new FakeCookies([createToken('browser-token')]);
  const manager = createManager(authCookies, browserCookies, storePath, {
    async fetch(url) {
      return {
        ok: true,
        status: 200,
        url,
        async json() { return { code: 401, message: '请先登录' }; },
      };
    },
  });
  await manager.start();
  await authCookies.set({ url: 'https://jd.com/', ...createToken('expired-product-token') });

  assert.deepEqual(await manager.getStatus(), { loggedIn: false, userInfo: null });
  assert.equal(FakeBrowserWindow.instances.length, 0);
  assert.equal(await manager.getTokenCookie(), null);
  assert.equal((await manager.getTokenCookie(manager.browserSession)).value, 'browser-token');
  assert.equal(fs.existsSync(storePath), false);
  manager.destroy();
});

test('从用户资料提取姓名与末级部门', () => {
  assert.deepEqual(normalizeUserInfo({
    data: {
      name: '张三',
      avatar: 'https://img.example.com/avatar.jpg',
      organizationName: '京东集团-零售事业群-前端研发部',
    },
  }), {
    name: '张三',
    department: '前端研发部',
    avatarUrl: 'https://img.example.com/avatar.jpg',
  });
});

test('登录后直接获取当前用户资料并缓存', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([createToken('product-token')]);
  const browserCookies = new FakeCookies();
  const requests = [];
  const manager = createManager(authCookies, browserCookies, storePath, {
    async fetch(url, options) {
      requests.push({ url, options });
      return {
        ok: true,
        status: 200,
        url,
        async json() {
          return {
            code: 200,
            data: {
              name: '张三',
              avatar: 'https://img.example.com/avatar.jpg',
              organizationName: '京东集团-零售事业群-前端研发部',
            },
          };
        },
      };
    },
  });

  const userInfo = await manager.getUserInfo();

  assert.deepEqual(userInfo, {
    name: '张三',
    department: '前端研发部',
    avatarUrl: 'https://img.example.com/avatar.jpg',
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://dongtest-api.jd.com/api/v1/users/getLoginUser');
  assert.deepEqual(await manager.getUserInfo(), userInfo);
  assert.equal(requests.length, 1);
  manager.destroy();
});

test('用户资料接口返回未登录时重新登录并重试', async (t) => {
  const storePath = createStore(t);
  const authCookies = new FakeCookies([createToken('expired-product-token')]);
  const browserCookies = new FakeCookies();
  const requests = [];
  const loginCalls = [];
  const manager = createManager(authCookies, browserCookies, storePath, {
    async fetch(url) {
      requests.push(url);
      return {
        ok: true,
        status: 200,
        url,
        async json() {
          if (requests.length === 1) return { code: 401, message: '请先登录' };
          return {
            code: 200,
            data: {
              name: '李四',
              avatar: '',
              organizationName: '京东集团-技术部',
            },
          };
        },
      };
    },
  });
  manager.login = async (url, options) => {
    loginCalls.push({ url, options });
    return true;
  };

  assert.deepEqual(await manager.getUserInfo(), {
    name: '李四',
    department: '技术部',
    avatarUrl: '',
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(loginCalls, [{
    url: 'https://dongtest-api.jd.com/api/v1/users/getLoginUser',
    options: { force: true },
  }]);
  manager.destroy();
});
