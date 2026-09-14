'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器右侧操作区不展示关闭和快捷验证按钮', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/BrowserWindowApp.jsx', 'utf8');

  assert.doesNotMatch(workspace, /title="关闭浏览器"|onClick=\{onClose\}/);
  assert.doesNotMatch(workspace, /askAgentToVerify|让当前会话中的 Agent 验证页面|RobotOutlined/);
  assert.doesNotMatch(app, /onClose=\{\(\) => window\.agent\.browser\.close\(\)\}/);
  assert.doesNotMatch(standalone, /onClose=|onChangeDisplayMode=/);
});
