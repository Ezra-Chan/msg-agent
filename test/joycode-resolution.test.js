'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  buildJoycodeEnv,
  joycodeAddDirArgs,
  joycodeHome,
  resolveJoycode,
  resolveJoycodeCandidates,
} = require('../lib/joycode');

function makeExecutable(filePath, content = '#!/bin/sh\nexit 0\n') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  fs.chmodSync(filePath, 0o755);
}

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joycode-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('MSG_AGENT_JOYCODE_BIN 指定的启动器优先级最高', (t) => {
  const home = tempHome(t);
  const overridden = path.join(home, 'custom', 'joycode-cli');
  const voltaBin = path.join(home, '.volta', 'bin', 'joycode-cli');
  makeExecutable(overridden);
  makeExecutable(voltaBin);

  assert.equal(resolveJoycode({
    platform: 'darwin',
    home,
    env: {
      MSG_AGENT_JOYCODE_BIN: overridden,
      MSG_AGENT_JOYCODE_ARCH: 'arm64',
      PATH: path.dirname(voltaBin),
    },
  }), overridden);
});

test('macOS 识别 volta 目录下安装的 joycode-cli', (t) => {
  const home = tempHome(t);
  const voltaBin = path.join(home, '.volta', 'bin', 'joycode-cli');
  makeExecutable(voltaBin);

  assert.equal(resolveJoycode({
    platform: 'darwin',
    home,
    env: { PATH: '/usr/bin:/bin', MSG_AGENT_JOYCODE_ARCH: 'arm64' },
  }), voltaBin);
});

test('joycode-cli 检测优先遵循 PATH 中的安装位置', (t) => {
  const home = tempHome(t);
  const voltaBin = path.join(home, '.volta', 'bin', 'joycode-cli');
  const extraBin = path.join(home, 'custom-bin');
  const extraPath = path.join(extraBin, 'joycode-cli');
  makeExecutable(voltaBin);
  makeExecutable(extraPath);

  const candidates = resolveJoycodeCandidates({ platform: 'darwin', home, env: { PATH: extraBin } });
  assert.equal(candidates[0], extraPath);
  assert.ok(candidates.includes(voltaBin));
});

test('识别 jc 别名并排在 joycode-cli 之后', (t) => {
  const home = tempHome(t);
  const bin = path.join(home, 'bin');
  const alias = path.join(bin, 'jc');
  makeExecutable(alias);

  const env = { PATH: bin };
  assert.equal(resolveJoycode({ platform: 'darwin', home, env }), alias);

  makeExecutable(path.join(bin, 'joycode-cli'));
  // 系统级目录(/usr/local/bin 等)始终参与探测，这里只断言 PATH 内的相对顺序
  assert.deepEqual(
    resolveJoycodeCandidates({ platform: 'darwin', home, env }).slice(0, 2),
    [path.join(bin, 'joycode-cli'), alias],
  );
});

test('Windows 按 PATH 和 PATHEXT 顺序识别 joycode-cli.cmd', (t) => {
  const home = tempHome(t);
  const npmBin = path.join(home, 'npm-bin');
  const pnpmBin = path.join(home, 'pnpm-bin');
  const commandShim = path.join(npmBin, 'joycode-cli.cmd');
  const pnpmShim = path.join(pnpmBin, 'joycode-cli.exe');
  fs.mkdirSync(npmBin, { recursive: true });
  fs.mkdirSync(pnpmBin, { recursive: true });
  fs.writeFileSync(commandShim, '@echo off\r\n');
  fs.writeFileSync(pnpmShim, 'joycode');

  const options = {
    platform: 'win32',
    home,
    env: { PATH: `${npmBin};${pnpmBin}`, PATHEXT: '.CMD;.EXE' },
  };

  assert.deepEqual(resolveJoycodeCandidates(options).slice(0, 2), [commandShim, pnpmShim]);
  assert.equal(resolveJoycode(options), commandShim);
});

test('Windows PATH 缺失时识别 npm 全局 joycode-cli.cmd', (t) => {
  const home = tempHome(t);
  const appData = path.join(home, 'AppData', 'Roaming');
  const commandShim = path.join(appData, 'npm', 'joycode-cli.cmd');
  fs.mkdirSync(path.dirname(commandShim), { recursive: true });
  fs.writeFileSync(commandShim, '@echo off\r\n');

  assert.equal(resolveJoycode({
    platform: 'win32',
    home,
    env: { APPDATA: appData, PATH: '', PATHEXT: '.EXE;.CMD' },
  }), commandShim);
});

test('未安装时回退到默认命令名', (t) => {
  const home = tempHome(t);
  assert.equal(resolveJoycode({ platform: 'win32', home, env: { PATH: '', PATHEXT: '.CMD' } }), 'joycode-cli.cmd');
});

