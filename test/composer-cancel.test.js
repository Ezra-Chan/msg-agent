'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

async function createHarness(context) {
  const previousWindow = global.window;
  const savedQueues = [];
  global.window = {
    agent: {
      savePendingQueue: (queue) => {
        savedQueues.push(structuredClone(queue));
        return { ok: true };
      },
      steerMessage: async () => ({ ok: true }),
    },
    __msgAgentEditorContexts: {},
  };
  const { useStore } = await import('../app/renderer/src/store.js');
  const previousState = useStore.getState();
  const pumps = [];
  useStore.setState({
    ...useStore.getInitialState(),
    currentConvId: 'conversation',
    pump: (convId) => pumps.push(['queue', convId]),
    pumpSteer: (convId) => pumps.push(['immediate', convId]),
  }, true);
  context.after(() => {
    useStore.setState(previousState, true);
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
  });
  return { useStore, savedQueues, pumps };
}

test('取消排队消息完整恢复文字、附件与原始代码选区并聚焦输入框', async (context) => {
  const { useStore, savedQueues, pumps } = await createHarness(context);
  const attachment = { name: '设计.png', path: '/tmp/design.png', type: 'image/png', size: 128 };
  const editorContext = { path: 'src/page.jsx', startLine: 4, endLine: 6, selectedText: 'const selected = true;\n' };
  const item = { id: 'cancelled', message: '修改这段代码\n保留格式', attachments: [attachment], editorContext };
  useStore.getState().enqueue('conversation', item);
  window.__msgAgentEditorContexts.conversation = { path: 'src/other.jsx', selectedText: '新的选区' };

  assert.equal(useStore.getState().dequeue('conversation', item.id), true);

  const state = useStore.getState();
  assert.equal(state.queueByConv.conversation, undefined);
  assert.equal(state.draftByConv.conversation, item.message);
  assert.deepEqual(state.pendingAttachmentsByConv.conversation, [attachment]);
  assert.deepEqual(state.pendingEditorContextByConv.conversation, editorContext);
  assert.equal(window.__msgAgentEditorContexts.conversation.path, 'src/other.jsx');
  assert.deepEqual(state.focusRequest, { target: 'composer', seq: 1 });
  assert.equal(state.sendTick, 0);
  assert.deepEqual(savedQueues.at(-1), {});
  assert.deepEqual(pumps, [['immediate', 'conversation'], ['queue', 'conversation']]);
  assert.deepEqual(item.attachments, [attachment]);
});

test('回填保留已输入的草稿和附件并按路径去重', async (context) => {
  const { useStore } = await createHarness(context);
  const existing = { path: '/tmp/new.txt', name: '新附件.txt' };
  const repeated = { path: '/tmp/shared.txt', name: '共同附件.txt' };
  const restored = { path: '/tmp/old.png', name: '旧附件.png' };
  const editorContext = { path: 'existing.js', selectedText: '保留的代码' };
  useStore.getState().setInputValue('  新写的草稿\n');
  useStore.getState().setPendingAttachments('conversation', [existing, repeated]);
  useStore.getState().setPendingEditorContext('conversation', editorContext);
  useStore.getState().enqueue('conversation', {
    id: 'cancelled', message: '撤回内容', attachments: [repeated, restored, restored],
  });

  useStore.getState().dequeue('conversation', 'cancelled');

  const state = useStore.getState();
  assert.equal(state.draftByConv.conversation, '撤回内容\n\n  新写的草稿\n');
  assert.deepEqual(state.pendingAttachmentsByConv.conversation, [existing, repeated, restored]);
  assert.deepEqual(state.pendingEditorContextByConv.conversation, editorContext);
});

test('按消息标识取消，重复点击不会误取消队列里下一条消息', async (context) => {
  const { useStore, pumps } = await createHarness(context);
  useStore.getState().enqueue('conversation', { id: 'first', message: '第一条' });
  useStore.getState().enqueue('conversation', { id: 'second', message: '第二条' });

  assert.equal(useStore.getState().dequeue('conversation', 'first'), true);
  const restored = useStore.getState();
  assert.equal(restored.dequeue('conversation', 'first'), false);
  assert.equal(restored.dequeue('conversation', 'missing'), false);
  assert.strictEqual(useStore.getState(), restored);
  assert.deepEqual(restored.queueByConv.conversation.map((item) => item.id), ['second']);
  assert.equal(pumps.length, 2);
});

