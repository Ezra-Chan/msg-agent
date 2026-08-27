'use strict';

const fs = require('fs');
const { dataPath } = require('../../lib/paths');

const BROWSER_PARTITION = 'persist:msg-agent-browser';
const JD_AUTH_PARTITION = 'persist:msg-agent-jd-auth';
const JD_AUTH_COOKIE_NAME = 'ssa.global.ticket';
const JD_AUTH_STORE_PATH = dataPath('jd-auth.json');
const JD_DEFAULT_RETURN_URL = 'https://www.jd.com/';
const JD_SSO_LOGIN_URL = 'https://ssa.jd.com/sso/login';
const JOYSPACE_HOME_URL = 'https://joyspace.jd.com/';
const JOYSPACE_API_URL = 'https://apijoyspace.jd.com';
const JOYSPACE_TOKEN_COOKIE_NAME = 'token';
const AUTH_STORE_VERSION = 1;
const AUTH_FAILURE_STATUS = 401;
const AUTH_FORBIDDEN_STATUS = 403;

function parseWebUrl(input) {
  try {
    const url = new URL(input);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch (_) {
    return null;
  }
}

function isJdUrl(input) {
  const url = parseWebUrl(input);
  return !!url && (url.hostname === 'jd.com' || url.hostname.endsWith('.jd.com'));
}

function isJdLoginUrl(input) {
  const url = parseWebUrl(input);
  return !!url && url.hostname === 'ssa.jd.com' && url.pathname === '/sso/login';
}

function isJdSsoUrl(input) {
  return parseWebUrl(input)?.hostname === 'ssa.jd.com';
}

function isJdAuthFailureStatus(status) {
  const normalizedStatus = Number(status);
  return normalizedStatus === AUTH_FAILURE_STATUS || normalizedStatus === AUTH_FORBIDDEN_STATUS;
}

function normalizeReturnUrl(input) {
  return parseWebUrl(input)?.toString() || JD_DEFAULT_RETURN_URL;
}

function buildJdLoginUrl(returnUrl) {
  return `${JD_SSO_LOGIN_URL}?ReturnUrl=${encodeURIComponent(normalizeReturnUrl(returnUrl))}`;
}

function decodeJoyspaceUserId(token) {
  const payload = String(token || '').split('.')[1];
  if (!payload) return '';
  try {
    return String(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).id || '');
  } catch (_) {
    return '';
  }
}

function getTerminalDepartment(fullDepartment) {
  return String(fullDepartment || '').split(/[-/＞>]/).map((part) => part.trim()).filter(Boolean).at(-1) || '';
}

function normalizeUserInfo(payload) {
  const data = payload?.data;
  if (!data || typeof data !== 'object') return null;
  const membership = data.membership && typeof data.membership === 'object' ? data.membership : {};
  const name = String(data.name || membership.name || '').trim();
  if (!name) return null;
  const fullDepartment = membership.full_org_name || data.full_org_name || '';
  return {
    name,
    department: String(membership.org_name || data.org_name || getTerminalDepartment(fullDepartment)).trim(),
    avatarUrl: String(data.avatar_url || membership.avatar_url || '').trim(),
  };
}

function isUsableTokenCookie(cookie, now = Date.now()) {
  if (!cookie || cookie.name !== JD_AUTH_COOKIE_NAME || !cookie.value) return false;
  if (!cookie.expirationDate) return true;
  return cookie.expirationDate * 1000 > now;
}

function isJdCookie(cookie) {
  const domain = String(cookie?.domain || '').replace(/^\./, '').toLowerCase();
  return domain === 'jd.com' || domain.endsWith('.jd.com');
}

function serializeTokenCookie(cookie) {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain || '.jd.com',
    path: cookie.path || '/',
    secure: cookie.secure !== false,
    httpOnly: cookie.httpOnly === true,
    expirationDate: cookie.expirationDate,
    sameSite: cookie.sameSite,
  };
}

function cookieSetDetails(cookie) {
  const domain = String(cookie.domain || '.jd.com').replace(/^\./, '');
  const path = cookie.path || '/';
  const details = {
    url: `${cookie.secure === false ? 'http' : 'https'}://${domain}${path}`,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain || '.jd.com',
    path,
    secure: cookie.secure !== false,
    httpOnly: cookie.httpOnly === true,
  };
  if (cookie.expirationDate) details.expirationDate = cookie.expirationDate;
  if (cookie.sameSite) details.sameSite = cookie.sameSite;
  return details;
}

class JdAuthManager {
  constructor({ authSession, browserSession, BrowserWindow, safeStorage, getParentWindow, storePath = JD_AUTH_STORE_PATH }) {
    this.authSession = authSession;
    this.browserSession = browserSession;
    this.BrowserWindow = BrowserWindow;
    this.safeStorage = safeStorage;
    this.getParentWindow = typeof getParentWindow === 'function' ? getParentWindow : () => null;
    this.storePath = storePath;
    this.started = false;
    this.loginWindow = null;
    this.loginPromise = null;
    this.resolveLogin = null;
    this.userInfo = null;
    this.userInfoPromise = null;
    this.cookieChangedHandler = this.handleCookieChanged.bind(this);
  }