test('Rosetta 环境优先使用已安装的 ARM64 原生二进制', (t) => {
  const home = tempHome(t);
  const prefix = path.join(home, '.npm-global');
  const packageRoot = path.join(prefix, 'lib', 'node_modules', '@joycode', 'joycode-cli');
  const launcherTarget = path.join(packageRoot, 'bin', 'joycode.js');
  const launcher = path.join(prefix, 'bin', 'joycode-cli');
  const native = path.join(
    prefix,
    'lib',
    'node_modules',
    '@joycode',
    'joycode-cli-darwin-arm64',
    'vendor',
    'aarch64-apple-darwin',
    'joycode-cli',
    'joycode-cli',
  );
  makeExecutable(launcherTarget);
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.symlinkSync(launcherTarget, launcher);
  makeExecutable(native);

  assert.equal(resolveJoycode({
    platform: 'darwin',
    home,
    env: { PATH: path.dirname(launcher), MSG_AGENT_JOYCODE_ARCH: 'arm64' },
  }), fs.realpathSync(native));
});

test('Rosetta 环境兼容嵌套 ARM64 子包且不受前置 Volta shim 影响', (t) => {
  const home = tempHome(t);
  const voltaShim = path.join(home, '.volta', 'bin', 'joycode-cli');
  const prefix = path.join(home, '.npm-global');
  const packageRoot = path.join(prefix, 'lib', 'node_modules', '@joycode', 'joycode-cli');
  const launcherTarget = path.join(packageRoot, 'bin', 'joycode.js');
  const launcher = path.join(prefix, 'bin', 'joycode-cli');
  const native = path.join(
    packageRoot,
    'node_modules',
    '@joycode',
    'joycode-cli-darwin-arm64',
    'vendor',
    'aarch64-apple-darwin',
    'joycode-cli',
    'joycode-cli',
  );
  makeExecutable(voltaShim);
  makeExecutable(launcherTarget);
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.symlinkSync(launcherTarget, launcher);
  makeExecutable(native);

  assert.equal(resolveJoycode({
    platform: 'darwin',
    home,
    env: {
      PATH: [path.dirname(voltaShim), path.dirname(launcher)].join(path.delimiter),
      MSG_AGENT_JOYCODE_ARCH: 'arm64',
    },
  }), fs.realpathSync(native));
});

test('Apple Silicon 缺少 ARM64 原生二进制时不回退 npm 启动器', (t) => {
  const home = tempHome(t);
  const packageRoot = path.join(home, '.npm-global', 'lib', 'node_modules', '@joycode', 'joycode-cli');
  const launcherTarget = path.join(packageRoot, 'bin', 'joycode.js');
  const launcher = path.join(home, '.npm-global', 'bin', 'joycode-cli');
  makeExecutable(launcherTarget);
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.symlinkSync(launcherTarget, launcher);

  assert.equal(resolveJoycode({
    platform: 'darwin',
    home,
    env: { PATH: path.dirname(launcher), MSG_AGENT_JOYCODE_ARCH: 'arm64' },
  }), 'joycode-cli-darwin-arm64');
});

test('buildJoycodeEnv 补充 PATH 但不把启动器写入原生二进制变量', () => {
  const bin = path.join('/opt', 'joycode', 'bin', 'joycode-cli');
  const env = buildJoycodeEnv({ PATH: '/usr/bin' }, bin);
  assert.equal(env.JOYCODE_BIN, undefined);
  assert.equal(env.PATH.split(path.delimiter)[0], path.dirname(bin));

  const unchanged = buildJoycodeEnv({ PATH: '/usr/bin' }, 'joycode-cli');
  assert.equal(unchanged.PATH, '/usr/bin');
  assert.equal(unchanged.JOYCODE_BIN, undefined);
});

test('保留用户指定的原生二进制，不用它选择 npm 启动器', (t) => {
  const home = tempHome(t);
  const launcher = path.join(home, 'bin', 'joycode-cli');
  const native = path.join(home, 'native', 'joycode-cli');
  makeExecutable(launcher);
  makeExecutable(native);
  const base = { PATH: path.dirname(launcher), JOYCODE_BIN: native };
  assert.equal(resolveJoycode({ platform: 'darwin', home, env: base }), launcher);
  assert.equal(buildJoycodeEnv(base, launcher).JOYCODE_BIN, native);
  assert.equal(base.JOYCODE_BIN, native);
});

test('启动器不会接收到指向自身的 JOYCODE_BIN', (t) => {
  const { spawnSync } = require('child_process');
  const home = tempHome(t);
  const launcher = path.join(home, 'joycode-cli');
  makeExecutable(launcher, '#!/bin/sh\nif [ "$JOYCODE_BIN" = "$0" ]; then exit 42; fi\nprintf "joycode-cli test"\n');
  const result = spawnSync(launcher, ['--version'], {
    env: buildJoycodeEnv({ PATH: process.env.PATH }, launcher), encoding: 'utf8', timeout: 3000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'joycode-cli test');
});

test('额外可写目录转成 sandbox_workspace_write.writable_roots 覆盖', () => {
  assert.deepEqual(joycodeAddDirArgs([]), []);
  assert.deepEqual(joycodeAddDirArgs(['/tmp/a', '', '/tmp/b']), [
    '-c',
    'sandbox_workspace_write.writable_roots=["/tmp/a","/tmp/b"]',
  ]);
});

test('JOYCODE_HOME 覆盖默认配置目录', () => {
  assert.equal(joycodeHome({ JOYCODE_HOME: '/tmp/jc-home' }), '/tmp/jc-home');
  assert.equal(joycodeHome({}), path.join(os.homedir(), '.joycode'));
});
