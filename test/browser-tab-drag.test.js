'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('浏览器页签支持实时拖拽排序、跨窗口转移和拖出应用', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const standalone = fs.readFileSync('app/renderer/src/components/BrowserWorkspace.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const adapter = fs.readFileSync('app/browser/electron-browser-adapter.js', 'utf8');

  assert.match(tabs, /draggable/);
  assert.match(tabs, /onDrop=.*dropTab/);
  assert.match(tabs, /onDragEnd=.*finishTabDrag/);
  assert.match(tabs, /const hasScreenPoint = event\.screenX !== 0 \|\| event\.screenY !== 0/);
  assert.match(tabs, /onTransferTab/);
  assert.match(tabs, /node\.animate/);
  assert.match(standalone, /invoke\('reorderTab'/);
  assert.match(standalone, /invoke\('transferTab'/);
  assert.match(standalone, /invoke\('detachTab'/);
  assert.match(standalone, /node\.animate/);
  assert.match(preload, /reorderTab:.*browser:reorderTab/);
  assert.match(preload, /detachTab:.*browser:detachTab/);
  assert.match(preload, /transferTab:.*browser:transferTab/);
  assert.match(controller, /const detachedBrowserServices = new Map\(\)/);
  assert.match(controller, /const transferTabToService = async/);
  assert.match(controller, /serviceForWindowId\(payload\.windowId\)/);
  assert.match(controller, /serviceScopes\.get\(sourceService\) !== serviceScopes\.get\(targetService\)/);
  assert.match(controller, /new BrowserService\(new ElectronBrowserAdapter/);
  assert.match(controller, /sourceService\.transferTabTo\(detachedService, tabId\)/);
  assert.match(controller, /sourceService\.transferTabTo\(targetService, tabId, targetTabId, position\)/);
  assert.doesNotMatch(controller, /createTab\(\{ url: tab\.url, incognito: tab\.incognito \}\)/);
  assert.match(adapter, /reorderTab\(tabId, targetTabId, position = 'before'\)/);
  assert.match(adapter, /transferTabTo\(targetAdapter, tabId, targetTabId = '', position = 'before'\)/);
});

test('浏览器页签拖拽预览按目标位置实时重排', async () => {
  const { reorderBrowserTabs } = await import('../app/renderer/src/utils/browserTabDrag.mjs');
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(reorderBrowserTabs(tabs, 'a', 'c', 'before').map((tab) => tab.id), ['b', 'a', 'c']);
  assert.deepEqual(reorderBrowserTabs(tabs, 'a', 'c', 'after').map((tab) => tab.id), ['b', 'c', 'a']);
  assert.deepEqual(reorderBrowserTabs(tabs, 'c', 'a', 'before').map((tab) => tab.id), ['c', 'a', 'b']);
});

test('松手时按预览顺序提交排序，而非变动后的悬停页签', async () => {
  const { browserTabDropTarget, reorderBrowserTabs } = await import('../app/renderer/src/utils/browserTabDrag.mjs');
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const middle = reorderBrowserTabs(tabs, 'a', 'c', 'before');
  assert.deepEqual(browserTabDropTarget(tabs, middle, 'a', 'a', 'after'), { targetTabId: 'c', position: 'before' });
  const last = reorderBrowserTabs(tabs, 'a', 'c', 'after');
  assert.deepEqual(browserTabDropTarget(tabs, last, 'a', 'a', 'before'), { targetTabId: 'c', position: 'after' });
  assert.deepEqual(browserTabDropTarget(tabs, tabs, 'a', 'b', 'after'), { targetTabId: 'b', position: 'after' });
});

test('固定页签不能预览移动到普通页签区域', async () => {
  const { reorderBrowserTabs } = await import('../app/renderer/src/utils/browserTabDrag.mjs');
  const tabs = [{ id: 'p', pinned: true }, { id: 'a', pinned: false }, { id: 'b', pinned: false }];
  assert.equal(reorderBrowserTabs(tabs, 'p', 'b', 'after'), tabs);
  assert.equal(reorderBrowserTabs(tabs, 'b', 'p', 'before'), tabs);
});
