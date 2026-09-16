'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJoyAnywhereBridge } = require('../lib/joyanywhere/bridge');
const { DELIVERY_STATUS } = require('../lib/joyanywhere/constants');
const { DeliveryQueue } = require('../lib/joyanywhere/delivery-queue');
const { inspectDeliveryRecovery } = require('../lib/joyanywhere/recovery');

function runtime() {
  return {
    bridgeAvailable: true,
    bridgeEntry: '/tmp/joyanywhere.js',
    components: {
      claude: { installed: true, version: '0.1.4', publicEntryAvailable: true },
      codex: { installed: true, version: '0.2.0', publicEntryAvailable: false },
    },
    config: { exists: true, configured: true, server: 'https://joy.example.test' },
  };
}

test('Codex 会话按产品会话映射并同步任务结果', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-bridge-'));
  const calls = [];
  const conversations = new Map([['c1', { id: 'c1', engine: 'codex', messages: [] }]]);
  const transport = {
    async start(entry) { calls.push(['start', entry]); },
    async stop() { calls.push(['stop']); },
    async sessionStart(payload) { calls.push(['sessionStart', payload]); return { agentId: 'agent-1' }; },
    async sessionEnd(payload) { calls.push(['sessionEnd', payload]); },
    async reportMessage(payload) { calls.push(['reportMessage', payload]); },
    async pullMessages() { calls.push(['pullMessages']); return []; },
    async ackMessage() {},
  };
  const bridge = createJoyAnywhereBridge({
    transport,
    queuePath: path.join(root, 'deliveries.jsonl'),
    inspectRuntime: runtime,
    getConfig: () => ({ defaultEngine: 'claude', joyAnywhere: { enabled: true, reportProgress: true } }),
    getConversation: (id) => conversations.get(id),
    listConversations: () => [...conversations.values()].map(({ id }) => ({ id })),
    saveConversation: (conversation) => conversations.set(conversation.id, conversation),
    resolveWorkdir: () => '/tmp/project-a',
  });

  assert.equal((await bridge.start()).state, 'connected');
  assert.equal(calls.some(([name]) => name === 'pullMessages'), false);
  await bridge.handleTaskEvent('task:start', { convId: 'c1', source: 'chat', message: '修复问题' });
  await bridge.handleTaskEvent('task:done', { convId: 'c1', status: 'executed', result: '已经完成' });

  const sessionCall = calls.find(([name]) => name === 'sessionStart');
  assert.equal(sessionCall[1].sessionId, 'msg-agent:c1');
  assert.equal(sessionCall[1].agentType, 'codex');
  assert.equal(conversations.get('c1').remoteChannels.joyAnywhere.agentId, 'agent-1');
  assert.equal(calls.some(([name, payload]) => name === 'reportMessage' && payload.event === 'UserPromptSubmit'), true);
  assert.equal(calls.some(([name, payload]) => name === 'reportMessage' && payload.event === 'Stop' && payload.content === '已经完成'), true);

  await bridge.endConversation('c1');
  assert.equal(calls.some(([name, payload]) => name === 'sessionEnd' && payload.sessionId === 'msg-agent:c1'), true);
  await bridge.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('移动端消息先持久化并 ACK，再交给产品入口处理', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-inbound-'));
  const order = [];
  const conversations = new Map([['c1', { id: 'c1', engine: 'claude', messages: [] }]]);
  const transport = {
    async start() {}, async stop() {},
    async sessionStart() { return { agentId: 'agent-1' }; },
    async sessionEnd() {}, async reportMessage() {}, async pullMessages() { return []; },
    async ackMessage(id, status) { order.push(`ack:${id}:${status}`); },
  };
  const queue = {
    records: new Map(),
    enqueue(record) {
      order.push('persist');
      const saved = { ...record, status: 'pending', attempts: 0 };
      this.records.set(record.clientMsgId, saved);
      return { duplicate: false, record: saved };
    },
    transition(id, status, patch) {
      const record = { ...this.records.get(id), ...patch, status };
      this.records.set(id, record);
      return record;
    },
    pending() { return []; },
    get(id) { return this.records.get(id); },
  };
  const bridge = createJoyAnywhereBridge({
    transport,
    queue,
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: (id) => conversations.get(id),
    listConversations: () => [{ id: 'c1' }],
    saveConversation: (conversation) => conversations.set(conversation.id, conversation),
    deliverMessage: async ({ text, clientMsgId }) => {
      order.push(`deliver:${clientMsgId}:${text}`);
      return { ok: true };
    },
  });

  await bridge.start();
  await bridge.ensureSession('c1');
  await bridge.acceptInbound({ id: 'delivery-1', clientMsgId: 'mobile-1', sessionId: 'msg-agent:c1', text: '继续执行' });
  assert.deepEqual(order, ['persist', 'ack:delivery-1:accepted', 'deliver:mobile-1:继续执行']);

  await bridge.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('重启时只有对应 Agent 终态才能直接补写完成', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-recovery-'));
  const queuePath = path.join(root, 'deliveries.jsonl');
  const existingQueue = new DeliveryQueue(queuePath);
  existingQueue.enqueue({ clientMsgId: 'mobile-1', serverId: 'delivery-1', convId: 'c1', text: '继续' });
  existingQueue.transition('mobile-1', DELIVERY_STATUS.PROCESSING, { attempts: 1 });
  let deliveryCount = 0;
  const conversation = {
    id: 'c1',
    messages: [
      { id: 'user-1', role: 'user', remoteDeliveryId: 'mobile-1' },
      { id: 'agent-1', role: 'agent', requestMessageId: 'user-1', status: 'executed', result: '已完成' },
    ],
  };
  const bridge = createJoyAnywhereBridge({
    queuePath,
    transport: {
      async start() {}, async stop() {}, async sessionStart() { return { agentId: 'agent-1' }; },
      async sessionEnd() {}, async reportMessage() {}, async pullMessages() { return []; }, async ackMessage() {},
    },
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: () => conversation,
    listConversations: () => [],
    inspectDelivery: ({ clientMsgId }) => inspectDeliveryRecovery(conversation, clientMsgId),
    deliverMessage: async () => { deliveryCount += 1; return { ok: true }; },
  });

  await bridge.start();
  assert.equal(deliveryCount, 0);
  assert.equal(new DeliveryQueue(queuePath).get('mobile-1').status, DELIVERY_STATUS.COMPLETED);
  await bridge.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('重启时运行中任务使用原 requestMessageId 和 Agent session 续接', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-resume-'));
  const queuePath = path.join(root, 'deliveries.jsonl');
  const existingQueue = new DeliveryQueue(queuePath);
  existingQueue.enqueue({ clientMsgId: 'mobile-1', serverId: 'delivery-1', convId: 'c1', text: '继续' });
  existingQueue.transition('mobile-1', DELIVERY_STATUS.PROCESSING, { attempts: 1 });
  const conversation = {
    id: 'c1',
    activeTask: { requestMessageId: 'user-1', projectId: 'project-a', sessionId: 'session-1' },
    messages: [
      { id: 'user-1', role: 'user', remoteDeliveryId: 'mobile-1' },
      { id: 'agent-1', role: 'agent', requestMessageId: 'user-1', status: 'running' },
    ],
  };
  const deliveries = [];
  const bridge = createJoyAnywhereBridge({
    queuePath,
    transport: {
      async start() {}, async stop() {}, async sessionStart() { return { agentId: 'agent-1' }; },
      async sessionEnd() {}, async reportMessage() {}, async pullMessages() { return []; }, async ackMessage() {},
    },
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: () => conversation,
    listConversations: () => [],
    inspectDelivery: ({ clientMsgId }) => inspectDeliveryRecovery(conversation, clientMsgId),
    deliverMessage: async (delivery) => { deliveries.push(delivery); return { ok: true }; },
  });

  await bridge.start();
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].recoveryMode, 'resume');
  assert.equal(deliveries[0].requestMessageId, 'user-1');
  assert.equal(new DeliveryQueue(queuePath).get('mobile-1').status, DELIVERY_STATUS.COMPLETED);
  await bridge.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('重启时无 session 的运行中任务保留人工恢复状态', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-manual-'));
  const queuePath = path.join(root, 'deliveries.jsonl');
  const existingQueue = new DeliveryQueue(queuePath);
  existingQueue.enqueue({ clientMsgId: 'mobile-1', serverId: 'delivery-1', convId: 'c1', text: '继续' });
  existingQueue.transition('mobile-1', DELIVERY_STATUS.PROCESSING, { attempts: 1 });
  const conversation = {
    id: 'c1',
    activeTask: { requestMessageId: 'user-1', projectId: 'project-a' },
    messages: [
      { id: 'user-1', role: 'user', remoteDeliveryId: 'mobile-1' },
      { id: 'agent-1', role: 'agent', requestMessageId: 'user-1', status: 'running' },
    ],
  };
  let deliveryCount = 0;
  const bridge = createJoyAnywhereBridge({
    queuePath,
    transport: {
      async start() {}, async stop() {}, async sessionStart() { return { agentId: 'agent-1' }; },
      async sessionEnd() {}, async reportMessage() {}, async pullMessages() { return []; }, async ackMessage() {},
    },
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: () => conversation,
    listConversations: () => [],
    inspectDelivery: ({ clientMsgId }) => inspectDeliveryRecovery(conversation, clientMsgId),
    deliverMessage: async () => { deliveryCount += 1; return { ok: true }; },
  });

  await bridge.start();
  const recovered = new DeliveryQueue(queuePath).get('mobile-1');
  assert.equal(deliveryCount, 0);
  assert.equal(recovered.status, DELIVERY_STATUS.RECOVERY_REQUIRED);
  assert.match(recovered.error, /外部副作用/);
  await bridge.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

test('启动时发布全局入口，并记录移动任务分流后的目标会话', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-global-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const queuePath = path.join(root, 'deliveries.jsonl');
  const queue = new DeliveryQueue(queuePath);
  const conversations = new Map([
    ['global-1', { id: 'global-1', globalEntry: true, engine: 'claude', messages: [] }],
    ['child-1', { id: 'child-1', initialProjectId: 'project-a', engine: 'claude', messages: [] }],
  ]);
  const startedSessions = [];
  const transport = {
    async start() {},
    async stop() {},
    async sessionStart(payload) {
      startedSessions.push(payload.sessionId);
      return { agentId: `agent-${startedSessions.length}` };
    },
    async sessionEnd() {},
    async connectSession() {},
    async reportMessage() {},
    async pullMessages() { return []; },
    async ackMessage() {},
  };
  const bridge = createJoyAnywhereBridge({
    queue,
    transport,
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: (id) => conversations.get(id),
    listConversations: () => [],
    saveConversation: (conversation) => conversations.set(conversation.id, conversation),
    resolveWorkdir: () => '/tmp/project-a',
    globalConversationId: () => 'global-1',
  });

  await bridge.start();
  assert.ok(startedSessions.includes('msg-agent:global-1'));

  queue.enqueue({
    clientMsgId: 'mobile-global-1',
    serverId: 'delivery-global-1',
    convId: 'global-1',
    text: '修复项目问题',
  });
  await bridge.handleTaskEvent('task:start', {
    convId: 'child-1',
    originConvId: 'global-1',
    remoteDeliveryId: 'mobile-global-1',
    source: 'joyanywhere',
  });

  assert.equal(queue.get('mobile-global-1').targetConvId, 'child-1');
  assert.ok(startedSessions.includes('msg-agent:child-1'));
  await bridge.stop();
});
