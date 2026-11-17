'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { dataPath } = require('./paths');
const { audit } = require('./logger');

const DEFAULT_SCREENSHOT_MAX_MB = 400;
const MIN_SCREENSHOT_MAX_MB = 50;
const MAX_SCREENSHOT_MAX_MB = 2000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_HELPER_OUTPUT_BYTES = 64 * 1024 * 1024;
const HELPER_VERSION = '1.3.0';

// 永不交给模型操作的应用。终端和本产品自身一旦被控制，等于绕过所有人为确认。
const BLOCKED_APP_BUNDLES = Object.freeze([
  'com.apple.Terminal',
  'com.googlecode.iterm2',
  'dev.warp.Warp-Stable',
  'com.mitchellh.ghostty',
  'co.zeit.hyper',
  'com.apple.systempreferences',
  'com.apple.SecurityAgent',
  'com.apple.keychainaccess',
  'com.apple.Passwords',
  'com.chenxin559.msgagent',
  'com.electron.msg-agent',
  'com.github.Electron',
]);
const BLOCKED_APP_NAME_PATTERN = /terminal|iterm|warp|ghostty|终端|系统设置|system settings|钥匙串|keychain|password|密码/i;

function normalizeComputerUseConfig(value) {
  const source = value && typeof value === 'object' ? value : {};
  const allowedApps = [...new Set((Array.isArray(source.allowedApps) ? source.allowedApps : [])
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean))].slice(0, 100);
  const requestedMax = Number(source.screenshotMaxMB);
  const screenshotMaxMB = Number.isFinite(requestedMax)
    ? Math.max(MIN_SCREENSHOT_MAX_MB, Math.min(MAX_SCREENSHOT_MAX_MB, Math.round(requestedMax)))
    : DEFAULT_SCREENSHOT_MAX_MB;
  return {
    enabled: source.enabled === true,
    allowedApps,
    screenshotMaxMB,
  };
}

function blockedApp(app, selfPid = 0) {
  if (selfPid && Number(app?.pid) === Number(selfPid)) return true;
  const bundleId = String(app?.bundleId || '');
  const name = String(app?.name || '');
  if (!bundleId) return true;
  return BLOCKED_APP_BUNDLES.includes(bundleId) || BLOCKED_APP_NAME_PATTERN.test(name);
}

function formatApp(app) {
  return `${app.name || app.bundleId}（${app.bundleId || app.pid}）`;
}

// 用 pid 定位应用，而不是 bundle id：同一个应用可能有多个实例（多 Chrome 配置、多开 Electron），
// 只给 bundle id 时 helper 永远操作第一个实例。
function appRef(app) {
  return app && app.pid ? String(app.pid) : String(app?.bundleId || '');
}

// 应用自身视角的 TCC 授权。helper 是独立可执行文件，它的权限依赖“责任进程继承”：
// 从访达/程序坞启动时归属 msg-agent，从终端启动时归属终端。以应用自己为基准，
// 才能区分“根本没授权”和“授权了但子进程没继承”。
function readAppPermissions() {
  try {
    const { systemPreferences } = require('electron');
    if (!systemPreferences) return null;
    const screenStatus = systemPreferences.getMediaAccessStatus('screen');
    return {
      accessibility: systemPreferences.isTrustedAccessibilityClient(false) === true,
      screenRecording: screenStatus === 'granted',
    };
  } catch (_) {
    return null;
  }
}

const MISMATCH_GUIDANCE = '系统已记录 msg-agent 的授权，但电脑操作组件没有继承到。请按 ⌘Q 完全退出应用，再从「访达 → 应用程序」重新打开（不要从终端启动，否则权限会算在终端头上）。重开后仍未授权，说明那条授权属于旧版本签名，需要在系统设置里移除 msg-agent 后重新勾选。';
const DENIED_GUIDANCE = '两项权限都还没生效。请确认系统设置里勾选的是当前这个 msg-agent，勾选后按 ⌘Q 完全退出再重新打开。屏幕录制必须重启应用才会生效。';

function helperFailure(parsed) {
  const detail = String(parsed?.error || '电脑操作失败');
  const failure = new Error(parsed?.code ? `${parsed.code}: ${detail}` : detail);
  if (parsed?.code) failure.code = parsed.code;
  if (parsed?.retry) failure.retry = parsed.retry;
  if (parsed?.details) failure.details = parsed.details;
  return failure;
}

