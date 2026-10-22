'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const STREAM_ERROR = 'stream disconnected before completion: stream closed before response.completed';
const PROFILE = {
  id: 'codex',
  label: 'Codex',
  defaultTimeoutMs: 60000,
  contextWindow: 272000,
  resolveBin: () => 'codex-test',
  buildEnv: () => ({}),
  buildProvider: () => ({ args: [], env: {} }),
  runtimeArgs: () => [],
  addDirArgs: () => [],
};

function createRunner(context) {
  const child = new EventEmitter();
  child.stdin = { end() {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  context.mock.method(require('node:child_process'), 'spawn', () => child);
  delete require.cache[require.resolve('../lib/codex-exec')];
  context.after(() => { delete require.cache[require.resolve('../lib/codex-exec')]; });
  const { runCodexExec } = require('../lib/codex-exec');
  return {
    child,
    run: (options = {}) => runCodexExec(PROFILE, '检查项目', options),
    emit: (event) => child.stdout.emit('data', `${JSON.stringify(event)}\n`),
  };
}

for (const partialText of ['', '已读取项目配置']) {
  for (const exitCode of [0, 1]) {
    test(`Codex turn.failed 保留断流错误、会话和部分结果（输出=${!!partialText}，退出码=${exitCode}）`, async (context) => {
      const { child, run, emit } = createRunner(context);
      const pending = run();
      emit({ type: 'thread.started', thread_id: 'thread-stream' });
      emit({ type: 'item.started', item: { type: 'command_execution', command: 'git status --short' } });
      if (partialText) emit({ type: 'item.completed', item: { type: 'agent_message', text: partialText } });
      child.stdout.emit('data', JSON.stringify({
        type: 'turn.failed', error: { message: STREAM_ERROR, code: 'stream_error', retryAfterMs: 1 },
      }));
      child.emit('close', exitCode);

      await assert.rejects(pending, (error) => {
        assert.equal(error.message, STREAM_ERROR);
        assert.equal(error.code, 'stream_error');
        assert.equal(error.retryAfterMs, 1);
        assert.equal(error.sessionId, 'thread-stream');
        assert.equal(error.partialResult, partialText);
        assert.equal(error.hadToolActivity, true);
        return true;
      });
    });
  }
}

test('Codex 只有 stderr 断流错误时也不被部分文本掩盖', async (context) => {
  const { child, run, emit } = createRunner(context);
  const pending = run();
  emit({ type: 'thread.started', thread_id: 'thread-stderr' });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: '正在检查' } });
  child.stderr.emit('data', STREAM_ERROR);
  child.emit('close', 1);
  await assert.rejects(pending, (error) => {
    assert.match(error.message, /stream closed before response.completed/);
    assert.equal(error.sessionId, 'thread-stderr');
    assert.equal(error.partialResult, '正在检查');
    return true;
  });
});

test('Codex 内部重连成功后不把先前 error 事件当最终失败', async (context) => {
  const { child, run, emit } = createRunner(context);
  const pending = run();
  emit({ type: 'error', message: STREAM_ERROR });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: '完成' } });
  emit({ type: 'turn.completed' });
  child.emit('close', 0);
  const result = await pending;
  assert.equal(result.isError, false);
  assert.equal(result.result, '完成');
});

test('Codex 未完成时保留独立 error 事件', async (context) => {
  const { child, run, emit } = createRunner(context);
  const pending = run();
  emit({ type: 'error', message: STREAM_ERROR });
  child.emit('close', 1);
  await assert.rejects(pending, { message: STREAM_ERROR });
});

test('Codex 用户停止仍立即退出，不转换为断流重试', async (context) => {
  const { child, run, emit } = createRunner(context);
  const controller = new AbortController();
  const pending = run({ signal: controller.signal });
  emit({ type: 'error', message: STREAM_ERROR });
  controller.abort();
  await assert.rejects(pending, { message: 'aborted' });
  child.emit('close', 1);
});
