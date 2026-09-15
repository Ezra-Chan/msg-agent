'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器页签标题溢出时直接裁切且不显示省略号', () => {
  const workspaceCss = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(workspaceCss, /\.workspace-tab > button span:last-child \{[^}]*text-overflow: clip;/);
  assert.match(styles, /\.browser-tab > span:first-child \{[^}]*text-overflow: clip;/);
});

test('浏览器页签取得标题后加载过程保持标题不回退', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  assert.match(tabs, /tab\.loading && !tab\.title \? '加载中…'/);
  assert.match(workspace, /tab\.loading && !tab\.title \? '加载中…'/);
});
