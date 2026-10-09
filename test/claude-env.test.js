'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('node:events');
const { mock } = require('node:test');
const { buildClaudeEnv } = require('../lib/claude');

test('msg-agent 启动 Claude 时关闭其独立桌面通知', () => {
  const env = buildClaudeEnv({ PATH: '/usr/bin' }, 'claude');

  assert.equal(env.CLAUDE_NOTIFIER_DISABLE, '1');
});

test('msg-agent 启动 Claude 时隔离用户和项目 Hooks', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'claude.js'), 'utf8');
  assert.match(source, /args\.push\('--setting-sources', ''\)/);
});

test('Claude 收到网关错误时终止静默重试并保留真实错误', async () => {
  const childProcess = require('child_process');
  const child = new EventEmitter();
  child.stdin = { end() {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { process.nextTick(() => child.emit('close', null)); };
  mock.method(childProcess, 'spawn', () => child);
  delete require.cache[require.resolve('../lib/claude')];
  const { callClaude } = require('../lib/claude');
  let reportError;
  let unsubscribed = false;
  try {
    const pending = callClaude('只回复 OK', {
      timeoutMs: 1000,
      subscribeUpstreamError: (handler) => {
        reportError = handler;
        return () => { unsubscribed = true; };
      },
    });
    reportError(new Error('JoyCode 网关 1032：HTTP调用异常'));
    await assert.rejects(pending, /JoyCode 网关 1032：HTTP调用异常/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(unsubscribed, true);
  } finally {
    mock.restoreAll();
    delete require.cache[require.resolve('../lib/claude')];
  }
});
