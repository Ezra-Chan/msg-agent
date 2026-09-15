'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器页签支持拖拽排序和拖出应用创建独立窗口', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const adapter = fs.readFileSync('app/browser/electron-browser-adapter.js', 'utf8');

  assert.match(tabs, /draggable/);
  assert.match(tabs, /onDrop=.*dropTab/);
  assert.match(tabs, /onDragEnd=.*finishTabDrag/);
  assert.match(tabs, /const hasScreenPoint = event\.screenX !== 0 \|\| event\.screenY !== 0/);
  assert.match(standalone, /invoke\('reorderTab'/);
  assert.match(preload, /reorderTab:.*browser:reorderTab/);
  assert.match(preload, /detachTab:.*browser:detachTab/);
  assert.match(controller, /const detachedBrowserServices = new Map\(\)/);
  assert.match(controller, /new BrowserService\(new ElectronBrowserAdapter/);
  assert.match(controller, /sourceService\.closeTab\(tabId, \{ remember: false \}\)/);
  assert.match(adapter, /reorderTab\(tabId, targetTabId, position = 'before'\)/);
});
