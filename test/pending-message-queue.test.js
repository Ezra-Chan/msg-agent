'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PendingMessageQueue } = require('../app/pending-message-queue');

test('排队项始终具有唯一标识且发送状态在重试期间保持稳定', async () => {
  const { hasPendingQueueItemDeliveryStarted, preparePendingQueueItem, setPendingQueueItemSending } = await import('../app/renderer/src/utils/pendingQueue.mjs');
  const first = preparePendingQueueItem({ message: '第一条' });
  const second = preparePendingQueueItem({ message: '第二条' });

  assert.notEqual(first.id, second.id);
  const sending = setPendingQueueItemSending([first, second], first.id, true);
  const retrying = setPendingQueueItemSending(sending, first.id, false);
  assert.deepEqual(sending.map((item) => item.sending), [true, false]);
  assert.deepEqual(retrying.map((item) => item.sending), [false, false]);
  assert.equal(hasPendingQueueItemDeliveryStarted(retrying[0]), true);
  assert.equal(hasPendingQueueItemDeliveryStarted(retrying[1]), false);
});

test('待执行消息队列原子持久化并在重启后恢复为可发送状态', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pending-queue-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const queue = new PendingMessageQueue(path.join(directory, 'queue.json'));

  queue.save({
    conversation: [{ id: 'queue-1', message: '继续处理', attachments: [{ path: '/tmp/demo.txt' }], sending: true, deliveryStarted: true }],
  });

  assert.deepEqual(queue.load(), {
    conversation: [{ id: 'queue-1', message: '继续处理', attachments: [{ path: '/tmp/demo.txt' }], sending: false }],
  });
  assert.equal(fs.existsSync(path.join(directory, 'queue.json.tmp')), false);
});

test('损坏的队列文件不会阻止应用启动', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pending-queue-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'queue.json');
  fs.writeFileSync(file, '{broken');
  assert.deepEqual(new PendingMessageQueue(file).load(), {});
});

test('恢复旧队列时会补齐并修复重复标识', () => {
  const { normalizeQueue } = require('../app/pending-message-queue');
  const normalized = normalizeQueue({
    conversation: [
      { message: '第一条' },
      { id: 'duplicate', message: '第二条', sending: true },
      { id: 'duplicate', message: '第三条', sending: true },
    ],
  });

  assert.equal(new Set(normalized.conversation.map((item) => item.id)).size, 3);
  assert.deepEqual(normalized.conversation.map((item) => item.sending), [false, false, false]);
});

test('渲染层在 task:start 确认前不会提前移除持久化队首', () => {
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(store, /setPendingQueueItemSending\(current\.queueByConv\[convId\] \|\| \[\], item\.id, true\)/);
  assert.match(store, /acknowledgePending: \(convId\)/);
  assert.match(events, /const sourceConvId = d\.originConvId \|\| d\.convId/);
  assert.match(events, /acknowledgePending\(sourceConvId\)/);
  assert.match(chat, /hasPendingQueueItemDeliveryStarted\(item\)/);
});
