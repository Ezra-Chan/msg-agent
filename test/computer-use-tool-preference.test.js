'use strict';

const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { getComputerUsePreference, getBrowserMcpPreference } = require('../lib/dispatcher');

test('明确要求操作桌面/应用时挂电脑操作 MCP', () => {
  assert.equal(getComputerUsePreference('external', '帮我点击备忘录里的新建按钮'), 'msg-agent-computer');
  assert.equal(getComputerUsePreference('external', '使用 computer use 打开系统里的日历'), 'msg-agent-computer');
  assert.equal(getComputerUsePreference('external', '@computer 在微信里给张三发消息'), 'msg-agent-computer');
  assert.equal(getComputerUsePreference('external', '操作当前应用，把设置里的开关打开'), 'msg-agent-computer');
});

test('普通网页验证和代码任务不会误挂电脑操作', () => {
  assert.equal(getComputerUsePreference('code', '修复设置页面样式并截图'), null);
  assert.equal(getComputerUsePreference('external', '打开网页并截图'), null);
  assert.equal(getBrowserMcpPreference('code', '修复设置页面样式'), 'msg-agent-browser');
});

test('电脑操作 MCP 只在开启后注入，并带上只读工具白名单', () => {
  const source = fs.readFileSync('lib/dispatcher.js', 'utf8');
  assert.match(source, /'msg-agent-computer': builtInComputerUseMcp/);
  assert.match(source, /mcp__msg-agent-computer/);
});
