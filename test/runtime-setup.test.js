'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  codexInstallCommand,
  joycodeInstallCommand,
  checkRuntimes,
  installRuntimes,
  parseVersion,
  updateRuntimes,
} = require('../lib/runtime-setup');
const { createCapabilities, engineAvailabilityError, isEngineAvailable } = require('../app/capabilities');

const INTEL_MAC_JOYCODE_DISABLED_REASON = 'JoyCode 暂不支持 Intel Mac';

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

test('Apple Silicon 上安装 JoyCode 主包时强制 npm 按 arm64 解析依赖', () => {
  assert.deepEqual(joycodeInstallCommand('darwin', 'arm64'), {
    command: 'npm',
    args: [
      'install',
      '-g',
      '@joycode/joycode-cli',
      '--cpu=arm64',
      '--registry',
      'http://registry.m.jd.com',
    ],
    env: {},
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

test('公开版 Intel Mac 禁用 JoyCode，其他构建保持可用', () => {
  const intelPublic = createCapabilities({ isPackaged: true, platform: 'darwin', arch: 'x64' });
  const armPublic = createCapabilities({ isPackaged: true, platform: 'darwin', arch: 'arm64' });
  const windowsPublic = createCapabilities({ isPackaged: true, platform: 'win32', arch: 'x64' });
  const linuxPublic = createCapabilities({ isPackaged: true, platform: 'linux', arch: 'x64' });
  const translatedAppleSilicon = createCapabilities({
    isPackaged: true,
    platform: 'darwin',
    arch: 'x64',
    runningUnderARM64Translation: true,
  });

  assert.equal(isEngineAvailable(intelPublic, 'joycode'), false);
  assert.equal(engineAvailabilityError(intelPublic, 'joycode'), INTEL_MAC_JOYCODE_DISABLED_REASON);
  assert.equal(isEngineAvailable(armPublic, 'joycode'), true);
  assert.equal(isEngineAvailable(windowsPublic, 'joycode'), true);
  assert.equal(isEngineAvailable(linuxPublic, 'joycode'), true);
  assert.equal(translatedAppleSilicon.arch, 'arm64');
  assert.equal(isEngineAvailable(translatedAppleSilicon, 'joycode'), true);
  assert.equal(isEngineAvailable({ edition: 'owner', platform: 'darwin', arch: 'x64' }, 'joycode'), true);
});

test('统一引擎入口拒绝被禁用的 JoyCode', async (t) => {
  const previousDisabled = process.env.MSG_AGENT_DISABLE_JOYCODE;
  const previousReason = process.env.MSG_AGENT_JOYCODE_DISABLED_REASON;
  t.after(() => {
    if (previousDisabled == null) delete process.env.MSG_AGENT_DISABLE_JOYCODE;
    else process.env.MSG_AGENT_DISABLE_JOYCODE = previousDisabled;
    if (previousReason == null) delete process.env.MSG_AGENT_JOYCODE_DISABLED_REASON;
    else process.env.MSG_AGENT_JOYCODE_DISABLED_REASON = previousReason;
  });
  process.env.MSG_AGENT_DISABLE_JOYCODE = '1';
  process.env.MSG_AGENT_JOYCODE_DISABLED_REASON = INTEL_MAC_JOYCODE_DISABLED_REASON;

  const { callEngine } = require('../lib/dispatcher');
  await assert.rejects(
    callEngine('joycode', 'test'),
    new RegExp(INTEL_MAC_JOYCODE_DISABLED_REASON),
  );
});

test('受限运行时不执行检测或安装命令', async () => {
  const disabledRuntimes = { joycode: INTEL_MAC_JOYCODE_DISABLED_REASON };
  const run = async () => {
    throw new Error('受限运行时不应执行命令');
  };

  const status = await checkRuntimes(['joycode'], { disabledRuntimes, run });
  assert.deepEqual(status, {
    ok: true,
    runtimes: [{
      id: 'joycode',
      label: 'JoyCode CLI',
      installed: false,
      supported: false,
      error: INTEL_MAC_JOYCODE_DISABLED_REASON,
      version: '',
    }],
    missing: [],
  });

  const installed = await installRuntimes(['joycode'], null, { disabledRuntimes, run });
  assert.equal(installed.ok, false);
  assert.equal(installed.runtimes[0].supported, false);
  assert.equal(installed.runtimes[0].error, INTEL_MAC_JOYCODE_DISABLED_REASON);
});

test('运行时版本只保留版本号，忽略 CLI 名称与后缀', () => {
  assert.equal(parseVersion('joycode-cli 1.0.10'), '1.0.10');
  assert.equal(parseVersion('2.1.295 (Claude Code)'), '2.1.295');
  assert.equal(parseVersion('codex-cli 26.1002.52244\n额外输出'), '26.1002.52244');
  assert.equal(parseVersion(''), '');
});

test('检测结果带上可展示的版本号', async () => {
  const status = await checkRuntimes(['codex'], {
    runtimes: { codex: { id: 'codex', label: 'Codex CLI', resolve: () => '/tmp/codex' } },
    run: async () => ({ ok: true, stdout: 'codex-cli 26.1002.52244\n', stderr: '' }),
  });

  assert.equal(status.runtimes[0].installed, true);
  assert.equal(status.runtimes[0].version, '26.1002.52244');
  assert.deepEqual(status.missing, []);
});

test('更新引擎即使已安装也重新执行安装命令并返回新版本', async () => {
  const calls = [];
  let checked = 0;
  const result = await updateRuntimes(['joycode'], null, {
    runtimes: { joycode: { id: 'joycode', label: 'JoyCode CLI', resolve: () => '/tmp/joycode' } },
    platform: 'darwin',
    arch: 'arm64',
    run: async (command, args) => {
      calls.push(command);
      if (command === '/tmp/joycode') {
        checked += 1;
        return { ok: true, stdout: `joycode-cli 1.0.${checked === 1 ? '10' : '11'}`, stderr: '' };
      }
      assert.ok(args.includes('@joycode/joycode-cli'));
      return { ok: true, stdout: '', stderr: '' };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.runtimes[0].version, '1.0.11');
  assert.deepEqual(calls, ['/tmp/joycode', 'npm', '/tmp/joycode']);
});

test('安装（非更新）时已安装的运行时直接跳过安装命令', async () => {
  const calls = [];
  const result = await installRuntimes(['joycode'], null, {
    runtimes: { joycode: { id: 'joycode', label: 'JoyCode CLI', resolve: () => '/tmp/joycode' } },
    platform: 'darwin',
    arch: 'arm64',
    run: async (command) => {
      calls.push(command);
      return { ok: true, stdout: 'joycode-cli 1.0.10', stderr: '' };
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['/tmp/joycode']);
});

test('更新失败时报告更新失败而不是安装失败', async () => {
  const result = await updateRuntimes(['codex'], null, {
    runtimes: { codex: { id: 'codex', label: 'Codex CLI', resolve: () => '/tmp/codex' } },
    platform: 'darwin',
    run: async (command) => (command === '/tmp/codex'
      ? { ok: false, stdout: '', stderr: 'not found', error: '退出码 127' }
      : { ok: false, stdout: '', stderr: '', error: '网络不可达' }),
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /Codex CLI：网络不可达/);
});
