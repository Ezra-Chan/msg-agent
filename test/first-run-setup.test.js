'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('App 在首次登录后挂载初始化流程', () => {
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const setup = fs.readFileSync('app/renderer/src/components/FirstRunSetup.jsx', 'utf8');

  assert.match(app, /<FirstRunSetup user=\{user\} \/>/);
  assert.match(setup, /if \(!user \|\| !cfg/);
  assert.match(setup, /cfg\.firstRunSetup\?\.completedAt/);
  assert.match(setup, /syncJdGatewayModels/);
  assert.match(setup, /updateRuntimes\(\['joycode'\]/);
  assert.match(setup, /joycodeLoginStatus/);
  assert.match(setup, /loginJoycodeGateway/);
  assert.match(setup, /syncJoycodeGatewayModels/);
  assert.match(setup, /firstRunSetup:[\s\S]*?completedAt: Date\.now\(\)/);
});

test('初始化按模型同步→安装→登录→网关同步的顺序执行', () => {
  const setup = fs.readFileSync('app/renderer/src/components/FirstRunSetup.jsx', 'utf8');
  const order = [
    'syncJdGatewayModels',
    "updateRuntimes(['joycode']",
    'joycodeLoginStatus',
    'loginJoycodeGateway',
    'syncJoycodeGatewayModels',
  ].map((token) => setup.indexOf(token));

  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual([...order].sort((left, right) => left - right), order);
});

test('JoyCode 安装展示实时进度和当前阶段', () => {
  const setup = fs.readFileSync('app/renderer/src/components/FirstRunSetup.jsx', 'utf8');

  assert.match(setup, /onRuntimeInstallProgress/);
  assert.match(setup, /progress\.step/);
  assert.match(setup, /installPercent\(installProgress\)/);
  assert.match(setup, /downloadDetail\(installProgress\)/);
});

test('主进程提供 JoyCode 登录态检查且登录失败按未登录处理', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const handler = main.slice(
    main.indexOf("ipcMain.handle('joycodeGateway:loginStatus'"),
    main.indexOf("ipcMain.handle('joycodeGateway:terminalStatus'"),
  );

  assert.match(preload, /joycodeLoginStatus: \(\) => ipcRenderer\.invoke\('joycodeGateway:loginStatus'\)/);
  assert.match(handler, /readJoyCodeState\(\{ force: true \}\)/);
  assert.match(handler, /loggedIn: true/);
  assert.match(handler, /JOYCODE_AUTH_ERROR\.CODE/);
  assert.match(handler, /loggedIn: false/);
});

test('设置-账号可查看初始化状态并重新运行', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');

  assert.match(settings, /首次初始化完成/);
  assert.match(settings, /重新运行初始化/);
  assert.match(settings, /msg-agent:first-run-setup:restart/);
});
