'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReasoningEffort } = require('../lib/reasoning-effort');

test('按引擎校验推理强度', () => {
  assert.equal(normalizeReasoningEffort('claude', 'MAX'), 'max');
  assert.equal(normalizeReasoningEffort('claude', 'none'), null);
  assert.equal(normalizeReasoningEffort('codex', 'none'), 'none');
  assert.equal(normalizeReasoningEffort('codex', 'minimal'), 'none');
  assert.equal(normalizeReasoningEffort('codex', 'xhigh'), 'xhigh');
  assert.equal(normalizeReasoningEffort('codex', 'max'), 'max');
  assert.equal(normalizeReasoningEffort('deepseek', 'high'), null);
  assert.equal(normalizeReasoningEffort('claude', ''), null);
});
