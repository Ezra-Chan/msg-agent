'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('Agent 打开浏览器时使用独立窗口而不切换主产品页面', () => {
  const source = fs.readFileSync('app/browser/browser-controller.js', 'utf8');
  const openWindowStart = source.indexOf('const openBrowserWindow = async');
  const openWindowEnd = source.indexOf('service.setAgentVisibilityHandler', openWindowStart);
  const openWindowSource = source.slice(openWindowStart, openWindowEnd);

  assert.match(source, /const ensureBrowserWindow = \(\) => \{[\s\S]*?new BrowserWindow\(/);
  assert.match(openWindowSource, /ensureBrowserWindow\(\)[\s\S]*?BROWSER_DISPLAY_MODE\.WINDOW[\s\S]*?service\.setMainWindow\(window\)/);
  assert.doesNotMatch(openWindowSource, /embedBrowser|mainWindow/);
});
