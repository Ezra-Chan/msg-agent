'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  codexInstallCommand,
  STARTUP_RUNTIME_IDS,
} = require('../lib/runtime-setup');

test('启动时只检查基础运行时，不检查 DeepSeek', () => {
  assert.deepEqual(STARTUP_RUNTIME_IDS, ['claude', 'codex']);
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
