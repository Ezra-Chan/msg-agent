'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CONTEXT_MODE,
  PROMPT_POLICY_VERSION,
  resolveContextMode,
  isResumeUnavailableError,
  resolveContextLayers,
} = require('../lib/session-context');

test('根据底层 session 是否可用选择上下文模式', () => {
  assert.equal(resolveContextMode({}), CONTEXT_MODE.BOOTSTRAP);
  assert.equal(resolveContextMode({ previousSessionId: 'old' }), CONTEXT_MODE.REHYDRATE);
  assert.equal(resolveContextMode({ resumeSessionId: 'active', previousSessionId: 'old' }), CONTEXT_MODE.RESUME);
});

test('同一 session 只注入变化的上下文层', () => {
  const previous = {
    policyVersion: PROMPT_POLICY_VERSION,
    projectContextHash: 'project-a',
    globalMemoryHash: 'global-a',
    projectMemoryHash: 'memory-a',
  };
  assert.deepEqual(resolveContextLayers({
    mode: CONTEXT_MODE.RESUME,
    previous,
    policyVersion: PROMPT_POLICY_VERSION,
    projectContextHash: 'project-a',
    globalMemoryHash: 'global-a',
    projectMemoryHash: 'memory-a',
  }), {
    includePolicy: false,
    includeProject: false,
    includeMemory: false,
    includeGlobalMemory: false,
    includeProjectMemory: false,
  });
  assert.deepEqual(resolveContextLayers({
    mode: CONTEXT_MODE.RESUME,
    previous,
    policyVersion: PROMPT_POLICY_VERSION,
    projectContextHash: 'project-a',
    globalMemoryHash: 'global-a',
    projectMemoryHash: 'memory-b',
  }), {
    includePolicy: false,
    includeProject: false,
    includeMemory: true,
    includeGlobalMemory: false,
    includeProjectMemory: true,
  });
});

test('新会话恢复时重新注入完整上下文层', () => {
  assert.deepEqual(resolveContextLayers({
    mode: CONTEXT_MODE.REHYDRATE,
    previous: {},
    policyVersion: PROMPT_POLICY_VERSION,
    projectContextHash: 'project',
    globalMemoryHash: 'global',
    projectMemoryHash: 'memory',
  }), {
    includePolicy: true,
    includeProject: true,
    includeMemory: true,
    includeGlobalMemory: true,
    includeProjectMemory: true,
  });
});

test('只把底层会话不可用错误识别为可重建错误', () => {
  assert.equal(isResumeUnavailableError(new Error('No conversation found with session id abc')), true);
  assert.equal(isResumeUnavailableError(new Error('找不到可续接的会话(可能已过期，或该会话在别的目录建立)')), true);
  assert.equal(isResumeUnavailableError(new Error('thread expired')), true);
  assert.equal(isResumeUnavailableError(new Error('npm test failed')), false);
  assert.equal(isResumeUnavailableError(new Error('aborted')), false);
});
