'use strict';

const { ENGINE, isCodexProtocolEngine } = require('./engines');

const CONTEXT_MODE = Object.freeze({
  BOOTSTRAP: 'bootstrap',
  RESUME: 'resume',
  REHYDRATE: 'rehydrate',
});

const PROMPT_POLICY_VERSION = '2026-08-31.1';

function resolveContextMode({ resumeSessionId = null, previousSessionId = null } = {}) {
  if (resumeSessionId) return CONTEXT_MODE.RESUME;
  if (previousSessionId) return CONTEXT_MODE.REHYDRATE;
  return CONTEXT_MODE.BOOTSTRAP;
}

function sessionResumeReason(session, options = {}) {
  if (!session || !session.sessionId) return null;
  const engine = options.engine || 'claude';
  if ((session.engine || 'claude') !== engine) return 'engine_changed';
  if (!isCodexProtocolEngine(engine) && engine !== ENGINE.DEEPSEEK) return null;
  if (session.sandbox !== options.sandbox) return 'sandbox_changed';
  if (isCodexProtocolEngine(engine) && session.mcpBridgeVersion !== options.mcpBridgeVersion) return 'mcp_bridge_changed';
  if (session.model === undefined || (session.model || null) !== (options.model || null)) return 'model_changed';
  return null;
}

function canResumeSession(session, options = {}) {
  return !!(session && session.sessionId && !sessionResumeReason(session, options));
}

function isResumeUnavailableError(error) {
  const text = String(error && error.message ? error.message : error || '');
  if (/session|thread|会话|线程/i.test(text) && /occupied|locked|already active|已占用/i.test(text)) return false;
  if (/reasoning_content.{0,100}must be passed back|missing.{0,20}reasoning_content/i.test(text)) return true;
  return /(?:no|missing)\s+(?:session|thread|conversation).{0,20}found|找不到.{0,20}(?:会话|线程|session|thread|conversation)|(?:session|thread|conversation|会话|线程).{0,40}(?:not found|不存在|找不到|invalid|expired|已过期|无法恢复|cannot resume|failed to resume)|(?:resume|续接|恢复).{0,40}(?:failed|失败|invalid|not found|找不到|不存在|expired|已过期)/i.test(text);
}

function resolveContextLayers({
  mode,
  previous = {},
  policyVersion,
  projectContextHash,
  memoryHash,
  globalMemoryHash,
  projectMemoryHash,
}) {
  const includePolicy = mode !== CONTEXT_MODE.RESUME || previous.policyVersion !== policyVersion;
  const splitMemoryLayers = globalMemoryHash !== undefined || projectMemoryHash !== undefined;
  const includeGlobalMemory = splitMemoryLayers
    ? includePolicy || previous.globalMemoryHash !== globalMemoryHash
    : includePolicy || previous.memoryHash !== memoryHash;
  const includeProjectMemory = splitMemoryLayers
    ? includePolicy || previous.projectMemoryHash !== projectMemoryHash
    : includePolicy || previous.memoryHash !== memoryHash;
  return {
    includePolicy,
    includeProject: includePolicy || previous.projectContextHash !== projectContextHash,
    includeMemory: includeGlobalMemory || includeProjectMemory,
    includeGlobalMemory,
    includeProjectMemory,
  };
}

module.exports = {
  CONTEXT_MODE,
  PROMPT_POLICY_VERSION,
  resolveContextMode,
  sessionResumeReason,
  canResumeSession,
  isResumeUnavailableError,
  resolveContextLayers,
};
