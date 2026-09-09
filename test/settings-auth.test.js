'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('设置页提供京东账号登录和退出入口', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const sidebar = fs.readFileSync('app/renderer/src/components/Sidebar.jsx', 'utf8');

  assert.match(settings, /\{ key: 'account', label: '账号' \}/);
  assert.match(settings, /window\.agent\.auth\.login\(\)/);
  assert.match(settings, /window\.agent\.auth\.logout\(\)/);
  assert.match(settings, /modal\.confirm\(\{[\s\S]*?onOk: \(\) => resolve\(true\)[\s\S]*?onCancel: \(\) => resolve\(false\)/);
  assert.match(preload, /getStatus: \(\) => ipcRenderer\.invoke\('auth:getStatus'\)/);
  assert.match(preload, /login: \(\) => ipcRenderer\.invoke\('auth:login'\)/);
  assert.match(preload, /logout: \(\) => ipcRenderer\.invoke\('auth:logout'\)/);
  assert.match(controller, /GET_STATUS: 'auth:getStatus'/);
  assert.match(controller, /LOGIN: 'auth:login'/);
  assert.match(controller, /LOGOUT: 'auth:logout'/);
  assert.match(sidebar, /auth\?\.getStatus\(\)/);
  assert.match(sidebar, /refreshUserInfo\(\{ interactive: true \}\)/);
  assert.match(sidebar, /auth\?\.getUserInfo\(\)/);
  assert.match(sidebar, /window\.addEventListener\('focus', handleFocus\)/);
  assert.match(settings, /getStatus\(\)[\s\S]*?msg-agent:auth-changed/);
});
