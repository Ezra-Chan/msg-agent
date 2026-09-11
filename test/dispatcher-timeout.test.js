'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatch, DISPATCH_TIMEOUT_MS, resolveEngineIdleTimeout } = require('../lib/dispatcher');

function waitForAbort(onSignal) {
  return (_decision, options) => new Promise((resolve, reject) => {
    onSignal(options.signal);
    if (options.signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

test('dispatch 默认时间限制扩大一倍', () => {
  assert.deepEqual(DISPATCH_TIMEOUT_MS, {
    READ_IDLE: 16 * 60 * 1000,
    WRITE_IDLE: 20 * 60 * 1000,
    READ_HARD_CAP: 2 * 60 * 60 * 1000,
    WRITE_HARD_CAP: 4 * 60 * 60 * 1000,
    REVIEW_ENGINE_IDLE: 3 * 60 * 1000,
    READ_ENGINE_IDLE: 6 * 60 * 1000,
    WRITE_ENGINE_IDLE: 10 * 60 * 1000,
    SCAFFOLD_ENGINE_IDLE: 20 * 60 * 1000,
  });
  assert.equal(resolveEngineIdleTimeout({ taskType: 'review' }), 3 * 60 * 1000);
  assert.equal(resolveEngineIdleTimeout({ isReadonly: true }), 6 * 60 * 1000);
  assert.equal(resolveEngineIdleTimeout({}), 10 * 60 * 1000);
  assert.equal(resolveEngineIdleTimeout({ scaffold: true }), 20 * 60 * 1000);
  assert.equal(resolveEngineIdleTimeout({ timeoutMs: 1234, scaffold: true }), 1234);
});

test('dispatch 达到硬上限时中断底层 Agent', async () => {
  let receivedSignal = null;

  await assert.rejects(
    dispatch(
      { isWrite: true },
      { idleTimeoutMs: 1000, overallTimeoutMs: 20 },
      waitForAbort((signal) => { receivedSignal = signal; }),
    ),
    /dispatch 达硬上限/,
  );

  assert.equal(receivedSignal.aborted, true);
});

test('dispatch 空闲超时时中断底层 Agent', async () => {
  let receivedSignal = null;

  await assert.rejects(
    dispatch(
      { isWrite: true },
      { idleTimeoutMs: 20, overallTimeoutMs: 1000 },
      waitForAbort((signal) => { receivedSignal = signal; }),
    ),
    /dispatch 空闲超时/,
  );

  assert.equal(receivedSignal.aborted, true);
});

test('dispatch 继续转发调用方的主动停止信号', async () => {
  const controller = new AbortController();
  let receivedSignal = null;
  const result = dispatch(
    { isWrite: true },
    { signal: controller.signal },
    waitForAbort((signal) => { receivedSignal = signal; }),
  );

  controller.abort();
  await assert.rejects(result, /aborted/);
  assert.equal(receivedSignal.aborted, true);
});
