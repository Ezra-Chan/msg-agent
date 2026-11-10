'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function createHarness(context) {
  const previousWindow = global.window;
  global.window = {
    agent: { getConversation: async (id) => ({ id, messages: [] }) },
  };
  const { useStore } = await import('../app/renderer/src/store.js');
  const previousState = useStore.getState();
  useStore.setState({
    ...useStore.getInitialState(),
    currentConvId: 'previous',
    currentConv: { id: 'previous', messages: [] },
    draftByConv: { previous: '原会话草稿', selected: '目标会话草稿' },
  }, true);
  context.after(() => {
    useStore.setState(previousState, true);
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
  });
  return useStore;
}

test('点击会话在加载完成后请求聚焦输入框，保留各会话草稿', async (context) => {
  const useStore = await createHarness(context);
  let resolveConversation;
  window.agent.getConversation = () => new Promise((resolve) => { resolveConversation = resolve; });
  const opening = useStore.getState().openConv('selected');

  assert.equal(useStore.getState().currentConvId, 'previous');
  assert.deepEqual(useStore.getState().focusRequest, { target: null, seq: 0 });

  resolveConversation({ id: 'selected', messages: [] });
  await opening;

  const state = useStore.getState();
  assert.equal(state.currentConvId, 'selected');
  assert.equal(state.currentConv.id, 'selected');
  assert.deepEqual(state.focusRequest, { target: 'composer', seq: 1 });
  assert.deepEqual(state.draftByConv, { previous: '原会话草稿', selected: '目标会话草稿' });
  assert.equal(state.getInputValue(), '目标会话草稿');
});

test('重复点击当前会话也发出新的聚焦请求', async (context) => {
  const useStore = await createHarness(context);
  await useStore.getState().openConv('selected');
  const firstRequest = useStore.getState().focusRequest;

  await useStore.getState().openConv('selected');

  assert.deepEqual(useStore.getState().focusRequest, { target: 'composer', seq: firstRequest.seq + 1 });
  assert.notEqual(useStore.getState().focusRequest, firstRequest);
});

test('会话不存在时不切换会话、不抢走原焦点', async (context) => {
  const useStore = await createHarness(context);
  window.agent.getConversation = async () => null;
  useStore.getState().requestFocus('search');
  const previousRequest = useStore.getState().focusRequest;

  await useStore.getState().openConv('missing');

  assert.equal(useStore.getState().currentConvId, 'previous');
  assert.equal(useStore.getState().focusRequest, previousRequest);
});

test('会话加载失败时不切换会话、不触发聚焦', async (context) => {
  const useStore = await createHarness(context);
  window.agent.getConversation = async () => { throw new Error('读取失败'); };

  await assert.rejects(useStore.getState().openConv('selected'), /读取失败/);

  assert.equal(useStore.getState().currentConvId, 'previous');
  assert.deepEqual(useStore.getState().focusRequest, { target: null, seq: 0 });
});
