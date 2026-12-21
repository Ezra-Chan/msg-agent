'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  codexInstallCommand,
  joycodeInstallCommand,
  checkRuntimeUpdates,
  checkRuntimes,
  installRuntimes,
  parseVersion,
  updateRuntimes,
  compareVersions,
  latestRuntimeVersion,
  RUNTIMES,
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

test('CodeBuddy 运行时检测返回不可自动安装和更新标记', async (t) => {
  const previous = process.env.CODEBUDDY_BIN;
  t.after(() => {
    if (previous == null) delete process.env.CODEBUDDY_BIN;
    else process.env.CODEBUDDY_BIN = previous;
  });
  const runtime = { ...RUNTIMES.codebuddy, resolveCandidates: () => ['/tmp/codebuddy'] };
  const run = async () => ({ ok: true, stdout: '2.191.3', stderr: '' });
  const result = await checkRuntimes(['codebuddy'], { runtimes: { codebuddy: runtime }, run });
  assert.equal(result.runtimes[0].installed, true);
  assert.equal(result.runtimes[0].version, '2.191.3');
  assert.equal(result.runtimes[0].supportsInstall, false);
  assert.equal(result.runtimes[0].supportsUpdateCheck, false);

  const update = await checkRuntimeUpdates(['codebuddy'], { runtimes: { codebuddy: runtime }, run });
  assert.equal(update.runtimes[0].updateUnsupported, true);
  assert.equal(update.runtimes[0].hasUpdate, false);
});

