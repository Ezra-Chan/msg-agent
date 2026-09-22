'use strict';

const MULTI_AGENT_MODE = Object.freeze({
  STANDARD: 'standard',
  ULTRA: 'ultra',
});

// codex 与 joycode-cli(codex 分支)都支持 --enable multi_agent
const MULTI_AGENT_ENGINES = Object.freeze(['codex', 'joycode']);

function normalizeMultiAgentMode(engine, mode) {
  if (!MULTI_AGENT_ENGINES.includes(engine)) return null;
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
  MULTI_AGENT_ENGINES,
  normalizeMultiAgentMode,
  codexMultiAgentArgs,
  codexReasoningEffort,
};
