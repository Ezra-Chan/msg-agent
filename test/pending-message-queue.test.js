'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PendingMessageQueue } = require('../app/pending-message-queue');

test('待执行消息队列原子持久化并在重启后恢复为可发送状态', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-pending-queue-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const queue = new PendingMessageQueue(path.join(directory, 'queue.json'));

  queue.save({
    conversation: [{ id: 'queue-1', message: '继续处理', attachments: [{ path: '/tmp/demo.txt' }], sending: true }],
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

test('渲染层在 task:start 确认前不会提前移除持久化队首', () => {
  const store = fs.readFileSync('app/renderer/src/store.js', 'utf8');
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  assert.match(store, /entry\.id === item\.id \? \{ \.\.\.entry, sending: true \}/);
  assert.match(store, /acknowledgePending: \(convId\)/);
  assert.match(events, /acknowledgePending\(d\.convId\)/);
});
