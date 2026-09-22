'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  codexInstallCommand,
  checkRuntimes,
  installRuntimes,
} = require('../lib/runtime-setup');

test('JoyCode 运行时检测只保存应用专属启动器路径', async (t) => {
  const previous = process.env.MSG_AGENT_JOYCODE_BIN;
  const native = process.env.JOYCODE_BIN;
  t.after(() => {
    if (previous == null) delete process.env.MSG_AGENT_JOYCODE_BIN;
    else process.env.MSG_AGENT_JOYCODE_BIN = previous;
    if (native == null) delete process.env.JOYCODE_BIN;
    else process.env.JOYCODE_BIN = native;
  });
  process.env.MSG_AGENT_JOYCODE_BIN = process.execPath;
  const result = await checkRuntimes(['joycode'], {
    run: async (command) => {
      assert.equal(command, process.execPath);
      return { ok: true, stdout: 'joycode-cli 1.0.10', stderr: '' };
    },
  });
  assert.equal(result.runtimes[0].installed, true);
  assert.ok(process.env.MSG_AGENT_JOYCODE_BIN);
  assert.equal(process.env.JOYCODE_BIN, native);
});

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

test('Codex 已安装时跳过重复安装', async () => {
  let installCalls = 0;
  const runtime = {
    id: 'codex',
    label: 'Codex CLI',
    resolve: () => '/tmp/codex',
    install: async () => {
      installCalls += 1;
    },
  };
  const run = async (command, args) => {
    assert.equal(command, '/tmp/codex');
    assert.deepEqual(args, ['--version']);
    return { ok: true, stdout: 'codex-cli 1.2.3\n', stderr: '' };
  };

  const result = await installRuntimes(['codex'], null, {
    runtimes: { codex: runtime },
    run,
  });

  assert.equal(result.ok, true);
  assert.equal(installCalls, 0);
  assert.equal(result.runtimes[0].installed, true);
});

test('Codex 安装脚本告警退出但最终可用时仍视为成功', async () => {
  const calls = [];
  let checkCount = 0;
  const runtime = {
    id: 'codex',
    label: 'Codex CLI',
    resolve: () => '/tmp/codex',
  };
  const run = async (command, args) => {
    calls.push({ command, args });
    if (command === '/tmp/codex') {
      checkCount += 1;
      return checkCount === 1
        ? { ok: false, stdout: '', stderr: 'not found', error: '退出码 127' }
        : { ok: true, stdout: 'codex-cli 1.2.3\n', stderr: '' };
    }
    return {
      ok: false,
      stdout: '',
      stderr: 'WARNING: Multiple managed Codex installs can be ambiguous because PATH order decides which one runs.',
      error: '退出码 1',
    };
  };

  const result = await installRuntimes(['codex'], null, {
    runtimes: { codex: runtime },
    run,
    platform: 'darwin',
  });

  assert.equal(result.ok, true);
  assert.equal(result.runtimes[0].installed, true);
  assert.equal(result.runtimes[0].error, null);
  assert.deepEqual(calls.map(({ command }) => command), ['/tmp/codex', '/bin/bash', '/tmp/codex']);
});

test('Codex 首选路径失效时继续检测其他安装位置', async () => {
  const { checkRuntime } = require('../lib/runtime-setup');
  const previous = process.env.CODEX_BIN;
  const calls = [];
  const result = await checkRuntime({
    id: 'codex',
    label: 'Codex CLI',
    resolveCandidates: () => ['/bad/codex', '/good/codex'],
  }, async (command) => {
    calls.push(command);
    return command === '/good/codex'
      ? { ok: true, stdout: 'codex-cli 1.2.3\n', stderr: '' }
      : { ok: false, stdout: '', stderr: 'broken' };
  });
  if (previous == null) delete process.env.CODEX_BIN;
  else process.env.CODEX_BIN = previous;

  assert.equal(result.installed, true);
  assert.deepEqual(calls, ['/bad/codex', '/good/codex']);
});
