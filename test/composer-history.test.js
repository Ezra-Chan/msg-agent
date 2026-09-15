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
