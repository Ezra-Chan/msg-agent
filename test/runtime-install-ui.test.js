'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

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

test('压缩入口在调用 JoyCode 前执行平台能力校验', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const compactEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:compact'"),
    source.indexOf("ipcMain.handle('update:check'"),
  );

  assert.match(compactEntry, /requireEngineAvailable\(sessEngine\)/);
  assert.ok(compactEntry.indexOf('requireEngineAvailable(sessEngine)') < compactEntry.indexOf('compactJoycode'));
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

  for (const runtimeId of ['claude', 'codex', 'deepseek', 'joycode']) {
    assert.match(settings, new RegExp(`<EngineRuntimeStatus runtimeId="${runtimeId}"`));
  }
});

test('引擎版本行展示未安装、支持重新检测与更新', () => {
  const source = fs.readFileSync('app/renderer/src/components/EngineRuntimeStatus.jsx', 'utf8');

  assert.match(source, /readRuntimeStatus\(runtimeId, \{ refresh \}\)/);
  assert.match(source, /load\(true\)/);
  assert.match(source, /'未安装'/);
  assert.match(source, /status\?\.supported === false/);
  assert.match(source, /updateRuntime\(runtimeId, \{ modal, message \}\)/);
});

test('更新引擎走独立的强制安装通道并刷新版本缓存', () => {
  const runtimeInstall = fs.readFileSync('app/renderer/src/utils/runtimeInstall.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');

  assert.match(runtimeInstall, /await window\.agent\.updateRuntimes\(\[runtimeId\]\);[\s\S]*?await refreshRuntimeStatus\(\[runtimeId\]\)/);
  assert.match(preload, /updateRuntimes: \(runtimeIds\) => ipcRenderer\.invoke\('runtime:update', runtimeIds\)/);
  assert.match(main, /ipcMain\.handle\('runtime:update',[\s\S]*?runtimeSetup\.updateRuntimes\(runtimeIds,[\s\S]*?runtimeSetupOptions\)\)/);
});
