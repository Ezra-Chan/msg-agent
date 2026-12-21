'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('node:vm');

async function runtimeUpdateHarness(update) {
  const { transformWithOxc } = await import('vite');
  const source = fs.readFileSync('app/renderer/src/utils/runtimeInstall.jsx', 'utf8');
  const { code } = await transformWithOxc(source, 'runtimeInstall.jsx', { jsx: { runtime: 'classic' } });
  const notifications = [];
  let installedVersion = '1.0.10';
  let progressListener;
  let removed = false;
  let cancelId;
  const agent = {
    runtimeStatus: async () => ({ runtimes: [{ id: 'joycode', label: 'JoyCode CLI', installed: true, version: installedVersion }] }),
    updateRuntimes: update,
    cancelRuntimeUpdate: async (id) => { cancelId = id; },
    onRuntimeInstallProgress: (listener) => {
      progressListener = listener;
      return () => { removed = true; };
    },
  };
  const message = Object.fromEntries(['success', 'info', 'error'].map((type) => [type, (content) => notifications.push({ type, content })]));
  const runtime = vm.runInNewContext(`${code.replace(/^import .*;$/gm, '').replace(/\bexport /g, '')}\n({ updateRuntime, refreshRuntimeStatus, getRuntimeUpdate, subscribeRuntimeUpdate, cancelRuntimeUpdate })`, {
    window: { agent },
    crypto: { randomUUID: () => 'update-1' },
    React: { createElement: () => ({}) },
    Progress: () => null,
    Typography: { Text: () => null },
  });
  await runtime.refreshRuntimeStatus(['joycode']);
  const updates = [];
  runtime.subscribeRuntimeUpdate((id, state) => updates.push({ id, state }));
  return {
    start: () => runtime.updateRuntime('joycode', { message }),
    runtime,
    updates,
    notifications,
    agent,
    setVersion: (version) => { installedVersion = version; },
    emitProgress: (progress) => progressListener(progress),
    removed: () => removed,
    cancelId: () => cancelId,
  };
}

test('发送前会实时复查缓存中缺失的运行时', () => {
  const source = fs.readFileSync('app/renderer/src/utils/runtimeInstall.jsx', 'utf8');

  assert.match(source, /if \(cached\?\.installed\) return true;[\s\S]*?await refreshRuntimeStatus\(\[runtimeId\]\)/);
  assert.match(source, /await window\.agent\.installRuntimes\(\[runtimeId\]\);[\s\S]*?await refreshRuntimeStatus\(\[runtimeId\]\)/);
});

test('受限运行时直接提示，不弹出安装确认', () => {
  const source = fs.readFileSync('app/renderer/src/utils/runtimeInstall.jsx', 'utf8');

  assert.match(source, /cached\?\.supported === false/);
  assert.match(source, /cached\.error/);
});

test('设置和会话选择器会禁用被限制的引擎', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const engines = fs.readFileSync('app/renderer/src/constants/engines.js', 'utf8');

  assert.match(engines, /ENGINE_CAPABILITIES_PENDING/);
  assert.match(settings, /useState\(ENGINE_CAPABILITIES_PENDING\)/);
  assert.match(settings, /disabled: !isEngineAvailable\(capabilities, engine\)/);
  assert.match(chat, /useState\(ENGINE_CAPABILITIES_PENDING\)/);
  assert.match(chat, /isEngineAvailable\(capabilities, engine\)/);
});

test('主进程将平台限制传给运行时检测、安装和执行入口', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');

  assert.match(source, /MSG_AGENT_DISABLE_JOYCODE/);
  assert.match(source, /checkRuntimes\(runtimeIds, runtimeSetupOptions\)/);
  assert.match(source, /installRuntimes\(runtimeIds,[\s\S]*?runtimeSetupOptions\)/);
  assert.match(source, /requireEngineAvailable\(patch\.defaultEngine\)/);
  assert.match(source, /requireEngineAvailable\(engine\)/);
});

