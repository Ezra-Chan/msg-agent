'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { notifyResult, buildTaskNotification, NOTIFIABLE_TASK_STATUSES } = require('../lib/notify');

test('仅任务完成、失败或需要拍板时发送通知', () => {
  assert.deepEqual([...NOTIFIABLE_TASK_STATUSES].sort(), [
    'dispatch_error',
    'executed',
    'needs_input',
    'route_error',
  ]);
});

test('项目路由成功后不发送通知', async () => {
  const sent = await notifyResult({
    status: 'routed_only',
    decision: { projectId: 'msg-agent' },
  }, '检查项目路由');

  assert.equal(sent, false);
});

test('非终态结果不构造通知', () => {
  assert.equal(buildTaskNotification({ status: 'routed_only' }, '检查项目路由'), null);
});

test('任务通知只展示项目、任务内容和结果', () => {
  const notification = buildTaskNotification({
    status: 'executed',
    result: '已完成修复并通过测试',
    decision: { projectId: 'msg-agent' },
  }, '修复完工通知内容');

  assert.deepEqual(notification, {
    title: 'msg-agent · ✅ 已完成',
    subtitle: '项目：msg-agent',
    message: '任务：修复完工通知内容\n结果：已完成修复并通过测试',
    openFile: null,
  });
  assert.doesNotMatch(JSON.stringify(notification), /claude|codex/i);
});

test('应用内任务通知优先使用 Electron Notification', async () => {
  const shown = [];
  class FakeNotification {
    static isSupported() { return true; }
    constructor(options) {
      this.options = options;
      this.listeners = {};
      shown.push(this);
    }
    on(event, listener) { this.listeners[event] = listener; }
    show() { this.shown = true; }
  }

  const sent = await notifyResult({
    status: 'executed',
    result: '已完成',
    decision: { projectId: 'msg-agent' },
  }, '修复通知', { Notification: FakeNotification, onClick: () => {} });

  assert.equal(sent, true);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].shown, true);
  assert.equal(shown[0].options.title, 'msg-agent · ✅ 已完成');
  assert.match(shown[0].options.body, /任务：修复通知/);
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(main, /notifyResult\(r, message, \{[\s\S]*?Notification,/);
});