  setSessions({ authSession, browserSession }) {
    if (this.started) throw new Error('京东登录会话已启动，不能重复设置');
    this.authSession = authSession;
    this.browserSession = browserSession;
  }

  async start() {
    if (this.started) return;
    if (!this.authSession || !this.browserSession) throw new Error('京东登录会话尚未就绪');
    this.started = true;
    this.authSession.cookies.on('changed', this.cookieChangedHandler);
    await this.restoreStoredToken();
  }

  async getTokenCookie(targetSession = this.authSession) {
    const cookies = await targetSession.cookies.get({ name: JD_AUTH_COOKIE_NAME });
    return cookies.find((cookie) => isJdCookie(cookie) && isUsableTokenCookie(cookie)) || null;
  }

  async hasLogin() {
    return !!(await this.getTokenCookie());
  }

  async clearToken() {
    const cookies = await this.authSession.cookies.get({ name: JD_AUTH_COOKIE_NAME });
    await Promise.all(cookies.filter(isJdCookie).map((cookie) => this.authSession.cookies.remove(
      `${cookie.secure === false ? 'http' : 'https'}://${String(cookie.domain).replace(/^\./, '')}${cookie.path || '/'}`,
      cookie.name,
    )));
    this.clearStoredToken();
    this.userInfo = null;
  }

  async clearBrowserToken() {
    await this.start();
    const cookies = await this.browserSession.cookies.get({ name: JD_AUTH_COOKIE_NAME });
    await Promise.all(cookies.filter(isJdCookie).map((cookie) => this.browserSession.cookies.remove(
      `${cookie.secure === false ? 'http' : 'https'}://${String(cookie.domain).replace(/^\./, '')}${cookie.path || '/'}`,
      cookie.name,
    )));
  }

  readStoredToken() {
    if (!this.safeStorage?.isEncryptionAvailable()) return null;
    try {
      const stored = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      if (stored.version !== AUTH_STORE_VERSION || !stored.encryptedToken) return null;
      const decrypted = this.safeStorage.decryptString(Buffer.from(stored.encryptedToken, 'base64'));
      const cookie = JSON.parse(decrypted);
      return isUsableTokenCookie(cookie) ? cookie : null;
    } catch (_) {
      return null;
    }
  }

  storeToken(cookie) {
    const tempPath = `${this.storePath}.tmp`;
    if (!this.safeStorage?.isEncryptionAvailable() || !isUsableTokenCookie(cookie)) return false;
    try {
      const encryptedToken = this.safeStorage
        .encryptString(JSON.stringify(serializeTokenCookie(cookie)))
        .toString('base64');
      fs.writeFileSync(tempPath, `${JSON.stringify({ version: AUTH_STORE_VERSION, encryptedToken }, null, 2)}\n`, {
        mode: 0o600,
      });
      fs.renameSync(tempPath, this.storePath);
      try { fs.chmodSync(this.storePath, 0o600); } catch (_) {}
      return true;
    } catch (_) {
      try { fs.unlinkSync(tempPath); } catch (_) {}
      return false;
    }
  }

  clearStoredToken() {
    try {
      fs.unlinkSync(this.storePath);
    } catch (error) {
      return error.code === 'ENOENT';
    }
    return true;
  }

  async restoreStoredToken() {
    if (await this.getTokenCookie()) return true;
    const cookie = this.readStoredToken();
    if (!cookie) return false;
    await this.authSession.cookies.set(cookieSetDetails(cookie));
    return true;
  }

  async handleCookieChanged(_event, cookie, _cause, removed) {
    if (cookie?.name !== JD_AUTH_COOKIE_NAME || !isJdCookie(cookie)) return;
    if (removed) {
      if (!(await this.getTokenCookie())) {
        this.clearStoredToken();
        this.userInfo = null;
      }
      return;
    }
    if (!isUsableTokenCookie(cookie)) return;
    this.userInfo = null;
    this.storeToken(cookie);
    this.completeLogin(true);
  }

  async clearJoyspaceToken() {
    const cookies = await this.authSession.cookies.get({ name: JOYSPACE_TOKEN_COOKIE_NAME });
    await Promise.all(cookies.filter(isJdCookie).map((cookie) => this.authSession.cookies.remove(
      `${cookie.secure === false ? 'http' : 'https'}://${String(cookie.domain).replace(/^\./, '')}${cookie.path || '/'}`,
      cookie.name,
    )));
  }

