'use strict';

const REASONING_EFFORT = Object.freeze({
  NONE: 'none',
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  XHIGH: 'xhigh',
  MAX: 'max',
});

const LEGACY_REASONING_EFFORT = Object.freeze({ MINIMAL: 'minimal' });

const ENGINE_REASONING_EFFORTS = Object.freeze({
  claude: Object.freeze([
    REASONING_EFFORT.LOW,
    REASONING_EFFORT.MEDIUM,
    REASONING_EFFORT.HIGH,
    REASONING_EFFORT.XHIGH,
    REASONING_EFFORT.MAX,
  ]),
  codex: Object.freeze([
    REASONING_EFFORT.NONE,
    REASONING_EFFORT.LOW,
    REASONING_EFFORT.MEDIUM,
    REASONING_EFFORT.HIGH,
    REASONING_EFFORT.XHIGH,
    REASONING_EFFORT.MAX,
  ]),
  deepseek: Object.freeze([]),
  joycode: Object.freeze([
    REASONING_EFFORT.NONE,
    REASONING_EFFORT.LOW,
    REASONING_EFFORT.MEDIUM,
    REASONING_EFFORT.HIGH,
    REASONING_EFFORT.XHIGH,
    REASONING_EFFORT.MAX,
  ]),
  codebuddy: Object.freeze([
    REASONING_EFFORT.NONE,
    REASONING_EFFORT.LOW,
    REASONING_EFFORT.MEDIUM,
    REASONING_EFFORT.HIGH,
    REASONING_EFFORT.XHIGH,
    REASONING_EFFORT.MAX,
  ]),
});

function normalizeReasoningEffort(engine, effort) {
  if (!effort) return null;
  const normalized = String(effort).toLowerCase().trim();
  const legacyAware = engine === 'codex' || engine === 'joycode' || engine === 'codebuddy';
  const value = legacyAware && normalized === LEGACY_REASONING_EFFORT.MINIMAL
    ? REASONING_EFFORT.NONE
    : normalized;
  return (ENGINE_REASONING_EFFORTS[engine] || []).includes(value) ? value : null;
}

module.exports = { REASONING_EFFORT, ENGINE_REASONING_EFFORTS, normalizeReasoningEffort };
