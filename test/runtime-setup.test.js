'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  codexInstallCommand,
  checkRuntimes,
} = require('../lib/runtime-setup');

test('未指定引擎时不主动检查或提示安装运行时', async () => {
  assert.deepEqual(await checkRuntimes(), { ok: true, runtimes: [], missing: [] });
});

test('macOS 使用 Codex 官方安装脚本', () => {
  assert.deepEqual(codexInstallCommand('darwin'), {
    command: '/bin/bash',
    args: ['-c', 'curl -fsSL https://chatgpt.com/codex/install.sh | sh'],
    env: { CODEX_NON_INTERACTIVE: '1' },
  });
});

test('Windows 使用 Codex 官方安装脚本', () => {
  assert.deepEqual(codexInstallCommand('win32'), {
    command: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://chatgpt.com/codex/install.ps1 | iex'],
    env: { CODEX_NON_INTERACTIVE: '1' },
  });
});
