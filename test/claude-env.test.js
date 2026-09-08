'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { buildClaudeEnv } = require('../lib/claude');

test('msg-agent 启动 Claude 时关闭其独立桌面通知', () => {
  const env = buildClaudeEnv({ PATH: '/usr/bin' }, 'claude');

  assert.equal(env.CLAUDE_NOTIFIER_DISABLE, '1');
});

test('msg-agent 启动 Claude 时隔离用户和项目 Hooks', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'claude.js'), 'utf8');
  assert.match(source, /args\.push\('--setting-sources', ''\)/);
});
