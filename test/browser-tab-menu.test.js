'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('网页页签右键菜单使用 Electron 原生菜单避免被页面遮挡', () => {
  const tabs = fs.readFileSync('app/renderer/src/components/WorkspaceTabs.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const controller = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const menuStart = controller.indexOf('ipcMain.handle(TAB_MENU_CHANNEL');
  const menuEnd = controller.indexOf('for (const [channel, method]', menuStart);
  const tabMenu = controller.slice(menuStart, menuEnd);

  assert.doesNotMatch(tabs, /Dropdown|trigger=\{\['contextMenu'\]\}/);
  assert.match(tabs, /onContextMenu=.*showTabMenu/);
  assert.match(preload, /showTabMenu: \(payload\) => ipcRenderer\.invoke\('browser:showTabMenu', payload\)/);
  assert.match(controller, /TAB_MENU_CHANNEL = 'browser:showTabMenu'/);
  assert.match(tabMenu, /Menu\.buildFromTemplate\(template\)\.popup/);
  assert.match(tabMenu, /targetService\.reload\(tabId\)/);
});
