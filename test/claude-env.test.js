'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildClaudeEnv } = require('../lib/claude');

test('msg-agent 启动 Claude 时关闭其独立桌面通知', () => {
  const env = buildClaudeEnv({ PATH: '/usr/bin' }, 'claude');

  assert.equal(env.CLAUDE_NOTIFIER_DISABLE, '1');
});
