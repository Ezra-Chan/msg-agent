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

const { codexTreeSpawnOptions, killCodexTree } = require('../lib/codex-runtime');

test('POSIX 下 Codex 以独立进程组启动', () => {
  assert.deepEqual(codexTreeSpawnOptions('codex', { cwd: '/tmp' }, 'darwin'), {
    cwd: '/tmp',
    detached: true,
  });
  assert.deepEqual(codexTreeSpawnOptions('codex', { cwd: '/tmp' }, 'win32'), { cwd: '/tmp' });
});

test('POSIX 下按进程组回收 Codex 及其 MCP 子进程', (context) => {
  const calls = [];
  context.mock.method(process, 'kill', (pid, signal) => calls.push([pid, signal]));
  killCodexTree({ pid: 4321, kill() { calls.push(['child']); } }, 'SIGKILL', 'darwin');
  assert.deepEqual(calls, [[-4321, 'SIGKILL']]);
});

test('进程组回收失败时回退到单个子进程', (context) => {
  const calls = [];
  context.mock.method(process, 'kill', () => { throw new Error('gone'); });
  killCodexTree({ pid: 4321, kill(signal) { calls.push(signal); } }, 'SIGKILL', 'darwin');
  assert.deepEqual(calls, ['SIGKILL']);
});