function parseHelperOutput(stdout, stderr, error) {
  const lines = String(stdout || '').trim().split('\n').filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (_) {}
  }
  const detail = String(stderr || '').trim() || error?.message || '原生 helper 没有返回有效结果';
  throw new Error(detail);
}

// 只统计截图目录顶层的图片；snapshots 子目录是 ref 指纹，不能算进截图配额被清掉。
function listScreenshotFiles(directory) {
  let entries;
  try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch (_) { return []; }
  return entries
    .filter((entry) => entry.isFile() && /\.(?:jpe?g|png)$/i.test(entry.name))
    .flatMap((entry) => {
      const fullPath = path.join(directory, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        return [{ path: fullPath, bytes: stat.size, mtimeMs: stat.mtimeMs }];
      } catch (_) {
        return [];
      }
    });
}

class ComputerUseService {
  constructor(options = {}) {
    this.helperPath = options.helperPath || '';
    this.screenshotDir = options.screenshotDir || dataPath('cache', 'computer-use');
    this.snapshotDir = options.snapshotDir || path.join(this.screenshotDir, 'snapshots');
    this.getConfig = options.getConfig || (() => ({}));
    this.saveConfig = options.saveConfig || (() => {});
    this.authorizeApp = options.authorizeApp || (async () => 'deny');
    this.runHelperProcess = options.runHelperProcess || null;
    this.readAppPermissions = options.readAppPermissions || readAppPermissions;
    this.selfPid = options.selfPid || process.pid;
    this.sessionAllowed = new Set();
    this.pendingAuthorizations = new Map();
    this.appsCache = { at: 0, apps: [] };
    this.permissionsCache = { at: 0, status: null };
    this.operationChain = Promise.resolve();
  }

