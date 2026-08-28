'use strict';

const REASONING_EFFORT = Object.freeze({
 MINIMAL: 'minimal',
 LOW: 'low',
 MEDIUM: 'medium',
 HIGH: 'high',
 XHIGH: 'xhigh',
 MAX: 'max',
});

const ENGINE_REASONING_EFFORTS = Object.freeze({
 claude: Object.freeze([
 REASONING_EFFORT.LOW,
 REASONING_EFFORT.MEDIUM,
 REASONING_EFFORT.HIGH,
 REASONING_EFFORT.XHIGH,
 REASONING_EFFORT.MAX,
 ]),
 codex: Object.freeze([
 REASONING_EFFORT.MINIMAL,
 REASONING_EFFORT.LOW,
 REASONING_EFFORT.MEDIUM,
 REASONING_EFFORT.HIGH,
 REASONING_EFFORT.XHIGH,
 ]),
 deepseek: Object.freeze([]),
});

function normalizeReasoningEffort(engine, effort) {
 if (!effort) return null;
 const value = String(effort).toLowerCase().trim();
 return (ENGINE_REASONING_EFFORTS[engine] || []).includes(value) ? value : null;
}

module.exports = { REASONING_EFFORT, ENGINE_REASONING_EFFORTS, normalizeReasoningEffort };