test('已经开始投递的消息不能取消或重复回填', async (context) => {
  const { useStore, pumps } = await createHarness(context);
  useStore.getState().enqueue('conversation', { id: 'sending', message: '正在发送', sending: true });
  useStore.getState().enqueue('conversation', { id: 'started', message: '等待结果', deliveryStarted: true });
  const previousState = useStore.getState();

  assert.equal(previousState.dequeue('conversation', 'sending'), false);
  assert.equal(previousState.dequeue('conversation', 'started'), false);
  assert.strictEqual(useStore.getState(), previousState);
  assert.deepEqual(pumps, []);
});

test('取消其他会话的消息不会覆盖当前输入或抢焦点，切换后仍保留代码快照', async (context) => {
  const { useStore } = await createHarness(context);
  useStore.getState().setInputValue('当前会话草稿');
  const editorContext = { path: 'other.js', startLine: 1, endLine: 1, selectedText: '旧代码' };
  useStore.getState().enqueue('other', { id: 'cancelled', message: '其他会话内容', editorContext });

  useStore.getState().dequeue('other', 'cancelled');

  assert.equal(useStore.getState().getInputValue(), '当前会话草稿');
  assert.deepEqual(useStore.getState().focusRequest, { target: null, seq: 0 });
  useStore.setState({ currentConvId: 'other' });
  assert.equal(useStore.getState().getInputValue(), '其他会话内容');
  assert.deepEqual(useStore.getState().pendingEditorContextByConv.other, editorContext);
});

test('仅附件消息也能取消并恢复附件', async (context) => {
  const { useStore } = await createHarness(context);
  const attachments = [{ path: '/tmp/design.png', name: '设计.png' }];
  useStore.getState().enqueue('conversation', { id: 'attachment', message: '', attachments });

  assert.equal(useStore.getState().dequeue('conversation', 'attachment'), true);
  assert.equal(useStore.getState().getInputValue(), '');
  assert.deepEqual(useStore.getState().pendingAttachmentsByConv.conversation, attachments);
});

test('普通发送和即时追加都使用回填的代码快照，而不是已变化的编辑器选区', async (context) => {
  const { useStore } = await createHarness(context);
  const { DELIVERY_MODE } = await import('../app/renderer/src/constants/deliveryModes.js');
  const editorContext = { path: 'original.js', startLine: 2, endLine: 3, selectedText: '原始代码' };
  window.__msgAgentEditorContexts.conversation = { path: 'new.js', selectedText: '新代码' };
  for (const mode of [DELIVERY_MODE.QUEUE, DELIVERY_MODE.SUPPLEMENT, DELIVERY_MODE.BATCH]) {
    useStore.setState({ runningByConv: { conversation: 'running-task' } });
    useStore.getState().enqueue('conversation', { id: 'cancelled', message: '修改代码', editorContext });
    useStore.getState().dequeue('conversation', 'cancelled');
    const restored = useStore.getState();
    await restored.submitMessage('conversation', restored.getInputValue(), [], false, null, mode, restored.pendingEditorContextByConv.conversation);
    restored.setPendingEditorContext('conversation', null);

    const queued = useStore.getState().queueByConv.conversation.at(-1);
    assert.deepEqual(queued.editorContext, editorContext);
    assert.equal(useStore.getState().pendingEditorContextByConv.conversation, undefined);
    if (mode !== DELIVERY_MODE.QUEUE) assert.equal(queued.deliveryMode, mode);
    useStore.getState().clearQueue('conversation');
    useStore.getState().setInputValue('');
  }
});

test('聊天输入框展示恢复选区，发送时携带快照并在入队后清理', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(chat, /editorContext = pendingEditorContext \|\| liveEditorContext/);
  assert.match(chat, /onCancel=\{\(\) => dequeue\(currentConvId, item\.id\)\}/);
  assert.match(chat, /submitMessage\(cid, msg, atts, effectiveOrchestrate, null, deliveryMode, editorContext(?:, \{[^}]*\})?\);\s*setPendingEditorContext\(currentConvId, null\)/);
});
