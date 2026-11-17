'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-computer-use-data-'));
process.env.MSG_AGENT_DATA = dataDir;

const {
  ComputerUseService,
  blockedApp,
  normalizeComputerUseConfig,
} = require('../lib/computer-use-service');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const APPS = [
  { name: 'Safari', bundleId: 'com.apple.Safari', pid: 100, active: true },
  { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 101, active: false },
  { name: '系统设置', bundleId: 'com.apple.systempreferences', pid: 102, active: false },
];

function createHarness({ computerUse = {}, decision = 'once', apps = APPS, appPermissions = null, helperStatus = null, actionResult = null } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-computer-use-'));
  const calls = [];
  let config = { computerUse: normalizeComputerUseConfig(computerUse) };
  let saved = null;
  let authorization = null;
  const service = new ComputerUseService({
    helperPath: '/bin/echo',
    screenshotDir: directory,
    getConfig: () => config,
    saveConfig: (next) => { saved = next; config = next; },
    authorizeApp: async (app) => { authorization = app; return decision; },
    readAppPermissions: appPermissions ? () => appPermissions : undefined,
    runHelperProcess: async (helper, command, args) => {
      calls.push({ command, args });
      // helper 收到的是 pid（精确定位到具体实例），回包里的 app 仍是真实 bundle。
      const target = apps.find((item) => String(item.pid) === String(args.app) || item.bundleId === args.app);
      if (command === 'status') return helperStatus || { ok: true, accessibility: true, screenRecording: true, version: '1.0.0' };
      if (command === 'list-apps') return { ok: true, apps };
      if (command === 'get-app-state') return { ok: true, app: { bundleId: target?.bundleId || args.app }, elements: [{ ref: '0', role: 'AXWindow' }] };
      if (command === 'find-elements') return { ok: true, app: { bundleId: target?.bundleId || args.app }, elements: [], matchCount: 0 };
      if (command === 'wait') return { ok: true, matched: true, elapsedMs: 10, condition: args.condition };
      if (command === 'screenshot') return { ok: true, data: Buffer.from('jpeg').toString('base64'), bytes: 4, width: 10, height: 10, windowId: 7, mimeType: 'image/jpeg' };
      if (command === 'action') return actionResult || { ok: true, mode: 'ax', action: args.action };
      throw new Error(`unexpected ${command}`);
    },
  });
  return {
    service,
    directory,
    calls,
    get saved() { return saved; },
    get authorization() { return authorization; },
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

test('电脑操作默认关闭，白名单去重并限制截图上限', () => {
  assert.deepEqual(normalizeComputerUseConfig(undefined), { enabled: false, allowedApps: [], screenshotMaxMB: 400 });
  assert.deepEqual(normalizeComputerUseConfig({ enabled: true, allowedApps: ['a', 'a', ' '], screenshotMaxMB: 1 }), {
    enabled: true,
    allowedApps: ['a'],
    screenshotMaxMB: 50,
  });
});

test('终端、系统设置和本产品自身永远不可授权', () => {
  assert.equal(blockedApp({ name: 'Terminal', bundleId: 'com.apple.Terminal' }), true);
  assert.equal(blockedApp({ name: '系统设置', bundleId: 'x' }), true);
  assert.equal(blockedApp({ name: 'msg-agent', bundleId: 'com.chenxin559.msgagent' }), true);
  assert.equal(blockedApp({ name: 'Safari', bundleId: 'com.apple.Safari' }), false);
  assert.equal(blockedApp({ name: 'Electron', bundleId: '', pid: 123 }, 123), true);
  assert.equal(blockedApp({ name: '无 bundle 的应用', bundleId: '' }), true);
});

test('未开启时不执行任何桌面动作', async () => {
  const harness = createHarness();
  try {
    await assert.rejects(() => harness.service.getAppState({ app: 'Safari' }), /电脑操作未开启/);
  } finally {
    harness.cleanup();
  }
});

test('首次操作应用会请求授权，选择始终允许后写入配置', async () => {
  const harness = createHarness({ computerUse: { enabled: true }, decision: 'always' });
  try {
    const state = await harness.service.getAppState({ app: 'Safari' });
    assert.equal(state.app.bundleId, 'com.apple.Safari');
    assert.equal(harness.authorization.name, 'Safari');
    assert.deepEqual(harness.saved.computerUse.allowedApps, ['com.apple.Safari']);
  } finally {
    harness.cleanup();
  }
});

test('已允许的应用不会重复弹授权，且拒绝后不会执行动作', async () => {
  const allowed = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    await allowed.service.getAppState({ app: 'Safari' });
    assert.equal(allowed.authorization, null);
  } finally {
    allowed.cleanup();
  }

  const denied = createHarness({ computerUse: { enabled: true }, decision: 'deny' });
  try {
    await assert.rejects(() => denied.service.getAppState({ app: 'Safari' }), /用户未授权/);
    assert.equal(denied.calls.some((call) => call.command === 'get-app-state'), false);
  } finally {
    denied.cleanup();
  }
});

test('禁止操作终端，即使调用方伪造 app 名称', async () => {
  const harness = createHarness({ computerUse: { enabled: true } });
  try {
    await assert.rejects(() => harness.service.getAppState({ app: 'Terminal' }), /禁止操作/);
  } finally {
    harness.cleanup();
  }
});

test('次要动作把 AX 动作名传给原生 helper，不会被命令名覆盖', async () => {
  const harness = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    await harness.service.invokeAgent('perform_secondary_action', [{ app: 'Safari', ref: '0.1', action: 'AXShowMenu' }]);
    const call = harness.calls.find((item) => item.command === 'action');
    assert.equal(call.args.action, 'perform_secondary_action');
    assert.equal(call.args.secondaryAction, 'AXShowMenu');
    assert.equal(call.args.ref, '0.1');
  } finally {
    harness.cleanup();
  }
});