test('CodeBuddy 未安装时明确提示在终端安装而不是自动下载', async () => {
  const runtime = { ...RUNTIMES.codebuddy, resolveCandidates: () => ['/tmp/codebuddy'] };
  const result = await installRuntimes(['codebuddy'], null, {
    runtimes: { codebuddy: runtime },
    run: async () => ({ ok: false, stdout: '', stderr: 'not found' }),
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /暂不支持应用内安装/);
});

test('检测引擎更新时返回最新版本且只在有新版本时标记 hasUpdate', async () => {
  let installs = 0;
  const result = await checkRuntimeUpdates(['claude', 'codex'], {
    runtimes: {
      claude: { id: 'claude', label: 'Claude Code', resolve: () => '/tmp/claude', install: async () => { installs += 1; } },
      codex: { id: 'codex', label: 'Codex CLI', resolve: () => '/tmp/codex' },
    },
    latestVersion: async (runtime) => runtime.id === 'claude' ? '2.1.296' : '0.162.0',
    run: async (command) => command === '/tmp/claude'
      ? { ok: true, stdout: '2.1.295 (Claude Code)' }
      : { ok: true, stdout: 'codex-cli 0.162.1' },
  });

  assert.equal(installs, 0);
  assert.deepEqual(result.runtimes[0], {
    id: 'claude',
    label: 'Claude Code',
    installed: true,
    version: '2.1.295',
    latestVersion: '2.1.296',
    hasUpdate: true,
    upToDate: false,
  });
  assert.equal(result.runtimes[1].latestVersion, '0.162.0');
  assert.equal(result.runtimes[1].hasUpdate, false);
  assert.equal(result.runtimes[1].upToDate, true);
});

test('最新版本查询失败时保留本机版本并返回具体原因', async () => {
  const result = await checkRuntimeUpdates(['claude'], {
    runtimes: { claude: { id: 'claude', label: 'Claude Code', resolve: () => '/tmp/claude' } },
    latestVersion: async () => { throw new Error('版本查询失败（HTTP 503）'); },
    run: async () => ({ ok: true, stdout: '2.1.295' }),
  });

  assert.equal(result.runtimes[0].installed, true);
  assert.equal(result.runtimes[0].hasUpdate, false);
  assert.match(result.runtimes[0].updateCheckError, /HTTP 503/);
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

test('Volta 托管的 JoyCode 改用 volta install 而不是 npm 全局安装', () => {
  assert.deepEqual(
    joycodeInstallCommand('darwin', 'arm64', '1.0.13', {
      launcher: '/Users/me/.volta/bin/joycode-cli',
      env: { VOLTA_HOME: '/Users/me/.volta' },
    }),
    {
      command: '/Users/me/.volta/bin/volta',
      args: ['install', '@joycode/joycode-cli@1.0.13'],
      env: {},
    },
  );
  // Volta 安装出来的原生二进制也归 Volta 管理
  assert.deepEqual(
    joycodeInstallCommand('darwin', 'arm64', '1.0.13', {
      launcher: '/Users/me/.volta/tools/image/packages/@joycode/joycode-cli/node_modules/@joycode/joycode-cli-darwin-arm64/joycode-cli',
      env: { VOLTA_HOME: '/Users/me/.volta' },
    }),
    {
      command: '/Users/me/.volta/bin/volta',
      args: ['install', '@joycode/joycode-cli@1.0.13'],
      env: {},
    },
  );
  // 非 Volta 路径仍走原来的 npm 源安装
  assert.equal(
    joycodeInstallCommand('darwin', 'arm64', '1.0.13', { launcher: '/usr/local/bin/joycode-cli', env: {} }).command,
    'npm',
  );
});

test('Volta 更新后按 shim 校验版本，不会读到旧的原生二进制', async (t) => {
  const previous = process.env.MSG_AGENT_JOYCODE_BIN;
  t.after(() => {
    if (previous == null) delete process.env.MSG_AGENT_JOYCODE_BIN;
    else process.env.MSG_AGENT_JOYCODE_BIN = previous;
  });
  const voltaHome = '/Users/me/.volta';
  const shim = `${voltaHome}/bin/joycode-cli`;
  const oldNative = `${voltaHome}/tools/image/packages/@joycode/joycode-cli/node_modules/@joycode/joycode-cli-darwin-arm64/joycode-cli`;
  const env = { ...process.env, VOLTA_HOME: voltaHome, MSG_AGENT_JOYCODE_BIN: oldNative };
  let installed = false;
  const calls = [];
  const runtime = {
    id: 'joycode',
    label: 'JoyCode CLI',
    resolve: () => shim,
    resolveCandidates: (options = {}) => {
      const pinned = (options.env || process.env).MSG_AGENT_JOYCODE_BIN;
      return [...new Set([pinned, shim].filter(Boolean))];
    },
  };
  const run = async (command, args) => {
    calls.push({ command, args });
    if (command === oldNative) return { ok: true, stdout: 'joycode-cli 1.0.10', stderr: '' };
    if (command === shim) return { ok: true, stdout: `joycode-cli ${installed ? '1.0.13' : '1.0.10'}`, stderr: '' };
    assert.equal(command, `${voltaHome}/bin/volta`);
    assert.deepEqual(args, ['install', '@joycode/joycode-cli@1.0.13']);
    installed = true;
    return { ok: true, stdout: '', stderr: '' };
  };

  const result = await updateRuntimes(['joycode'], null, {
    runtimes: { joycode: runtime },
    platform: 'darwin',
    arch: 'arm64',
    env,
    latestVersion: async () => '1.0.13',
    run,
  });

  assert.equal(result.ok, true);
  assert.equal(result.runtimes[0].version, '1.0.13');
  assert.deepEqual(calls.map((call) => call.command), [oldNative, `${voltaHome}/bin/volta`, shim]);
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

test('更新引擎检测到新版本才执行安装命令并返回新版本', async () => {
  const calls = [];
  let checked = 0;
  const result = await updateRuntimes(['joycode'], null, {
    runtimes: { joycode: { id: 'joycode', label: 'JoyCode CLI', resolve: () => '/tmp/joycode' } },
    platform: 'darwin',
    arch: 'arm64',
    latestVersion: async () => '1.0.11',
    run: async (command, args) => {
      calls.push(command);
      if (command === '/tmp/joycode') {
        checked += 1;
        return { ok: true, stdout: `joycode-cli 1.0.${checked === 1 ? '10' : '11'}`, stderr: '' };
      }
      assert.ok(args.includes('@joycode/joycode-cli@1.0.11'));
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
    latestVersion: async () => '1.2.3',
    run: async (command) => (command === '/tmp/codex'
      ? { ok: false, stdout: '', stderr: 'not found', error: '退出码 127' }
      : { ok: false, stdout: '', stderr: '', error: '网络不可达' }),
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /Codex CLI：网络不可达/);
});

test('版本比较按数值比较且保留预发布版本', () => {
  assert.equal(compareVersions('1.0.9', '1.0.10'), -1);
  assert.equal(compareVersions('2.1.295', '2.1.295'), 0);
  assert.equal(compareVersions('2.1.296', '2.1.295'), 1);
  assert.equal(compareVersions('0.1.5rc1', '0.1.5rc2'), -1);
  assert.equal(compareVersions('0.1.5rc1', '0.1.5'), -1);
  assert.equal(compareVersions('1.0.0-beta.9', '1.0.0-beta.10'), -1);
  assert.equal(parseVersion('codex-cli 1.0.0-alpha.3'), '1.0.0-alpha.3');
  assert.equal(parseVersion('0.1.5rc1'), '0.1.5rc1');
  assert.throws(() => compareVersions('未知', '1.0.0'), /无法识别版本号/);
});

test('四个引擎从各自发布源查询最新版本', async () => {
  const responses = new Map([
    ['https://downloads.claude.ai/claude-code-releases/latest', '2.1.296\n'],
    ['https://releases.openai.com/codex/channels/latest', { tag_name: 'rust-v0.162.1' }],
    ['http://registry.m.jd.com/%40joycode%2Fjoycode-cli/latest', { version: '1.0.11' }],
    ['https://pypi.org/pypi/deepseek-harness-sdk/json', { info: { version: '0.1.5rc1' } }],
  ]);
  const expected = { claude: '2.1.296', codex: '0.162.1', joycode: '1.0.11', deepseek: '0.1.5rc1' };
  for (const [id, version] of Object.entries(expected)) {
    const result = await latestRuntimeVersion({ id }, {
      fetch: async (url, options) => {
        assert.ok(responses.has(url));
        assert.ok(options.signal);
        return { ok: true, text: async () => responses.get(url), json: async () => responses.get(url) };
      },
    });
    assert.equal(result, version);
  }
});

test('Codex 官方发布源不可用时回退到 GitHub', async () => {
  const calls = [];
  const version = await latestRuntimeVersion({ id: 'codex' }, {
    fetch: async (url) => {
      calls.push(url);
      if (calls.length === 1) throw new Error('网络不可达');
      return { ok: true, json: async () => ({ tag_name: 'rust-v0.162.1' }) };
    },
  });
  assert.equal(version, '0.162.1');
  assert.equal(calls[1], 'https://api.github.com/repos/openai/codex/releases/latest');
});

test('已是最新版本或更高版本时不运行安装命令', async () => {
  for (const version of ['1.0.11', '1.0.12']) {
    const calls = [];
    const progress = [];
    const result = await updateRuntimes(['joycode'], (event) => progress.push(event), {
      runtimes: { joycode: { id: 'joycode', label: 'JoyCode CLI', resolve: () => '/tmp/joycode' } },
      latestVersion: async () => '1.0.11',
      run: async (command) => {
        calls.push(command);
        return { ok: true, stdout: `joycode-cli ${version}` };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.runtimes[0].upToDate, true);
    assert.deepEqual(calls, ['/tmp/joycode']);
    assert.match(progress.at(-1).step, /暂无更新/);
  }
});

test('版本检测失败或返回非法版本时不盲目重装', async () => {
  for (const latestVersion of [async () => { throw new Error('版本查询失败'); }, async () => '<html>']) {
    let installs = 0;
    const result = await updateRuntimes(['claude'], null, {
      runtimes: { claude: { id: 'claude', label: 'Claude Code', resolve: () => '/tmp/claude', install: async () => { installs += 1; } } },
      latestVersion,
      run: async () => ({ ok: true, stdout: '2.1.295' }),
    });
    assert.equal(result.ok, false);
    assert.equal(installs, 0);
    assert.match(result.error, /版本查询失败|无法识别版本号/);
  }
});

test('安装退出失败且旧版本仍可用时不能误报更新成功', async () => {
  const result = await updateRuntimes(['codex'], null, {
    runtimes: { codex: { id: 'codex', label: 'Codex CLI', resolve: () => '/tmp/codex' } },
    latestVersion: async () => '1.2.4',
    run: async (command) => command === '/tmp/codex'
      ? { ok: true, stdout: 'codex-cli 1.2.3' }
      : { ok: false, error: '下载失败' },
  });
  assert.equal(result.ok, false);
  assert.equal(result.runtimes[0].installed, true);
  assert.match(result.error, /下载失败/);
});

test('DeepSeek 更新传递检测到的版本与取消信号', async () => {
  let installed = false;
  const controller = new AbortController();
  const result = await updateRuntimes(['deepseek'], null, {
    signal: controller.signal,
    latestVersion: async () => '0.1.5rc1',
    runtimes: {
      deepseek: {
        id: 'deepseek', label: 'DeepSeek Harness',
        check: async () => ({ installed: true, version: installed ? '0.1.5rc1' : '0.1.1rc1' }),
        install: async (_report, options) => {
          assert.equal(options.version, '0.1.5rc1');
          assert.equal(options.signal, controller.signal);
          installed = true;
        },
      },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.runtimes[0].version, '0.1.5rc1');
});

test('查询最新版本时可取消且不会继续安装', async () => {
  const controller = new AbortController();
  let installed = false;
  const progress = [];
  const result = await updateRuntimes(['claude'], (event) => progress.push(event), {
    signal: controller.signal,
    runtimes: { claude: { id: 'claude', label: 'Claude Code', check: async () => ({ installed: true, version: '2.1.295' }), install: async () => { installed = true; } } },
    fetch: async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      controller.abort();
    }),
  });
  assert.equal(result.cancelled, true);
  assert.equal(installed, false);
  assert.equal(progress.at(-1).status, 'cancelled');
});

test('安装期间取消后不验证、不继续更新下一个引擎', async () => {
  const controller = new AbortController();
  const calls = [];
  const result = await updateRuntimes(['claude', 'codex'], null, {
    signal: controller.signal,
    latestVersion: async () => '2.1.296',
    runtimes: {
      claude: { id: 'claude', label: 'Claude Code', resolve: () => '/tmp/claude' },
      codex: { id: 'codex', label: 'Codex CLI', resolve: () => '/tmp/codex' },
    },
    run: async (command, _args, _timeout, _env, signal) => {
      calls.push(command);
      assert.equal(signal, controller.signal);
      if (command === '/tmp/claude') return { ok: true, stdout: '2.1.295' };
      controller.abort();
      return { ok: false, cancelled: true };
    },
  });
  assert.equal(result.cancelled, true);
  assert.deepEqual(calls, ['/tmp/claude', '/bin/bash']);
});

test('已取消的更新不启动任何命令', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await updateRuntimes(['claude'], null, {
    signal: controller.signal,
    run: async () => { throw new Error('不应运行'); },
  });
  assert.equal(result.cancelled, true);
});