test('主进程识别 Rosetta 下的 Apple Silicon，并更新到 ARM64 产物', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');

  assert.match(source, /runningUnderARM64Translation: app\.runningUnderARM64Translation/);
  assert.match(source, /MSG_AGENT_JOYCODE_ARCH = capabilities\.arch/);
  assert.match(source, /delete process\.env\.MSG_AGENT_DISABLE_JOYCODE/);
  assert.match(source, /arch: capabilities\.arch/);
});

test('消息发送失败会保留队列并展示错误，不会立即无限重试', () => {
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  const failureHandler = store.slice(store.indexOf('.catch((error) => {'), store.indexOf('\n      });', store.indexOf('.catch((error) => {')));

  assert.match(store, /sendErrorByConv/);
  assert.doesNotMatch(failureHandler, /\.pump\(convId\)/);
  assert.match(chat, /message\.error\(sendError\)/);
  assert.match(chat, /clearSendError\(currentConvId\)/);
});

test('即时消息发送失败后停止自动重试并允许取消', () => {
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');

  assert.match(store, /steerError/);
  assert.match(store, /deliveryStarted: false, sendError: steerError/);
  assert.doesNotMatch(store, /if \(delivered\) \{[\s\S]*?\}\s*get\(\)\.pumpSteer\(convId\);/);
  assert.match(store, /const queued = [\s\S]*?if \(!isPendingQueueItemDeliverable\(queued\)\) \{/);
  assert.match(store, /dequeue:[\s\S]*?get\(\)\.pump\(convId\)/);
});

test('失败的即时消息会阻塞后续即时消息以保持发送顺序', () => {
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');

  assert.match(store, /findDeliverableImmediateQueueItem\(state\.queueByConv\[convId\] \|\| \[\], isImmediateDeliveryMode\)/);
  assert.match(store, /if \(!item\) return;/);
  assert.doesNotMatch(store, /isImmediateDeliveryMode\(queued\.deliveryMode\) && !queued\.sending && !queued\.sendError/);
});

test('JoyCode 终端续接使用已解析的 ARM64 原生二进制', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const resumeEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:resumeCmd'"),
    source.indexOf("ipcMain.handle('conv:markDone'"),
  );

  assert.match(resumeEntry, /resolveJoycodeCandidates\(\)/);
  assert.match(resumeEntry, /capabilities\.arch === 'arm64'/);
  assert.match(resumeEntry, /sessEngine === 'joycode' \? ` -c model=\$\{q\(model\)\}` : ` -m \$\{q\(model\)\}`/);
  assert.doesNotMatch(resumeEntry, /\? 'joycode-cli' : 'codex'/);
  assert.doesNotMatch(resumeEntry, /\? `\$\{protocolCommand\} exec resume \$\{q\(sess\)\}\$\{model \? ` -m/);
});

test('Codex 终端续接注入模型目录，避免按默认窗口误触发压缩', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const resumeEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:resumeCmd'"),
    source.indexOf("ipcMain.handle('conv:markDone'"),
  );

  assert.match(resumeEntry, /ensureCodexModelCatalog\(protocolBin,/);
  assert.match(resumeEntry, /model_catalog_json=/);
  assert.match(resumeEntry, /resolveModelRuntime\(config, sessEngine, conv\.model \|\| model\)/);
});

test('CodeBuddy 终端续接使用已解析 CLI、模型和推理强度', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const resumeEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:resumeCmd'"),
    source.indexOf("ipcMain.handle('conv:markDone'"),
  );

  assert.match(resumeEntry, /resolveCodebuddy\(\)/);
  assert.match(resumeEntry, /sessEngine === ENGINE\.CODEBUDDY/);
  assert.match(resumeEntry, /--resume/);
  assert.match(resumeEntry, /codebuddyEffort\(effort\)/);
});

test('压缩入口在进入统一代理链路前执行平台能力校验', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const compactEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:compact'"),
    source.indexOf("ipcMain.handle('update:check'"),
  );

  assert.match(compactEntry, /requireEngineAvailable\(sessEngine\)/);
  assert.match(compactEntry, /callEngine\(sessEngine, '', \{ \.\.\.compactOptions, compact: true \}\)/);
  assert.ok(compactEntry.indexOf('requireEngineAvailable(sessEngine)') < compactEntry.indexOf('compact: true'));
});