  async start() {
    fs.mkdirSync(this.screenshotDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.snapshotDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.screenshotDir, 0o700); } catch (_) {}
    try { fs.chmodSync(this.snapshotDir, 0o700); } catch (_) {}
    await this.pruneScreenshots();
  }

  async stop() { this.revokeSessionGrants(); }

  revokeSessionGrants() {
    this.sessionAllowed.clear();
    this.appsCache = { at: 0, apps: [] };
  }

  computerUseConfig() {
    return normalizeComputerUseConfig(this.getConfig()?.computerUse);
  }

  async runHelper(command, args = {}, timeout = DEFAULT_TIMEOUT_MS) {
    if (!this.helperPath || !fs.existsSync(this.helperPath)) {
      throw new Error('电脑操作组件未安装（缺少 computer-use-helper）。请重新构建或安装 msg-agent。');
    }
    if (typeof this.runHelperProcess === 'function') {
      return this.runHelperProcess(this.helperPath, command, args, timeout);
    }
    return new Promise((resolve, reject) => {
      execFile(
        this.helperPath,
        [command, JSON.stringify(args || {})],
        { timeout, maxBuffer: MAX_HELPER_OUTPUT_BYTES, encoding: 'utf8' },
        (error, stdout, stderr) => {
          try {
            const parsed = parseHelperOutput(stdout, stderr, error);
            if (parsed.ok === false) {
              reject(helperFailure(parsed));
              return;
            }
            resolve(parsed);
          } catch (failure) {
            if (error?.killed) reject(new Error('电脑操作超时，请检查目标应用是否卡住'));
            else reject(failure);
          }
        },
      );
    });
  }

  async rawStatus({ request = false } = {}) {
    return this.runHelper('status', request ? { request: true } : {}, 15_000);
  }

  screenshotCache() {
    const files = listScreenshotFiles(this.screenshotDir);
    return {
      path: this.screenshotDir,
      count: files.length,
      bytes: files.reduce((total, file) => total + file.bytes, 0),
    };
  }

  // helper 只能看到“责任进程”的授权；应用自己的视角才是用户勾选的那一项。
  // permissions 是“实际能不能用”（helper 视角）；appPermissions 是“系统设置里勾没勾”（应用视角）。
  // 两者不一致，说明授权没被 helper 继承，需要重启或清掉旧签名留下的僵尸授权。
  combinePermissions(helperPermissions) {
    const appPermissions = this.readAppPermissions();
    const app = appPermissions
      ? { accessibility: appPermissions.accessibility === true, screenRecording: appPermissions.screenRecording === true }
      : null;
    const mismatch = Boolean(app)
      && ((app.accessibility && !helperPermissions.accessibility)
        || (app.screenRecording && !helperPermissions.screenRecording));
    return {
      permissions: helperPermissions,
      appPermissions: app,
      helperPermissions,
      permissionSource: app ? 'app' : 'helper',
      mismatch,
      guidance: mismatch
        ? MISMATCH_GUIDANCE
        : (helperPermissions.accessibility || helperPermissions.screenRecording ? '' : DENIED_GUIDANCE),
    };
  }

  async getStatus() {
    const config = this.computerUseConfig();
    let helper = null;
    let error = '';
    try {
      helper = await this.rawStatus();
    } catch (failure) {
      error = failure.message;
    }
    const combined = this.combinePermissions({
      accessibility: helper?.accessibility === true,
      screenRecording: helper?.screenRecording === true,
    });
    return {
      ok: !error,
      error,
      helperAvailable: Boolean(helper) && !error,
      helperVersion: helper?.version || HELPER_VERSION,
      enabled: config.enabled,
      allowedApps: config.allowedApps,
      ...combined,
      frontmostApp: helper?.frontmostApp || null,
      blockedApps: [...BLOCKED_APP_BUNDLES],
      screenshotCache: { ...this.screenshotCache(), maxMB: config.screenshotMaxMB },
    };
  }

  async requestPermissions() {
    const helper = await this.rawStatus({ request: true });
    this.permissionsCache = { at: Date.now(), status: helper };
    const combined = this.combinePermissions({
      accessibility: helper.accessibility === true,
      screenRecording: helper.screenRecording === true,
    });
    return {
      ...combined,
      frontmostApp: helper.frontmostApp || null,
    };
  }

  async listApps({ refresh = false } = {}) {
    const now = Date.now();
    // 应用列表在一次任务里几乎不变。缓存太短会让每个动作都多起一次 helper 进程。
    if (!refresh && now - this.appsCache.at < 15_000) return this.appsCache.apps;
    const result = await this.runHelper('list-apps', {}, 15_000);
    const config = this.computerUseConfig();
    const apps = (Array.isArray(result.apps) ? result.apps : []).map((app) => {
      const blocked = blockedApp(app, this.selfPid);
      return {
        ...app,
        blocked,
        allowed: !blocked && (config.allowedApps.includes(app.bundleId) || this.sessionAllowed.has(app.bundleId)),
      };
    });
    this.appsCache = { at: now, apps };
    return apps;
  }

  async resolveApp(requested) {
    if (!requested) throw new Error('请提供要操作的应用（bundle id、名称或运行中的 pid）');
    const apps = await this.listApps();
    const value = String(requested);
    const lower = value.toLowerCase();
    const app = apps.find((item) => item.bundleId === value)
      || apps.find((item) => String(item.pid) === value)
      || apps.find((item) => String(item.name || '').toLowerCase() === lower)
      || apps.find((item) => String(item.bundleId || '').toLowerCase() === lower)
      || apps.find((item) => String(item.name || '').toLowerCase().includes(lower))
      || apps.find((item) => String(item.bundleId || '').toLowerCase().includes(lower));
    if (!app) {
      throw new Error(`找不到正在运行的应用「${requested}」。请先确认应用已打开，再调用 list_apps 查看可用应用。`);
    }
    return app;
  }

  ensureEnabled() {
    if (!this.computerUseConfig().enabled) {
      throw new Error('电脑操作未开启。请到「设置 → 通用 → 电脑操作」打开开关，并完成辅助功能、屏幕录制授权。');
    }
  }

  async ensurePermission(kind) {
    // 权限在一次会话里不会频繁变化；每个动作都起一次 helper 查权限纯属浪费。
    const now = Date.now();
    let status = this.permissionsCache.status;
    if (!status || now - this.permissionsCache.at > 30_000) {
      status = await this.rawStatus();
      this.permissionsCache = { at: now, status };
    }
    if (kind === 'accessibility' && !status.accessibility) {
      throw new Error('没有辅助功能权限。请到「系统设置 → 隐私与安全性 → 辅助功能」勾选 msg-agent（开发版为 Electron 或 computer-use-helper）后重试。');
    }
    if (kind === 'screenRecording' && !status.screenRecording) {
      throw new Error('没有屏幕录制权限。请到「系统设置 → 隐私与安全性 → 屏幕录制」勾选 msg-agent（开发版为 Electron 或 computer-use-helper）后重试。');
    }
  }

  async authorize(app) {
    if (blockedApp(app, this.selfPid)) {
      throw new Error(`出于安全考虑，禁止操作「${formatApp(app)}」。终端、系统设置、密码管理和 msg-agent 自身不在可授权范围内。`);
    }
    const config = this.computerUseConfig();
    if (config.allowedApps.includes(app.bundleId) || this.sessionAllowed.has(app.bundleId)) return;
    if (this.pendingAuthorizations.has(app.bundleId)) return this.pendingAuthorizations.get(app.bundleId);

    const pending = (async () => {
      // 授权弹窗会把 msg-agent 自己切到前台，先记一条审计，方便和“抢焦点”现象对上时间。
      this.auditAction('authorize_prompt', app, {});
      const decision = await this.authorizeApp({ ...app });
      if (decision === 'always') {
        this.rememberApp(app);
      } else if (decision !== 'once') {
        throw new Error(`用户未授权操作「${formatApp(app)}」`);
      }
      this.sessionAllowed.add(app.bundleId);
    })();
    this.pendingAuthorizations.set(app.bundleId, pending);
    try {
      await pending;
    } finally {
      this.pendingAuthorizations.delete(app.bundleId);
    }
  }

  rememberApp(app) {
    const config = this.computerUseConfig();
    if (config.allowedApps.includes(app.bundleId)) return;
    const next = normalizeComputerUseConfig({
      ...config,
      allowedApps: [...config.allowedApps, app.bundleId],
    });
    this.saveConfig({ ...this.getConfig(), computerUse: next });
    this.appsCache = { at: 0, apps: [] };
  }

  async prepareApp(requested) {
    this.ensureEnabled();
    await this.ensurePermission('accessibility');
    const app = await this.resolveApp(requested);
    await this.authorize(app);
    return app;
  }

  async getAppState(args = {}) {
    const app = await this.prepareApp(args.app);
    const result = await this.runHelper('get-app-state', {
      app: appRef(app),
      windowId: args.windowId,
      maxDepth: args.maxDepth,
      maxElements: args.maxElements,
      maxBytes: args.maxBytes,
      skeleton: args.skeleton === true,
      interactive: args.interactive === true,
      root: args.root,
      stateDir: this.snapshotDir,
    }, 30_000);
    this.auditAction('get_app_state', app, {
      windowId: args.windowId,
      root: args.root,
      skeleton: args.skeleton === true,
      interactive: args.interactive === true,
    });
    return { ...result, app: { ...result.app, allowed: true } };
  }

  async findElements(args = {}) {
    const app = await this.prepareApp(args.app);
    const result = await this.runHelper('find-elements', {
      app: appRef(app),
      windowId: args.windowId,
      maxDepth: args.maxDepth,
      maxElements: args.maxElements,
      maxResults: args.maxResults,
      root: args.root,
      role: args.role,
      name: args.name,
      value: args.value,
      stateDir: this.snapshotDir,
    }, 30_000);
    this.auditAction('find_elements', app, {
      windowId: args.windowId,
      role: args.role,
      matchCount: result.matchCount,
    });
    return { ...result, app: { ...result.app, allowed: true } };
  }

  async waitFor(args = {}) {
    const app = await this.prepareApp(args.app);
    const result = await this.runHelper('wait', {
      app: appRef(app),
      ref: args.ref,
      role: args.role,
      name: args.name,
      condition: args.condition,
      value: args.value,
      timeoutMs: args.timeoutMs,
      intervalMs: args.intervalMs,
      stateDir: this.snapshotDir,
    }, Math.max(5_000, Math.min(Number(args.timeoutMs) || 5_000, 30_000) + 5_000));
    this.auditAction('wait_for', app, {
      condition: args.condition,
      ref: args.ref,
      role: args.role,
      name: args.name,
      matched: result.matched === true,
      elapsedMs: result.elapsedMs,
    });
    return result;
  }

  async screenshot(args = {}) {
    this.ensureEnabled();
    await this.ensurePermission('screenRecording');
    const app = await this.resolveApp(args.app);
    await this.authorize(app);
    const result = await this.runHelper('screenshot', {
      app: appRef(app),
      windowId: args.windowId,
      maxWidth: args.maxWidth,
      quality: args.quality,
    }, 30_000);
    if (!result?.data) throw new Error('截图失败：原生 helper 没有返回图像数据');
    fs.mkdirSync(this.screenshotDir, { recursive: true, mode: 0o700 });
    const filePath = path.join(
      this.screenshotDir,
      `screenshot-${Date.now()}-${Math.random().toString(16).slice(2, 10)}.jpg`,
    );
    fs.writeFileSync(filePath, Buffer.from(result.data, 'base64'), { mode: 0o600 });
    await this.pruneScreenshots();
    this.auditAction('screenshot', app, { windowId: result.windowId, bytes: result.bytes, filePath });
    return { ...result, filePath };
  }

  async act(action, args = {}) {
    const app = await this.prepareApp(args.app);
    const { action: secondaryAction, ...rest } = args;
    const helperArgs = { ...rest, app: appRef(app), action, stateDir: this.snapshotDir };
    if (action === 'perform_secondary_action' && secondaryAction) {
      helperArgs.secondaryAction = secondaryAction;
    }
    const result = await this.runHelper('action', helperArgs, 20_000);
    const auditData = { ...rest };
    delete auditData.app;
    delete auditData.text;
    delete auditData.value;
    if (typeof args.text === 'string') auditData.textLength = args.text.length;
    if (typeof args.value === 'string') auditData.valueLength = args.value.length;
    if (result?.focus) {
      auditData.focusRequested = result.focus.requested === true;
      auditData.focusChanged = result.focus.changed === true;
      auditData.focusUnexpected = result.focus.unexpected === true;
      auditData.frontmostBefore = result.focus.before?.name || '';
      auditData.frontmostAfter = result.focus.after?.name || '';
    }
    this.auditAction(action, app, auditData);
    return result;
  }

  runExclusive(operation) {
    const current = this.operationChain.then(operation, operation);
    this.operationChain = current.catch(() => {});
    return current;
  }

  // 每个结果都带上本次调用的耗时：排查“为什么一步很慢”时，能直接区分是工具慢还是模型慢。
  // 用 toolElapsedMs，避免覆盖 wait_for 自己返回的 elapsedMs（等待轮询耗时）。
  withTiming(result, startedAt) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
    return { ...result, toolElapsedMs: Date.now() - startedAt };
  }

  async invokeAgent(method, args) {
    const params = Array.isArray(args)
      ? (args[0] && typeof args[0] === 'object' ? args[0] : {})
      : (args && typeof args === 'object' ? args : {});
    if (method === 'list_apps') return this.listApps({ refresh: true });
    return this.runExclusive(async () => {
      const startedAt = Date.now();
      const result = await this.dispatchAgent(method, params);
      return this.withTiming(result, startedAt);
    });
  }

  async dispatchAgent(method, params) {
    switch (method) {
      case 'get_app_state':
        return this.getAppState(params);
      case 'find_elements':
        return this.findElements(params);
      case 'wait_for':
        return this.waitFor(params);
      case 'screenshot':
        return this.screenshot(params);
      case 'click':
        return this.act('click', params);
      case 'drag':
        return this.act('drag', params);
      case 'type_text':
        return this.act('type_text', params);
      case 'press_key':
        return this.act('press_key', params);
      case 'scroll':
        return this.act('scroll', params);
      case 'set_value':
        return this.act('set_value', params);
      case 'perform_secondary_action':
        return this.act('perform_secondary_action', params);
      default:
        throw new Error(`未知电脑操作工具「${method}」`);
    }
  }

  async pruneScreenshots() {
    const config = this.computerUseConfig();
    const limit = config.screenshotMaxMB * 1024 * 1024;
    const files = listScreenshotFiles(this.screenshotDir).sort((left, right) => left.mtimeMs - right.mtimeMs);
    let total = files.reduce((sum, file) => sum + file.bytes, 0);
    for (const file of files) {
      if (total <= limit) break;
      try {
        fs.unlinkSync(file.path);
        total -= file.bytes;
      } catch (_) {}
    }
  }

  auditAction(action, app, data) {
    try {
      audit('computer-use', {
        action,
        app: app?.bundleId || '',
        appName: app?.name || '',
        ...data,
      });
    } catch (_) {}
  }
}

module.exports = {
  BLOCKED_APP_BUNDLES,
  DEFAULT_SCREENSHOT_MAX_MB,
  HELPER_VERSION,
  ComputerUseService,
  blockedApp,
  normalizeComputerUseConfig,
};
