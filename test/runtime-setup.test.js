'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { STARTUP_RUNTIME_IDS } = require('../lib/runtime-setup');

test('启动时只检查基础运行时，不检查 DeepSeek', () => {
  assert.deepEqual(STARTUP_RUNTIME_IDS, ['claude', 'codex']);
});
