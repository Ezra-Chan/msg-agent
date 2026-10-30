'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器页签弹性收缩并在窄宽度只显示网页图标', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const workspaceCss = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(tabs, /tab\.faviconUrl && <img/);
  assert.match(standalone, /tab\.faviconUrl && <img/);
  assert.match(workspaceCss, /\.workspace-tabs \{[^}]*flex: 1 1 auto;/);
  assert.match(workspaceCss, /\.workspace-tab-list \{[^}]*flex: 1 1 auto;/);
  assert.match(workspaceCss, /\.header-drag-space \{[^}]*flex: 0 0 8px;/);
  assert.match(workspaceCss, /\.workspace-tab-list \{[^}]*overflow: hidden;/);
  assert.match(workspaceCss, /\.workspace-tab \{[^}]*flex: 1 1 180px;[^}]*min-width: 34px;/);
  assert.match(workspaceCss, /@container \(max-width: 72px\) \{ \.workspace-tab-title, \.workspace-tab-close, \.workspace-tab-pin \{ display: none;/);
  assert.match(styles, /\.browser-tabs \{[^}]*overflow: hidden;/);
  assert.match(styles, /\.browser-tab \{[^}]*flex: 1 1 190px;[^}]*min-width: 34px;/);
  assert.match(styles, /@container \(max-width: 72px\) \{ \.browser-tab-title, \.browser-tab-close \{ display: none;/);
});

test('没有浏览器页签时页签区域仍铺满标题栏并可拖拽窗口', () => {
  const workspaceCss = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');

  assert.match(workspaceCss, /\.workspace-tabs \{[^}]*align-self: stretch;[^}]*-webkit-app-region: no-drag;/);
  assert.match(workspaceCss, /\.workspace-tab-list \{[^}]*flex: 1 1 auto;[^}]*align-self: stretch;/);
  assert.match(workspaceCss, /\.workspace-tab-list \{[^}]*align-self: stretch;[^}]*-webkit-app-region: drag;/);
});

test('浏览器页签操作按钮更紧凑且任务入口使用短名称', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const workspaceCss = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');

  assert.match(tabs, /<span>任务<\/span>/);
  assert.doesNotMatch(tabs, /个人任务看板/);
  assert.match(workspaceCss, /\.workspace-tabs > \.ant-btn \{[^}]*flex: 0 0 28px;[^}]*width: 28px;/);
  assert.match(workspaceCss, /\.workspace-tab > button\[role="tab"\]/);
  assert.match(workspaceCss, /\.workspace-tab \.workspace-tab-close \{[^}]*flex: 0 0 18px;[^}]*width: 18px;[^}]*height: 18px;[^}]*border-radius: 50%;/);
  assert.match(standalone, /<span className="browser-tab-close"/);
  assert.match(styles, /\.browser-tab-close \{[^}]*flex: 0 0 18px;[^}]*width: 18px;[^}]*height: 18px;[^}]*border-radius: 50%;/);
});

test('浏览器状态同步网页 favicon 并在主导航时清空旧图标', () => {
  const adapter = fs.readFileSync('app/browser/electron-browser-adapter.js', 'utf8');

  assert.match(adapter, /on\('page-favicon-updated',[\s\S]*?tab\.faviconUrl/);
  assert.match(adapter, /on\('did-start-navigation',[\s\S]*?tab\.faviconUrl = ''/);
  assert.match(adapter, /faviconUrl: tab\.faviconUrl \|\| ''/);
});

test('未选中浏览器页签有短分隔线，选中和悬停页签不显示分隔线', () => {
  const workspaceCss = fs.readFileSync('app/renderer/src/workspace.css', 'utf8');
  const styles = fs.readFileSync('app/renderer/src/styles.css', 'utf8');
  assert.match(workspaceCss, /\.workspace-tab-list > \.workspace-tab:not\(\.selected\):not\(:hover\) \+ \.workspace-tab:not\(\.selected\):not\(:hover\)::before/);
  assert.match(styles, /\.browser-tab:not\(\.is-active\):not\(:hover\) \+ \.browser-tab:not\(\.is-active\):not\(:hover\)::before/);
  assert.match(workspaceCss, /\.workspace-tab-list > \.workspace-tab\.selected \{ border-radius: 12px; \}/);
  assert.match(styles, /\.browser-tab\.is-active \{[^}]*border-radius: 12px 12px 0 0;/);
});

test('页签整块区域都能点击切换，关闭按钮不会误触发切换', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');

  // 整块页签容器承接点击，文字之外的上下留白也能切换
  assert.match(tabs, /draggable\s*onClick=\{\(\) => onWebTab\(tab\.id\)\}/);
  assert.doesNotMatch(tabs, /title=\{tab\.url \|\| tab\.title\} onClick=/);
  assert.match(tabs, /workspace-tab-close"[\s\S]*?event\.stopPropagation\(\)[\s\S]*?onCloseTab\(tab\.id\)/);
  // 独立浏览器窗口的页签保持整块可点
  assert.match(standalone, /className=\{`browser-tab[^`]*`\}[\s\S]*?onClick=\{\(\) => invoke\('selectTab', tab\.id\)\}/);
  assert.match(standalone, /browser-tab-close" onClick=\{\(event\) => \{ event\.stopPropagation\(\); invoke\('closeTab', tab\.id\); \}\}/);
});
