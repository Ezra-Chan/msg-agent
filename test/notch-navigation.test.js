'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('点击灵动岛激活应用后切换到会话页签', () => {
  const notch = fs.readFileSync('app/notch-window.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');

  assert.match(notch, /function handleOpen\(\) \{\s*openMainWindow\(\)/);
  assert.match(main, /const APP_OPEN_CONVERSATIONS_CHANNEL = 'app:open-conversations'/);
  assert.match(main, /function showConversationWorkspace\(\)[\s\S]*?showMainWindow\(\)[\s\S]*?APP_OPEN_CONVERSATIONS_CHANNEL/);
  assert.match(main, /createNotchController\(\{\s*openMainWindow: showConversationWorkspace/);
  assert.match(preload, /const APP_OPEN_CONVERSATIONS_CHANNEL = 'app:open-conversations'/);
  assert.doesNotMatch(preload, /require\(['"]\.\/ipc-channels['"]\)/);
  assert.match(preload, /onOpenConversations:[\s\S]*?APP_OPEN_CONVERSATIONS_CHANNEL/);
  assert.match(app, /onOpenConversations\?\.\([\s\S]*?selectWorkspace\(WORKSPACE\.CHAT\)/);
});
