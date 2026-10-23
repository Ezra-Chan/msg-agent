'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('会话输入历史按上下方向键逐条切换并恢复草稿', async () => {
  const { navigateMessageHistory, sentMessageHistory } = await import('../app/renderer/src/utils/composerHistory.mjs');
  const history = sentMessageHistory([
    { role: 'agent', text: '回答' },
    { role: 'user', text: '第一条' },
    { role: 'user', text: '第二条' },
  ]);

  let state = navigateMessageHistory(history, -1, '当前草稿', -1);
  assert.deepEqual(state, { index: 0, value: '第二条' });
  state = navigateMessageHistory(history, state.index, '当前草稿', -1);
  assert.deepEqual(state, { index: 1, value: '第一条' });
  state = navigateMessageHistory(history, state.index, '当前草稿', 1);
  assert.deepEqual(state, { index: 0, value: '第二条' });
  state = navigateMessageHistory(history, state.index, '当前草稿', 1);
  assert.deepEqual(state, { index: -1, value: '当前草稿' });
});

test('输入历史上翻不包含纯命令记录', async () => {
  const { sentMessageHistory } = await import('../app/renderer/src/utils/composerHistory.mjs');
  const history = sentMessageHistory([
    { role: 'user', text: '真实需求' },
    { role: 'user', text: '已压缩当前会话上下文', slashCommand: 'compact', commandOnly: true },
    { role: 'user', text: '打开备忘录', slashCommand: 'computer' },
  ]);
  assert.deepEqual(history, ['真实需求', '打开备忘录']);
});
