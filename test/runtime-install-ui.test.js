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
  assert.match(store, /dequeue:[\s\S]*?get\(\)\.pump\(convId\)/);
});

test('JoyCode 终端续接使用已解析的 ARM64 原生二进制', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const resumeEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:resumeCmd'"),
    source.indexOf("ipcMain.handle('conv:markDone'"),
  );

  assert.match(resumeEntry, /resolveJoycodeCandidates\(\)/);
  assert.match(resumeEntry, /capabilities\.arch === 'arm64'/);
  assert.doesNotMatch(resumeEntry, /\? 'joycode-cli' : 'codex'/);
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
