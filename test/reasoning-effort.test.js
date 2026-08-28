'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReasoningEffort } = require('../lib/reasoning-effort');

test('按引擎校验推理强度', () => {
  assert.equal(normalizeReasoningEffort('claude', 'MAX'), 'max');
  assert.equal(normalizeReasoningEffort('claude', 'minimal'), null);
  assert.equal(normalizeReasoningEffort('codex', 'minimal'), 'minimal');
  assert.equal(normalizeReasoningEffort('codex', 'xhigh'), 'xhigh');
  assert.equal(normalizeReasoningEffort('codex', 'max'), null);
  assert.equal(normalizeReasoningEffort('deepseek', 'high'), null);
  assert.equal(normalizeReasoningEffort('claude', ''), null);
});
