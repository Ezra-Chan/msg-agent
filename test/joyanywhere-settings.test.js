'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('设置页展示 JoyAnywhere 双组件、启停和重新检测入口', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const panel = fs.readFileSync('app/renderer/src/components/JoyAnywhereSettings.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(settings, /\{ key: 'joyanywhere', label: 'JoyAnywhere' \}/);
  assert.match(settings, /<JoyAnywhereSettings config=\{cfg\.joyAnywhere\}/);
  assert.match(panel, /@jd\/joyanywhere-hook/);
  assert.match(panel, /@jd\/joyanywhere-hook-codex/);
  assert.match(panel, /refreshJoyAnywhere\(\)/);
  assert.match(panel, /installJoyAnywhere\(\)/);
  assert.match(panel, /onJoyAnywhereInstallProgress/);
  assert.match(panel, /安装组件/);
  assert.match(panel, /joyanywhere-cd config/);
  assert.match(panel, /recoveryRequiredCount/);
  assert.match(panel, /已停止自动重放/);
  assert.match(preload, /ipcRenderer\.invoke\('joyanywhere:status'\)/);
  assert.match(preload, /ipcRenderer\.invoke\('joyanywhere:refresh'\)/);
  assert.match(preload, /ipcRenderer\.invoke\('joyanywhere:install'\)/);
  assert.match(chat, /JoyAnywhere 移动端/);
});