test('前台模式由调用方显式开启，默认交给 helper 走后后台', async () => {
  const harness = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    await harness.service.invokeAgent('click', [{ app: 'Safari', ref: '0.1' }]);
    let call = harness.calls.find((item) => item.command === 'action');
    assert.equal(call.args.foreground, undefined);
    assert.equal(call.args.action, 'click');

    await harness.service.invokeAgent('type_text', [{ app: 'Safari', ref: '0.1', text: 'hi', foreground: true }]);
    call = harness.calls.filter((item) => item.command === 'action').at(-1);
    assert.equal(call.args.foreground, true);
    assert.equal(call.args.text, 'hi');
  } finally {
    harness.cleanup();
  }
});

test('动作结果里的焦点变化写进审计，便于定位是谁抢了前台', async () => {
  const harness = createHarness({
    computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] },
    actionResult: {
      ok: true,
      mode: 'ax',
      action: 'click',
      focus: {
        requested: false,
        changed: true,
        unexpected: true,
        before: { name: '京ME', pid: 1 },
        after: { name: 'Safari', pid: 100 },
      },
    },
  });
  try {
    const result = await harness.service.invokeAgent('click', [{ app: 'Safari', ref: '0.1' }]);
    assert.equal(result.focus.unexpected, true);

    const file = path.join(dataDir, 'logs', `audit-${new Date().toISOString().slice(0, 10)}.jsonl`);
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const record = rows.filter((row) => row.action === 'click' && row.app === 'com.apple.Safari').at(-1);
    assert.equal(record.focusRequested, false);
    assert.equal(record.focusChanged, true);
    assert.equal(record.focusUnexpected, true);
    assert.equal(record.frontmostBefore, '京ME');
    assert.equal(record.frontmostAfter, 'Safari');
  } finally {
    harness.cleanup();
  }
});

test('截图落到独立缓存目录并返回可展示路径', async () => {
  const harness = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    const result = await harness.service.screenshot({ app: 'Safari' });
    assert.equal(result.mimeType, 'image/jpeg');
    assert.ok(result.filePath.startsWith(harness.directory));
    assert.equal(fs.readFileSync(result.filePath, 'utf8'), 'jpeg');
  } finally {
    harness.cleanup();
  }
});

test('系统里勾了授权但 helper 没继承时，状态给出可执行的排查提示', async () => {
  const harness = createHarness({
    computerUse: { enabled: true },
    appPermissions: { accessibility: true, screenRecording: true },
    helperStatus: { ok: true, accessibility: false, screenRecording: false, version: '1.0.0' },
  });
  try {
    const status = await harness.service.getStatus();
    assert.deepEqual(status.permissions, { accessibility: false, screenRecording: false });
    assert.deepEqual(status.appPermissions, { accessibility: true, screenRecording: true });
    assert.deepEqual(status.helperPermissions, { accessibility: false, screenRecording: false });
    assert.equal(status.permissionSource, 'app');
    assert.equal(status.mismatch, true);
    assert.match(status.guidance, /完全退出|重新打开/);
  } finally {
    harness.cleanup();
  }
});