  async loadUserInfo() {
    if (!await this.ensureLogin(JOYSPACE_HOME_URL)) return null;
    await this.clearJoyspaceToken();
    const homeResponse = await this.fetch(JOYSPACE_HOME_URL);
    if (!homeResponse.ok) return null;
    const tokenCookies = await this.authSession.cookies.get({
      url: JOYSPACE_HOME_URL,
      name: JOYSPACE_TOKEN_COOKIE_NAME,
    });
    const userId = decodeJoyspaceUserId(tokenCookies[0]?.value);
    if (!userId) return null;
    const profileResponse = await this.fetch(`${JOYSPACE_API_URL}/v1/users/${encodeURIComponent(userId)}`, {
      headers: {
        Accept: 'application/json',
        Referer: JOYSPACE_HOME_URL,
      },
    });
    if (!profileResponse.ok) return null;
    return normalizeUserInfo(await profileResponse.json());
  }

  async getUserInfo() {
    if (this.userInfo) return this.userInfo;
    if (this.userInfoPromise) return this.userInfoPromise;
    this.userInfoPromise = this.loadUserInfo()
      .then((userInfo) => {
        this.userInfo = userInfo;
        return userInfo;
      })
      .finally(() => {
        this.userInfoPromise = null;
      });
    return this.userInfoPromise;
  }

  async ensureLogin(returnUrl) {
    await this.start();
    if (await this.hasLogin()) return true;
    return this.login(returnUrl);
  }

  async ensureBrowserLogin(returnUrl) {
    await this.start();
    if (await this.getTokenCookie(this.browserSession)) return true;
    if (!await this.ensureLogin(returnUrl)) return false;
    if (await this.getTokenCookie(this.browserSession)) return true;
    const productToken = await this.getTokenCookie();
    if (!productToken) return false;
    await this.browserSession.cookies.set(cookieSetDetails(productToken));
    return true;
  }

  async login(returnUrl, { force = false } = {}) {
    await this.start();
    if (this.loginPromise) {
      if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.focus();
      return this.loginPromise;
    }
    if (!force && await this.hasLogin()) return true;
    if (force) await this.clearToken();

    const parent = this.getParentWindow();
    const windowOptions = {
      width: 520,
      height: 720,
      minWidth: 460,
      minHeight: 620,
      title: '京东账号登录',
      show: false,
      modal: !!parent,
      webPreferences: {
        partition: JD_AUTH_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    };
    if (parent && !parent.isDestroyed()) windowOptions.parent = parent;

    this.loginWindow = new this.BrowserWindow(windowOptions);
    this.loginPromise = new Promise((resolve) => {
      this.resolveLogin = resolve;
    });
    this.loginWindow.once('ready-to-show', () => {
      if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.show();
    });
    this.loginWindow.webContents.on('did-navigate', (_event, url) => {
      if (isJdSsoUrl(url)) return;
      this.hasLogin().then((authenticated) => {
        if (authenticated) this.completeLogin(true);
      }).catch(() => {});
    });
    this.loginWindow.once('closed', () => this.completeLogin(false, false));
    this.loginWindow.loadURL(buildJdLoginUrl(returnUrl)).catch(() => this.completeLogin(false));
    return this.loginPromise;
  }

  completeLogin(success, closeWindow = true) {
    if (!this.loginPromise) return;
    const resolve = this.resolveLogin;
    const loginWindow = this.loginWindow;
    this.loginPromise = null;
    this.resolveLogin = null;
    this.loginWindow = null;
    if (closeWindow && loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    resolve(success);
  }

  async getAuthHeaders(url) {
    if (!isJdUrl(url)) throw new Error('仅支持为 jd.com 请求获取登录态');
    if (!await this.ensureLogin(url)) throw new Error('京东账号未登录');
    const cookies = await this.authSession.cookies.get({ url });
    return { Cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ') };
  }

  async fetch(url, options = {}) {
    if (!isJdUrl(url)) throw new Error('仅支持请求 jd.com 地址');
    if (!await this.ensureLogin(url)) throw new Error('京东账号未登录');
    const requestOptions = { ...options, credentials: 'include' };
    const response = await this.authSession.fetch(url, requestOptions);
    if (!isJdAuthFailureStatus(response.status) && !isJdSsoUrl(response.url)) return response;
    if (!await this.login(url, { force: true })) throw new Error('京东账号未登录');
    return this.authSession.fetch(url, requestOptions);
  }

  destroy() {
    if (!this.started) return;
    this.started = false;
    this.authSession.cookies.removeListener('changed', this.cookieChangedHandler);
    this.completeLogin(false);
  }
}

module.exports = {
  AUTH_FAILURE_STATUS,
  BROWSER_PARTITION,
  JD_AUTH_COOKIE_NAME,
  JD_AUTH_PARTITION,
  JD_AUTH_STORE_PATH,
  JdAuthManager,
  buildJdLoginUrl,
  decodeJoyspaceUserId,
  isJdAuthFailureStatus,
  isJdLoginUrl,
  isJdUrl,
  isUsableTokenCookie,
  normalizeUserInfo,
};
