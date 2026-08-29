'use strict';

const MULTI_AGENT_MODE = Object.freeze({
  STANDARD: 'standard',
  ULTRA: 'ultra',
});

function normalizeMultiAgentMode(engine, mode) {
  if (engine !== 'codex') return null;
  const normalized = String(mode || '').toLowerCase().trim();
  return Object.values(MULTI_AGENT_MODE).includes(normalized) ? normalized : null;
}

function codexMultiAgentArgs(mode) {
  return mode === MULTI_AGENT_MODE.ULTRA ? ['--enable', 'multi_agent'] : [];
}

function codexReasoningEffort(effort, mode) {
  return mode === MULTI_AGENT_MODE.ULTRA ? MULTI_AGENT_MODE.ULTRA : effort;
}

module.exports = {
  MULTI_AGENT_MODE,
  normalizeMultiAgentMode,
  codexMultiAgentArgs,
  codexReasoningEffort,
};