test('Codex 持续遇到 429 时达到总重试上限后退出', async () => {
  const { mock } = require('node:test');
  const configModule = require('../app/config');
  const codexModule = require('../lib/codex');
  const headroomModule = require('../lib/headroom');
  let calls = 0;

  mock.method(configModule, 'loadConfig', () => ({ headroom: { enabled: true } }));
  mock.method(codexModule, 'callCodex', async () => {
    calls += 1;
    const error = new Error('429 Too Many Requests');
    error.retryAfterMs = 1;
    throw error;
  });
  mock.method(headroomModule, 'acquire', async () => null);
  delete require.cache[require.resolve('../lib/dispatcher')];

  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), 100);
  try {
    const { callEngine } = require('../lib/dispatcher');
    await assert.rejects(callEngine('codex', 'hello', { signal: controller.signal }), /429 Too Many Requests/);
    assert.equal(calls, 6);
  } finally {
    clearTimeout(abortTimer);
    mock.restoreAll();
    delete require.cache[require.resolve('../lib/dispatcher')];
  }
});

test('设置-执行的每个引擎都展示版本状态行', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');

  for (const runtimeId of ['claude', 'codex', 'deepseek', 'joycode', 'codebuddy']) {
    assert.match(settings, new RegExp(`<EngineRuntimeStatus runtimeId="${runtimeId}"`));
  }
});

