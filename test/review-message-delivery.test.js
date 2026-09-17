'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('验收阶段发送的新消息改为排队而不是加入当前批次', async () => {
  const { DELIVERY_MODE, deliveryModeForTaskStage } = await import('../app/renderer/src/constants/deliveryModes.js');
  assert.equal(deliveryModeForTaskStage(DELIVERY_MODE.BATCH, 'reviewing'), DELIVERY_MODE.QUEUE);
  assert.equal(deliveryModeForTaskStage(DELIVERY_MODE.BATCH, 'activity'), DELIVERY_MODE.BATCH);
  assert.equal(deliveryModeForTaskStage(DELIVERY_MODE.SUPPLEMENT, 'reviewing'), DELIVERY_MODE.SUPPLEMENT);
});
