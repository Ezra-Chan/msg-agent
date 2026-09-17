'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJoyAnywhereBridge } = require('../lib/joyanywhere/bridge');

function runtime() {
  return {
    bridgeAvailable: true,
    components: {},
    config: { exists: true, configured: true },
  };
}

test('桌面全局会话的用户消息和回复同步到 JoyAnywhere', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reports = [];
  const conversation = { id: 'global-1', globalEntry: true, engine: 'codex', messages: [] };
  const bridge = createJoyAnywhereBridge({
    queuePath: path.join(root, 'deliveries.jsonl'),
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: () => conversation,
    listConversations: () => [{ id: conversation.id }],
    saveConversation: () => {},
    resolveWorkdir: () => root,
    transport: {
      async start() {},
      async stop() {},
      async sessionStart() { return { agentId: 'agent-1' }; },
      async connectSession() {},
      async reportMessage(payload) { reports.push(payload); },
    },
  });

  await bridge.start();
  await bridge.syncConversationExchange(conversation.id, {
    source: 'chat',
    user: '桌面端提问',
    assistant: '全局助理回复',
  });
  await bridge.syncConversationExchange(conversation.id, {
    source: 'joyanywhere',
    user: '移动端已存在的提问',
    assistant: '移动端回复',
  });

  assert.deepEqual(reports.map(({ event, role, content }) => ({ event, role, content })), [
    { event: 'UserPromptSubmit', role: 'user', content: '桌面端提问' },
    { event: 'Stop', role: 'assistant', content: '全局助理回复' },
    { event: 'Stop', role: 'assistant', content: '移动端回复' },
  ]);
  await bridge.stop();
});

test('启动时增量回补全局会话缺失记录且跳过移动端原消息', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-backfill-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reports = [];
  const conversation = {
    id: 'global-1',
    globalEntry: true,
    engine: 'codex',
    remoteChannels: {
      joyAnywhere: { sessionId: 'msg-agent:global-1', agentId: 'agent-1', lastSyncedAt: 100 },
    },
    messages: [
      { id: 'user-local', role: 'user', source: 'chat', text: '桌面端遗漏消息', ts: 101 },
      { id: 'agent-local', role: 'agent', assistantKind: 'board_query', text: '桌面端遗漏回复', ts: 102 },
      { id: 'user-mobile', role: 'user', source: 'joyanywhere', text: '移动端已有消息', ts: 103 },
      { id: 'agent-mobile', role: 'agent', assistantKind: 'status', text: '移动端遗漏回复', ts: 104 },
    ],
  };
  const bridge = createJoyAnywhereBridge({
    queuePath: path.join(root, 'deliveries.jsonl'),
    inspectRuntime: runtime,
    getConfig: () => ({ joyAnywhere: { enabled: true } }),
    getConversation: () => conversation,
    listConversations: () => [{ id: conversation.id }],
    globalConversationId: () => conversation.id,
    saveConversation: () => {},
    resolveWorkdir: () => root,
    transport: {
      async start() {},
      async stop() {},
      async connectSession() {},
      async reportMessage(payload) { reports.push(payload); },
    },
  });

  await bridge.start();

  assert.deepEqual(reports.map(({ role, content }) => ({ role, content })), [
    { role: 'user', content: '桌面端遗漏消息' },
    { role: 'assistant', content: '桌面端遗漏回复' },
    { role: 'assistant', content: '移动端遗漏回复' },
  ]);
  assert.equal(conversation.remoteChannels.joyAnywhere.lastSyncedAt, 104);
  await bridge.stop();
});

test('全局轻量回复确认队列并触发移动端同步', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const events = fs.readFileSync('app/renderer/src/utils/useTaskEvents.js', 'utf8');
  assert.match(main, /pendingQueueId: options\.pendingQueueId \|\| null/);
  assert.match(main, /pendingQueueId: extraOpts\.pendingQueueId \|\| options\.pendingQueueId \|\| null/);
  assert.match(main, /syncConversationExchange\(entryConversation\.id/);
  assert.match(events, /if \(d\.pendingQueueId\)[\s\S]*?acknowledgePending\(d\.convId, d\.pendingQueueId\)[\s\S]*?pump\(d\.convId\)/);
});