test('引擎版本行支持检测远端更新，仅在发现新版本时展示更新按钮', () => {
  const source = fs.readFileSync('app/renderer/src/components/EngineRuntimeStatus.jsx', 'utf8');

  assert.match(source, /checkRuntimeUpdate\(runtimeId\)/);
  assert.match(source, /检测更新/);
  assert.match(source, /status\?\.installed && status\?\.hasUpdate === true/);
  assert.match(source, /canUpdate \|\| canInstall/);
  assert.match(source, /canUpdate \? '更新' : '安装'/);
  assert.match(source, /message\.info\(`\$\{name\} 发现新版本/);
  assert.match(source, /message\.success\(`\$\{name\} 当前版本/);
  assert.match(source, /message\.error\(`\$\{name\} 检查最新版本失败/);
  assert.match(source, /'未安装'/);
  assert.match(source, /next\.supported === false/);
  assert.match(source, /updateRuntime\(runtimeId, \{ message \}\)/);
  assert.match(source, /getRuntimeUpdate\(runtimeId\)/);
  assert.match(source, /subscribeRuntimeUpdate/);
  assert.match(source, /cancelRuntimeUpdate\(runtimeId\)/);
  assert.match(source, /installPercent\(update\.progress\)/);
  assert.doesNotMatch(source, /modal/);
});

test('更新引擎在后台运行，使用可取消的独立任务通道并刷新版本缓存', () => {
  const runtimeInstall = fs.readFileSync('app/renderer/src/utils/runtimeInstall.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');

  assert.match(runtimeInstall, /await window\.agent\.updateRuntimes\(\[runtimeId\], operationId\);[\s\S]*?await refreshRuntimeStatus\(\[runtimeId\]\)/);
  assert.match(runtimeInstall, /window\.agent\.checkRuntimeUpdates\(\[runtimeId\]\)/);
  assert.match(preload, /checkRuntimeUpdates: \(runtimeIds\) => ipcRenderer\.invoke\('runtime:checkUpdates', runtimeIds\)/);
  assert.match(preload, /updateRuntimes: \(runtimeIds, operationId\) => ipcRenderer\.invoke\('runtime:update', runtimeIds, operationId\)/);
  assert.match(main, /ipcMain\.handle\('runtime:checkUpdates'[\s\S]*?checkRuntimeUpdates\(runtimeIds, runtimeSetupOptions\)/);
  assert.match(main, /runtimeSetup\.updateRuntimes\(runtimeIds,[\s\S]*?signal: controller\.signal/);
  assert.match(runtimeInstall, /runningUpdates\.set\(runtimeId/);
  assert.match(runtimeInstall, /await window\.agent\.cancelRuntimeUpdate\(running\.operationId\)/);
  assert.match(runtimeInstall, /progress\.operationId !== operationId/);
  assert.match(preload, /ipcRenderer\.invoke\('runtime:cancel-update', operationId\)/);
  assert.match(main, /runtimeUpdates\.get\(`\$\{event\.sender\.id\}:\$\{operationId\}`\)\?\.abort\(\)/);
  assert.match(main, /runtimeUpdates\.delete\(key\)/);
});

test('更新引擎立即后台开始，进度只写入状态而不阻塞界面', async () => {
  let complete;
  const harness = await runtimeUpdateHarness(async (_ids, operationId) => {
    assert.equal(operationId, 'update-1');
    return new Promise((resolve) => { complete = resolve; });
  });
  const result = harness.start();
  const running = harness.runtime.getRuntimeUpdate('joycode');
  assert.equal(running.operationId, 'update-1');
  assert.equal(running.action, '更新');
  assert.equal(running.progress.step, '检测最新版本…');
  assert.equal(harness.updates[0].state.operationId, 'update-1');
  harness.emitProgress({ id: 'joycode', operationId: 'other-task', percent: 50 });
  assert.equal(harness.runtime.getRuntimeUpdate('joycode').progress.percent, 0);
  harness.emitProgress({ id: 'joycode', operationId: 'update-1', percent: 50, step: '正在下载 Codex CLI…' });
  assert.equal(harness.runtime.getRuntimeUpdate('joycode').progress.percent, 50);
  assert.equal(harness.runtime.getRuntimeUpdate('joycode').progress.step, '正在下载 Codex CLI…');
  assert.equal(harness.start(), result);
  complete({ ok: true, runtimes: [{ id: 'joycode' }] });
  await result;
  assert.equal(harness.runtime.getRuntimeUpdate('joycode'), null);
});

test('后台更新取消会调用取消通道并等待任务退出，不误报成功', async () => {
  let complete;
  const harness = await runtimeUpdateHarness(async () => new Promise((resolve) => { complete = resolve; }));
  const result = harness.start();
  let finished = false;
  const cancellation = harness.runtime.cancelRuntimeUpdate('joycode').then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(harness.cancelId(), 'update-1');
  assert.equal(finished, false);
  complete({ ok: false, cancelled: true });
  await Promise.all([result, cancellation]);
  assert.equal((await result).version, '1.0.10');
  assert.equal(harness.removed(), true);
  assert.deepEqual(harness.notifications.map((notice) => notice.type), ['info']);
  assert.match(harness.notifications[0].content, /已取消更新/);
});

test('没有新版本时提示暂无更新，不提示已更新', async () => {
  const harness = await runtimeUpdateHarness(async () => ({ ok: true, runtimes: [{ id: 'joycode', upToDate: true }] }));
  const result = await harness.start();
  assert.equal(result.version, '1.0.10');
  assert.equal(harness.notifications[0].type, 'info');
  assert.match(harness.notifications[0].content, /暂无更新/);
});

test('后台更新失败但旧版仍安装时报告失败', async () => {
  const harness = await runtimeUpdateHarness(async () => ({ ok: false, error: '下载失败' }));
  const result = await harness.start();
  assert.equal(result.installed, true);
  assert.equal(harness.notifications[0].type, 'error');
  assert.match(harness.notifications[0].content, /下载失败/);
});

test('更新成功后刷新版本并清理后台状态', async () => {
  let calls = 0;
  const harness = await runtimeUpdateHarness(async () => {
    calls += 1;
    harness.setVersion('1.0.11');
    return { ok: true, runtimes: [{ id: 'joycode' }] };
  });
  const result = await harness.start();
  assert.equal(result.version, '1.0.11');
  assert.equal(calls, 1);
  assert.equal(harness.notifications[0].type, 'success');
  assert.equal(harness.runtime.getRuntimeUpdate('joycode'), null);
});
