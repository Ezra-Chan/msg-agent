'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('Logo 和新任务按钮都进入全局会话，分流后切换到项目会话', () => {
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const sidebar = fs.readFileSync('app/renderer/src/components/Sidebar.jsx', 'utf8');
  const header = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  const list = fs.readFileSync('app/renderer/src/components/ConvList.jsx', 'utf8');

  assert.match(app, /onOpenConversations=\{\(\) => \{[\s\S]*openGlobalEntry\(\)/);
  assert.match(sidebar, /onClick=\{\(\) => \{ openGlobalEntry\(\)/);
  assert.match(header, /aria-label="全局任务入口"/);
  assert.match(events, /d\.originConvId[\s\S]*s\(\)\.openConv\(d\.convId\)/);
  assert.match(list, /!conversation\.globalEntry/);
});
