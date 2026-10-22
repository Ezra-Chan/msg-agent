'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('执行与验收浏览器使用独立服务，不受主产品页签切换影响', () => {
  const source = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const mainSource = fs.readFileSync('app/main.js', 'utf8');
  const openWindowStart = source.indexOf('const openAgentWindow = async');
  const openWindowEnd = source.indexOf('agentService.setAgentVisibilityHandler', openWindowStart);
  const openWindowSource = source.slice(openWindowStart, openWindowEnd);
  const embedStart = source.indexOf('const embedBrowser = async');
  const embedEnd = source.indexOf('userService.setStateListener', embedStart);
  const embedSource = source.slice(embedStart, embedEnd);

  assert.match(source, /const ensureBrowserWindow = \(\) => \{[\s\S]*?new BrowserWindow\(/);
  assert.match(source, /const userService = new BrowserService/);
  assert.match(source, /const agentService = new BrowserService/);
  assert.match(source, /createBrowserBridgeServer\(agentService/);
  assert.match(openWindowSource, /ensureBrowserWindow\(\)[\s\S]*?agentService\.setMainWindow\(window\)/);
  assert.doesNotMatch(openWindowSource, /userService|mainWindow|restoreTabs/);
  assert.match(embedSource, /userService\.setMainWindow\(mainWindow\)/);
  assert.doesNotMatch(embedSource, /agentService|browserWindow/);
  assert.match(mainSource, /processMessage\(executionMessage, \{[\s\S]*?ensureBuiltInBrowser: \(\) => browserController\.openAgentWindow\(\)/);
  assert.equal((mainSource.match(/ensureBuiltInBrowser: \(\) => browserController\.openAgentWindow\(\)/g) || []).length, 3);
});

test('浏览器控制器退出时停止发送已销毁窗口的状态', () => {
  const source = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  assert.match(source, /userService\.setStateListener\(\(state\) => \{\s*if \(destroying\) return;/);
  assert.match(source, /agentService\.setStateListener\(\(state\) => \{\s*if \(destroying\) return;/);
  assert.match(source, /detachedService\.setStateListener\(\(state\) => \{\s*if \(destroying\) return;/);
});

test('最后一个网页页签关闭后收起浏览器并回到会话页签', () => {
  const source = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const adapterSource = fs.readFileSync('app/browser/electron-browser-adapter.js', 'utf8');

  assert.match(source, /const closeBrowserOnLastTab = \(targetService, state\) => \{\s*if \(state\.tabs\.length > 0 \|\| !state\.visible\) return false;/);
  assert.match(source, /targetService === userService\) \{\s*closeUserBrowser\(\);/);
  assert.match(source, /targetService === agentService\) \{\s*closeAgentBrowser\(\);/);
  assert.match(source, /userService\.setStateListener\(\(state\) => \{\s*if \(destroying\) return;\s*if \(closeBrowserOnLastTab\(userService, state\)\) return;/);
  assert.match(source, /agentService\.setStateListener\(\(state\) => \{\s*if \(destroying\) return;\s*if \(closeBrowserOnLastTab\(agentService, state\)\) return;/);
  assert.match(source, /detachedService\.setStateListener\(\(state\) => \{\s*if \(destroying\) return;\s*if \(closeBrowserOnLastTab\(detachedService, state\)\) return;/);
  // 挂载视图时不能再顺手 ensureActiveTab 造空白页，只有主动 show 才补新页签
  assert.match(adapterSource, /attachActiveView\(\) \{\s*\/\/[^\n]*\n\s*const tab = this\.tabs\.get\(this\.activeTabId\);/);
  assert.match(adapterSource, /show\(\) \{[\s\S]*?this\.ensureActiveTab\(\);[\s\S]*?this\.attachActiveView\(\);/);
});
