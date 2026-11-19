'use strict';

const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { getBrowserAccessPreference, getBrowserMcpPreference } = require('../lib/dispatcher');

test('真实网页任务默认走电脑操作（复用已登录浏览器）', () => {
  const options = { computerUseEnabled: true, computerReady: true };
  assert.equal(getBrowserAccessPreference('external', '打开京东商家后台查一下今天的订单', options), 'computer');
  assert.equal(getBrowserAccessPreference('query', '去 https://mjr.jd.com 看下这个页面', options), 'computer');
  assert.equal(getBrowserAccessPreference('external', '在我的浏览器里打开审批单', options), 'computer');
});

test('电脑操作未开启或桥接未就绪时回退内置浏览器', () => {
  assert.equal(getBrowserAccessPreference('external', '打开京东商家后台查订单', {}), 'builtin');
  assert.equal(getBrowserAccessPreference('external', '打开京东商家后台查订单', {
    computerUseEnabled: true,
    computerReady: false,
  }), 'builtin');
});

test('本地开发页面/代码任务仍走内置浏览器', () => {
  const options = { computerUseEnabled: true, computerReady: true };
  assert.equal(getBrowserAccessPreference('code', '修复设置页样式并截图看效果', options), 'builtin');
  assert.equal(getBrowserAccessPreference('code', '打开 http://localhost:5173 验证页面', options), 'builtin');
  assert.equal(getBrowserAccessPreference('external', '打开本地 dev server 的首页', options), 'builtin');
});

test('明确指定 Chrome 时仍用 chrome-devtools', () => {
  const options = { computerUseEnabled: true, computerReady: true };
  assert.equal(getBrowserAccessPreference('external', '请使用 Chrome DevTools MCP 打开这个网页', options), 'chrome');
  assert.equal(getBrowserAccessPreference('code', '本次使用 Chrome MCP 调试', options), 'chrome');
});

test('内置浏览器关闭且无电脑操作时回退 chrome-devtools', () => {
  assert.equal(getBrowserAccessPreference('external', '打开京东商家后台查订单', {
    builtinBrowserEnabled: false,
  }), 'chrome');
});

test('chat 任务提到页面交互时也能拿到浏览器工具，并默认走电脑操作', () => {
  const text = '看下 projectInfoManage 页面，点击【施工派工】时跳转的路由为什么没有带上 /fs-comfort-home-web';
  assert.equal(getBrowserMcpPreference('chat', text), 'msg-agent-browser');
  assert.equal(getBrowserAccessPreference('chat', text, {
    computerUseEnabled: true,
    computerReady: true,
  }), 'computer');
});

test('非浏览器任务不选择访问方式', () => {
  assert.equal(getBrowserAccessPreference('external', '发送一条系统通知', {
    computerUseEnabled: true,
    computerReady: true,
  }), null);
});

test('浏览器任务提示词默认电脑操作，并禁止 webcli 截图识别', () => {
  const source = fs.readFileSync('lib/dispatcher.js', 'utf8');
  assert.match(source, /browserAccess === 'computer'/);
  assert.match(source, /needComputerMcp/);
  assert.match(source, /【浏览器访问】/);
  assert.match(source, /不要用 webcli \/ o2 的截图识别方式浏览网页/);
  assert.match(source, /网页\/浏览器操作不要用 o2 的 webcli 截图识别/);
  assert.match(source, /const BROWSER_TASK_PATTERN = \/[^\n]*后台/);
});
