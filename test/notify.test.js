'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { notifyResult, NOTIFIABLE_TASK_STATUSES } = require('../lib/notify');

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
