'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PendingMessageQueue, reconcileQueue } = require('../app/pending-message-queue');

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

test('即时消息在定时等待期间被普通发送占用后不可再次发送', async () => {
  const { findDeliverableImmediateQueueItem, preparePendingQueueItem, setPendingQueueItemSending } = await import('../app/renderer/src/utils/pendingQueue.mjs');
  const immediate = preparePendingQueueItem({ message: '补充说明', deliveryMode: 'supplement' });
  const isImmediate = (mode) => mode === 'supplement';

  assert.equal(findDeliverableImmediateQueueItem([immediate], isImmediate)?.id, immediate.id);
  const sending = setPendingQueueItemSending([immediate], immediate.id, true);
  assert.equal(findDeliverableImmediateQueueItem(sending, isImmediate), null);
});

test('失败的即时消息会阻塞后续即时消息', async () => {
  const { findDeliverableImmediateQueueItem, preparePendingQueueItem } = await import('../app/renderer/src/utils/pendingQueue.mjs');
  const failed = preparePendingQueueItem({ message: '前置说明', deliveryMode: 'supplement', sendError: '发送失败' });
  const next = preparePendingQueueItem({ message: '依赖前置说明', deliveryMode: 'supplement' });

  assert.equal(findDeliverableImmediateQueueItem([failed, next], (mode) => mode === 'supplement'), null);
});

test('任务结束后仅将未尝试发送的即时消息转成普通队列，保留真实错误', async () => {
  const { queueUnsentImmediateItems } = await import('../app/renderer/src/utils/pendingQueue.mjs');
  const items = [
    { id: 'first', deliveryMode: 'supplement', sendError: '旧任务已结束', sending: false },
    { id: 'second', deliveryMode: 'batch', sending: false },
    { id: 'third', deliveryMode: 'supplement', sending: true },
    { id: 'fourth', deliveryMode: 'queue', sendError: '发送失败', sending: false },
    { id: 'fifth', deliveryMode: 'batch', deliveryStarted: true, sending: false },
  ];
  const queued = queueUnsentImmediateItems(items, (mode) => mode === 'supplement' || mode === 'batch', 'queue');
  assert.deepEqual(queued.map((item) => item.id), ['first', 'second', 'third', 'fourth', 'fifth']);
  assert.deepEqual(queued.map((item) => item.deliveryMode), ['supplement', 'queue', 'supplement', 'queue', 'batch']);
  assert.strictEqual(queued[0], items[0]);
  assert.equal(queued[0].sendError, '旧任务已结束');
  assert.notStrictEqual(queued[1], items[1]);
  assert.strictEqual(queued[2], items[2]);
  assert.strictEqual(queued[3], items[3]);
  assert.strictEqual(queued[4], items[4]);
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

test('启动时移除已经持久化的队列消息并保留真正待发送消息', () => {
  const queuedAt = Date.parse('2026-09-16T10:00:00.000Z');
  const queue = {
    conversation: [
      { id: 'queue-confirmed', message: '已确认消息' },
      { id: `queue-${queuedAt}-1`, message: '旧格式已确认消息' },
      { id: `queue-${queuedAt + 2000}-2`, message: '相同文本' },
      { id: 'queue-pending', message: '真正待发送消息' },
    ],
  };
  const conversation = {
    messages: [
      { role: 'user', text: '已确认消息', pendingQueueId: 'queue-confirmed', ts: '2026-09-16T10:00:01.000Z' },
      { role: 'user', text: '旧格式已确认消息', ts: '2026-09-16T10:00:01.000Z' },
      { role: 'user', text: '相同文本', ts: '2026-09-16T10:00:01.000Z' },
    ],
  };

  const reconciled = reconcileQueue(queue, () => conversation);

  assert.deepEqual(reconciled.conversation.map((item) => item.id), [
    `queue-${queuedAt + 2000}-2`,
    'queue-pending',
  ]);
});

test('渲染层按唯一队列标识确认消息，同步回复也会继续发送下一条', () => {
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(store, /setPendingQueueItemSending\(current\.queueByConv\[convId\] \|\| \[\], item\.id, true\)/);
  assert.match(store, /acknowledgePending: \(convId, itemId = null\)/);
  assert.match(store, /pendingQueueId: item\.id/);
  assert.match(store, /\.then\(async \(result\) => \{[\s\S]*?acknowledgePending\(convId, item\.id\)[\s\S]*?pump\(convId\)/);
  assert.match(events, /const sourceConvId = d\.originConvId \|\| d\.convId/);
  assert.match(events, /if \(d\.pendingQueueId\) s\(\)\.acknowledgePending\(sourceConvId, d\.pendingQueueId\)/);
  assert.match(chat, /hasPendingQueueItemDeliveryStarted\(item\)/);
});
