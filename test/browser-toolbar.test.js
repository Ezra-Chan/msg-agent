'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器工具栏提供设备模拟切换并接入 IPC', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  assert.match(workspace, /切换设备模拟/);
  assert.match(workspace, /invoke\('setDeviceProfile', profile\)/);
  assert.match(preload, /setDeviceProfile: \(profile, size\) => ipcRenderer\.invoke\('browser:setDeviceProfile', profile, size\)/);
  assert.match(controller, /'browser:setDeviceProfile': 'setDeviceProfile'/);
  assert.match(workspace, /aria-label="模拟宽度"/);
  assert.match(workspace, /aria-label="模拟高度"/);
  assert.match(workspace, /invoke\('setDeviceProfile', deviceProfiles\.customProfile, \{ width, height \}\)/);
  assert.match(workspace, /打开原生 DevTools（F12）/);
  assert.doesNotMatch(workspace, /disabled=\{browserState\.incognito\} icon=\{<CodeOutlined \/>\}/);
});

test('浏览器右侧操作区不展示关闭和快捷验证按钮', () => {
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const app = fs.readFileSync('app/renderer/src/App.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/BrowserWindowApp.jsx', 'utf8');
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');

  assert.doesNotMatch(workspace, /title="关闭浏览器"|onClick=\{onClose\}/);
  assert.doesNotMatch(workspace, /askAgentToVerify|让当前会话中的 Agent 验证页面|RobotOutlined/);
  assert.doesNotMatch(app, /onClose=\{\(\) => window\.agent\.browser\.close\(\)\}/);
  assert.doesNotMatch(standalone, /onClose=|onChangeDisplayMode=/);
  assert.match(workspace, /navigationTooltipPlacement = standalone \? 'right' : 'top'/);
  assert.equal((workspace.match(/placement=\{navigationTooltipPlacement\}/g) || []).length, 2);
  assert.match(app, /event\.metaKey && key === 'n'[\s\S]*?newWebTab\(event\.shiftKey\)/);
  assert.doesNotMatch(app, /key === 't' && !event\.shiftKey[\s\S]*?newWebTab/);
  assert.match(workspace, /!event\.metaKey \|\| event\.key\.toLowerCase\(\) !== 'n'[\s\S]*?invoke\('createTab', \{ incognito: event\.shiftKey \}\)/);
  assert.match(tabs, /新建标签页 · ⌘N/);
  assert.match(tabs, /新建无痕页签 · ⌘⇧N/);
  assert.doesNotMatch(tabs, /新建标签页 · ⌘T/);
});

test('书签栏支持快捷键切换显隐并保留展示状态', async () => {
  const workspace = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const { DEFAULT_SHORTCUTS, matchesShortcut } = await import('../app/renderer/src/utils/shortcuts.js');
  assert.equal(DEFAULT_SHORTCUTS.toggleBookmarkBar, 'CommandOrControl+B');
  assert.equal(matchesShortcut({ type: 'keydown', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, code: 'KeyB', key: 'b' }, DEFAULT_SHORTCUTS.toggleBookmarkBar), true);
  assert.match(workspace, /matchesShortcut\(event, shortcuts\.toggleBookmarkBar, trackedShortcut\)/);
  assert.match(workspace, /unified && bookmarkBarVisible && <BookmarkBar/);
  assert.match(workspace, /localStorage\.setItem\('browserBookmarkBarVisible', next \? '1' : '0'\)/);
  assert.match(settings, /显示\/隐藏浏览器书签栏[\s\S]*?patchShortcut\('toggleBookmarkBar', value\)/);
});
