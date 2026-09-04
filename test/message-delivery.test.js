'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DELIVERY_MODE,
  buildBatchTaskList,
  buildImmediateMessage,
  normalizeDeliveryMode,
} = require('../lib/message-delivery');

test('旧 steer 模式兼容为补充当前任务', () => {
  assert.equal(normalizeDeliveryMode('steer'), DELIVERY_MODE.SUPPLEMENT);
  assert.equal(normalizeDeliveryMode('unknown'), DELIVERY_MODE.QUEUE);
});

test('补充消息明确合并当前目标', () => {
  const prompt = buildImmediateMessage({
    deliveryMode: DELIVERY_MODE.SUPPLEMENT,
    message: '按钮颜色改浅一点',
  });

  assert.match(prompt, /补充当前任务/);
  assert.match(prompt, /不要把它当成新的独立任务/);
  assert.match(prompt, /按钮颜色改浅一点/);
});

test('批次消息累计全部独立任务且去重', () => {
  const activeTask = {
    originalRequest: '修复登录问题',
    requests: [
      { kind: 'request', text: '修复当前运行中的筛选问题' },
      { kind: DELIVERY_MODE.BATCH, text: '增加导出功能' },
      { kind: DELIVERY_MODE.SUPPLEMENT, text: '登录按钮改成蓝色' },
      { kind: DELIVERY_MODE.BATCH, text: '增加导出功能' },
    ],
  };

  assert.deepEqual(buildBatchTaskList(activeTask, '优化搜索速度'), [
    '修复登录问题',
    '修复当前运行中的筛选问题',
    '增加导出功能',
    '优化搜索速度',
  ]);

  const prompt = buildImmediateMessage({
    deliveryMode: DELIVERY_MODE.BATCH,
    message: '优化搜索速度',
    activeTask,
  });
  assert.match(prompt, /不是对已有任务的替换或转向/);
  assert.match(prompt, /不得只完成最后收到的一项/);
  assert.match(prompt, /1\. 修复登录问题/);
  assert.match(prompt, /2\. 修复当前运行中的筛选问题/);
  assert.match(prompt, /3\. 增加导出功能/);
  assert.match(prompt, /4\. 优化搜索速度/);
  assert.doesNotMatch(prompt, /登录按钮改成蓝色/);
});
