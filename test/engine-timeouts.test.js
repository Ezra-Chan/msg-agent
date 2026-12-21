'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('../lib/engine-timeouts');

test('各引擎默认空闲超时扩大一倍', () => {
  assert.deepEqual(ENGINE_DEFAULT_TIMEOUT_MS, {
    CLAUDE: 10 * 60 * 1000,
    CODEX: 10 * 60 * 1000,
    DEEPSEEK: 60 * 60 * 1000,
    JOYCODE: 10 * 60 * 1000,
    CODEBUDDY: 10 * 60 * 1000,
  });
});
