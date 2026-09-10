'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DELIVERY_STATUS } = require('../lib/joyanywhere/constants');
const { DeliveryQueue } = require('../lib/joyanywhere/delivery-queue');

test('下行消息持久化、去重并标记中断恢复状态', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-queue-'));
  const queuePath = path.join(root, 'deliveries.jsonl');
  const queue = new DeliveryQueue(queuePath);
  const input = { clientMsgId: 'mobile-1', serverId: 'delivery-1', convId: 'c1', text: '继续' };

  const first = queue.enqueue(input);
  assert.equal(first.duplicate, false);
  assert.equal(first.record.status, DELIVERY_STATUS.PENDING);
  assert.match(fs.readFileSync(queuePath, 'utf8'), /mobile-1/);
  assert.equal(queue.enqueue(input).duplicate, true);

  queue.transition(input.clientMsgId, DELIVERY_STATUS.PROCESSING, { attempts: 1 });
  const recovered = new DeliveryQueue(queuePath);
  assert.equal(recovered.get(input.clientMsgId).status, DELIVERY_STATUS.RECOVERY_REQUIRED);
  assert.equal(recovered.recoveryRequired().length, 1);

  fs.rmSync(root, { recursive: true, force: true });
});
