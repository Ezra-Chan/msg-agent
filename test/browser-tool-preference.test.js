'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getBrowserMcpPreference } = require('../lib/dispatcher');

test('代码与普通浏览器任务默认使用内置浏览器', () => {
  assert.equal(getBrowserMcpPreference('code', '修复设置页面样式'), 'msg-agent-browser');
  assert.equal(getBrowserMcpPreference('external', '打开网页并截图'), 'msg-agent-browser');
});

test('仅明确指定 Chrome 操作时使用 chrome-devtools', () => {
  assert.equal(getBrowserMcpPreference('code', '请使用 Chrome DevTools MCP 调试设置页面'), 'chrome-devtools');
  assert.equal(getBrowserMcpPreference('external', '用 chrome mcp 打开这个网页'), 'chrome-devtools');
  assert.equal(getBrowserMcpPreference('code', '本次使用 Chrome MCP'), 'chrome-devtools');
  assert.equal(getBrowserMcpPreference('external', '请通过 Chrome 打开网页'), 'chrome-devtools');
  assert.equal(getBrowserMcpPreference('external', '指定 Chrome 调试页面'), 'chrome-devtools');
  assert.equal(getBrowserMcpPreference('code', '调整任务中使用 chrome devtools mcp 的逻辑，用户有要求才去使用 chrome mcp'), 'msg-agent-browser');
  assert.equal(getBrowserMcpPreference('code', '不要使用 Chrome MCP 调试页面'), 'msg-agent-browser');
});

test('Chrome 功能描述不视为工具使用要求', () => {
  assert.equal(getBrowserMcpPreference('code', '修复 Chrome 打开网页崩溃'), 'msg-agent-browser');
  assert.equal(getBrowserMcpPreference('code', '排查 Chrome 浏览器访问网页白屏'), 'msg-agent-browser');
});

test('无浏览器需求时不挂载浏览器 MCP', () => {
  assert.equal(getBrowserMcpPreference('external', '发送一条系统通知'), null);
});