test('两项权限都没拿到时，状态给出未生效提示而不是静默展示未授权', async () => {
  const harness = createHarness({
    computerUse: { enabled: true },
    appPermissions: { accessibility: false, screenRecording: false },
    helperStatus: { ok: true, accessibility: false, screenRecording: false, version: '1.0.0' },
  });
  try {
    const status = await harness.service.getStatus();
    assert.equal(status.mismatch, false);
    assert.match(status.guidance, /重启应用/);
  } finally {
    harness.cleanup();
  }
});

test('快照读取把 skeleton / interactive / root 和快照目录传给 helper', async () => {
  const harness = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    await harness.service.getAppState({ app: 'Safari', skeleton: true, interactive: true, root: 'sabc.0.1', maxDepth: 3 });
    const call = harness.calls.find((item) => item.command === 'get-app-state');
    assert.equal(call.args.skeleton, true);
    assert.equal(call.args.interactive, true);
    assert.equal(call.args.root, 'sabc.0.1');
    assert.equal(call.args.maxDepth, 3);
    assert.equal(call.args.stateDir, harness.service.snapshotDir);
  } finally {
    harness.cleanup();
  }
});

test('语义查找只把过滤条件和快照目录传给 helper', async () => {
  const harness = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    await harness.service.findElements({ app: 'Safari', role: 'button', name: '保存', maxResults: 5 });
    const call = harness.calls.find((item) => item.command === 'find-elements');
    assert.equal(call.args.role, 'button');
    assert.equal(call.args.name, '保存');
    assert.equal(call.args.maxResults, 5);
    assert.equal(call.args.stateDir, harness.service.snapshotDir);
  } finally {
    harness.cleanup();
  }
});

test('等待界面条件按动作封装执行，超时时间留出 helper 的余量', async () => {
  const harness = createHarness({ computerUse: { enabled: true, allowedApps: ['com.apple.Safari'] } });
  try {
    const result = await harness.service.waitFor({ app: 'Safari', ref: 'sabc.0.1', condition: 'exists', timeoutMs: 1200 });
    const call = harness.calls.find((item) => item.command === 'wait');
    assert.equal(call.args.condition, 'exists');
    assert.equal(call.args.ref, 'sabc.0.1');
    assert.equal(call.args.timeoutMs, 1200);
    assert.equal(call.args.stateDir, harness.service.snapshotDir);
    assert.equal(result.matched, true);
  } finally {
    harness.cleanup();
  }
});

test('helper 的 STALE_REF 错误保留错误码和重试语义', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-computer-use-error-'));
  const helper = path.join(directory, 'fake-helper.sh');
  fs.writeFileSync(helper, '#!/bin/sh\necho \'{"ok":false,"error":"元素 ref 已失效","code":"STALE_REF","retry":"safe"}\'\n', { mode: 0o755 });
  const service = new ComputerUseService({
    helperPath: helper,
    screenshotDir: directory,
    getConfig: () => ({ computerUse: normalizeComputerUseConfig({ enabled: true }) }),
    readAppPermissions: () => ({ accessibility: true, screenRecording: true }),
  });
  try {
    await assert.rejects(
      () => service.runHelper('action', {}),
      (error) => error.code === 'STALE_REF' && error.retry === 'safe' && /STALE_REF/.test(error.message),
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('截图缓存只统计图片，不把 snapshots 子目录算进配额', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-computer-use-cache-'));
  const snapshot = path.join(directory, 'snapshots', 's1.json');
  fs.mkdirSync(path.join(directory, 'snapshots'));
  fs.writeFileSync(path.join(directory, 'a.jpg'), '12345');
  fs.writeFileSync(snapshot, '1234567890');
  const big = path.join(directory, 'big.jpg');
  const fd = fs.openSync(big, 'w');
  fs.ftruncateSync(fd, 51 * 1024 * 1024);
  fs.closeSync(fd);
  const service = new ComputerUseService({
    helperPath: '/bin/echo',
    screenshotDir: directory,
    getConfig: () => ({ computerUse: normalizeComputerUseConfig({ enabled: true, screenshotMaxMB: 50 }) }),
    readAppPermissions: () => ({ accessibility: true, screenRecording: true }),
  });
  try {
    const cache = service.screenshotCache();
    assert.equal(cache.count, 2);
    assert.equal(cache.bytes, 5 + 51 * 1024 * 1024);
    await service.pruneScreenshots();
    assert.equal(fs.existsSync(big), false);
    assert.equal(fs.existsSync(path.join(directory, 'a.jpg')), false);
    assert.equal(fs.existsSync(snapshot), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
