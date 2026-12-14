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

test('分发和等待编排不触发完成提示音', async () => {
  for (const status of ['dispatched', 'awaiting_orchestration']) {
    assert.equal(await notifyResult({ status }, '等待项目执行'), false);
  }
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
  assert.equal(shown[0].options.silent, false);
  assert.match(shown[0].options.body, /任务：修复通知/);
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(main, /function notifyTaskResult\(result, message, cfg\) \{[\s\S]*?if \(!cfg\.notify\) return;[\s\S]*?notifyResult\(result, message, \{\s*Notification,\s*sound: cfg\.completionSound !== false,/);
  assert.match(main, /notifyTaskResult\(r, message, loadConfig\(\)\)/);
});

test('普通任务和编排任务都在完成时读取最新提示音配置', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const calls = main.match(/notifyTaskResult\(/g) || [];
  assert.equal(calls.length, 3);
  assert.doesNotMatch(main, /notifyTaskResult\(r, message, cfg\)/);
  assert.match(main, /notifyTaskResult\(r, message, loadConfig\(\)\)/);
  assert.match(main, /\}, taskMessage, loadConfig\(\)\)/);
});

test('编排仅在全部子任务完成后按配置发送完成通知', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');

  assert.match(main, /const finalStatus = result\.status === 'done' \? ORCHESTRATION_DONE_STATUS/);
  assert.match(main, /if \(finalStatus === ORCHESTRATION_DONE_STATUS\) \{[\s\S]*?notifyTaskResult\(\{\s*status: TASK_RESULT_STATUS\.EXECUTED,[\s\S]*?\}, taskMessage, loadConfig\(\)\)/);
});

test('待拍板通知展示问题文本而不是 [object Object]', () => {
  const notification = buildTaskNotification({
    status: 'needs_input',
    questions: [{ text: '要不要开启 volta 的 pnpm 实验特性？', options: [{ label: '先不动' }, { label: '帮我开启' }] }],
    result: '已输出问题',
    decision: { projectId: 'msg-agent' },
  }, '帮我开启');

  assert.equal(notification.title, 'msg-agent · 🙋 需要你拍板');
  assert.equal(notification.message, '任务：帮我开启\n结果：要不要开启 volta 的 pnpm 实验特性？');
  assert.doesNotMatch(notification.message, /object Object/);
});

test('结果或原因为对象时退化为 JSON 文本，不出现 [object Object]', () => {
  const notification = buildTaskNotification({
    status: 'dispatch_error',
    reason: { message: '执行失败' },
    decision: { projectId: 'msg-agent' },
  }, '任务');

  assert.doesNotMatch(notification.message, /object Object/);
  assert.match(notification.message, /执行失败/);
});

test('可单独关闭完成提示音，需拍板通知始终静音', async () => {
  const shown = [];
  class FakeNotification {
    constructor(options) { shown.push(options); }
    show() {}
  }

  await notifyResult({ status: 'executed', result: '完成' }, '任务', { Notification: FakeNotification, sound: false });
  await notifyResult({ status: 'needs_input', questions: ['请选择'] }, '任务', { Notification: FakeNotification, sound: true });
  assert.deepEqual(shown.map((options) => options.silent), [true, true]);
});
