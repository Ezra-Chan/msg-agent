'use strict';

const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CONTEXT_MODE,
  PROMPT_POLICY_VERSION,
  resolveContextMode,
  sessionResumeReason,
  canResumeSession,
  isResumeUnavailableError,
  resolveContextLayers,
} = require('../lib/session-context');

test('根据底层 session 是否可用选择上下文模式', () => {
  assert.equal(resolveContextMode({}), CONTEXT_MODE.BOOTSTRAP);
  assert.equal(resolveContextMode({ previousSessionId: 'old' }), CONTEXT_MODE.REHYDRATE);
  assert.equal(resolveContextMode({ resumeSessionId: 'active', previousSessionId: 'old' }), CONTEXT_MODE.RESUME);
});

test('Codex 仅续接同模型会话，旧会话缺少模型信息时重建上下文', () => {
  const options = {
    engine: 'codex',
    sandbox: 'danger-full-access',
    mcpBridgeVersion: 2,
    model: 'GPT-6-Astra-joybuilder',
  };
  const compatible = {
    sessionId: 'session-new',
    engine: 'codex',
    sandbox: 'danger-full-access',
    mcpBridgeVersion: 2,
    model: 'GPT-6-Astra-joybuilder',
  };

  assert.equal(canResumeSession(compatible, options), true);
  assert.equal(sessionResumeReason({ ...compatible, model: 'GPT-5.6-Sol-joybuilder' }, options), 'model_changed');
  assert.equal(sessionResumeReason({ ...compatible, model: undefined }, options), 'model_changed');
  assert.equal(canResumeSession({ ...compatible, model: undefined }, options), false);
});

test('JoyCode 续接校验模型、沙箱和 MCP 版本', () => {
  const options = { engine: 'joycode', sandbox: 'workspace-write', mcpBridgeVersion: 2, model: 'GPT-6 Astra' };
  const session = { ...options, sessionId: 'joycode-session' };
  assert.equal(canResumeSession(session, options), true);
  assert.equal(sessionResumeReason(session, { ...options, model: 'other' }), 'model_changed');
  assert.equal(sessionResumeReason(session, { ...options, sandbox: 'read-only' }), 'sandbox_changed');
  assert.equal(sessionResumeReason(session, { ...options, mcpBridgeVersion: 3 }), 'mcp_bridge_changed');
});

test('DSH 同模型同权限续接原生会话，切换引擎或模型时重建', () => {
  const options = { engine: 'deepseek', model: 'deepseek-test' };
  const session = { sessionId: 'old-session', engine: 'deepseek', model: 'deepseek-test' };
  assert.equal(sessionResumeReason({ ...session, engine: 'codex' }, options), 'engine_changed');
  assert.equal(sessionResumeReason(session, options), null);
  assert.equal(canResumeSession(session, options), true);
  assert.equal(sessionResumeReason(session, { ...options, model: 'other' }), 'model_changed');
  assert.equal(sessionResumeReason(session, { ...options, sandbox: 'read-only' }), 'sandbox_changed');
  assert.equal(resolveContextMode({ resumeSessionId: session.sessionId }), CONTEXT_MODE.RESUME);
});

test('非 DSH 压缩和手动修复入口执行统一 Session 兼容校验', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const compactEntry = source.slice(
    source.indexOf("ipcMain.handle('conv:compact'"),
    source.indexOf("ipcMain.handle('update:check'"),
  );
  const reviewEntry = source.slice(
    source.indexOf("ipcMain.handle('task:runReview'"),
    source.indexOf("ipcMain.handle('task:listRunning'"),
  );

  assert.match(compactEntry, /sessEngine === ENGINE\.DEEPSEEK/);
  assert.match(compactEntry, /String\(selectedEngine\)\.toLowerCase\(\) === ENGINE\.DEEPSEEK/);
  assert.match(compactEntry, /compactDeepSeekConversation\(/);
  assert.ok(
    compactEntry.indexOf('sessEngine === ENGINE.DEEPSEEK')
      < compactEntry.indexOf('sessionResumeReason(session, compactCompatibility)'),
  );
  assert.match(compactEntry, /sessionResumeReason\(session, compactCompatibility\)/);
  assert.match(compactEntry, /请先发送一条消息，系统会根据产品记录重建新会话后再压缩/);
  assert.match(reviewEntry, /canResumeSession\(previousSession, reviewCompatibility\)/);
  assert.match(reviewEntry, /resumeSessionId: resumeReviewSession \? previousSessionId : null/);
  assert.match(reviewEntry, /previousSessionId,/);
  assert.match(reviewEntry, /taskContext,/);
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
  assert.equal(isResumeUnavailableError(new Error('DeepSeek Harness 旧会话无法恢复，请根据对话记录重建上下文')), true);
  assert.equal(isResumeUnavailableError(new Error('The `reasoning_content` in the thinking mode must be passed back to the API.')), true);
  assert.equal(isResumeUnavailableError(new Error('Session is occupied by another process')), false);
  assert.equal(isResumeUnavailableError(new Error('Failed to resume session: locked by another process')), false);
  assert.equal(isResumeUnavailableError(new Error('400: {"code":4014,"message":"客户端请求反序列化失败"}')), false);
  assert.equal(isResumeUnavailableError(new Error('npm test failed')), false);
  assert.equal(isResumeUnavailableError(new Error('aborted')), false);
});
