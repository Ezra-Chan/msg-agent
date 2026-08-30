'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CODEX_DISABLE_NOTIFICATIONS_CONFIG, buildCodexRuntimeArgs } = require('../lib/codex-runtime');

test('msg-agent 启动 Codex 时关闭 Codex 自带桌面通知', () => {
  assert.equal(CODEX_DISABLE_NOTIFICATIONS_CONFIG, 'notify=[]');
  assert.deepEqual(buildCodexRuntimeArgs(['exec', '--json']), [
    '-c',
    'notify=[]',
    'exec',
    '--json',
  ]);
});
