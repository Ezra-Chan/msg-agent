'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');

function loadDispatcher(callClaude) {
  mock.method(require('../app/config'), 'loadConfig', () => ({ headroom: { enabled: false } }));
  mock.method(require('../lib/claude'), 'callClaude', callClaude);
  delete require.cache[require.resolve('../lib/dispatcher')];
  return require('../lib/dispatcher');
}

test.afterEach(() => {
  mock.restoreAll();
  delete require.cache[require.resolve('../lib/dispatcher')];
});

test('Claude 临时请求失败后续接原会话，不重复首次任务', async () => {
  const calls = [];
  const events = [];
  const { callEngine } = loadDispatcher(async (prompt, options) => {
    calls.push({ prompt, resumeSessionId: options.resumeSessionId });
    if (calls.length === 1) {
      options.onEvent?.({ type: 'assistant', session_id: 'claude-session', message: { content: [] } });
      const error = new Error('API Error: 502 fetch failed');
      error.retryAfterMs = 1;
      throw error;
    }
    return { result: '完成', isError: false, sessionId: 'claude-session' };
  });

  const result = await callEngine('claude', '检查版本', { onEvent: (event) => events.push(event) });

  assert.equal(result.result, '完成');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].prompt, '检查版本');
  assert.equal(calls[1].resumeSessionId, 'claude-session');
  assert.match(calls[1].prompt, /不要重复已经完成的操作/);
  assert.equal(events.find((event) => event.subtype === 'status')?.session_id, 'claude-session');
});

test('Claude 结果事件中的 502 错误也自动重试', async () => {
  let calls = 0;
  const { callEngine } = loadDispatcher(async () => {
    calls += 1;
    return calls === 1
      ? { result: 'API Error: 502 fetch failed', isError: true }
      : { result: '2.4.0', isError: false };
  });

  const result = await callEngine('claude', '现在版本号多少');

  assert.equal(result.result, '2.4.0');
  assert.equal(calls, 2);
});

test('已产生工具活动但无可续接会话时不重新执行任务', async () => {
  let calls = 0;
  const { callEngine } = loadDispatcher(async (_prompt, options) => {
    calls += 1;
    options.onEvent?.({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } });
    throw new Error('API Error: 502 fetch failed');
  });

  await assert.rejects(callEngine('claude', '修改代码'), /502 fetch failed/);
  assert.equal(calls, 1);
});

test('Claude 非临时错误不重试', async () => {
  let calls = 0;
  const { callEngine } = loadDispatcher(async () => {
    calls += 1;
    return { result: 'API Error: 401 unauthorized', isError: true };
  });

  const result = await callEngine('claude', '检查配置');

  assert.equal(result.isError, true);
  assert.equal(calls, 1);
});
