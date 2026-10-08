'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveCodex, resolveCodexCandidates } = require('../lib/codex');
const { codexSpawnOptions } = require('../lib/codex-runtime');

test('Windows 优先使用用户安装的 Codex', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const localAppData = path.join(home, 'AppData', 'Local');
  const codexPath = path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
  fs.mkdirSync(path.dirname(codexPath), { recursive: true });
  fs.writeFileSync(codexPath, 'codex');
  fs.chmodSync(codexPath, 0o755);

  assert.equal(resolveCodex({
    platform: 'win32',
    arch: 'x64',
    env: { LOCALAPPDATA: localAppData },
    home,
  }), codexPath);
});

test('macOS 同时识别 ChatGPT.app 旧版和新版 Codex 路径', (t) => {
  const oldPath = '/Applications/ChatGPT.app/Contents/Resources/codex';
  const newPath = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const originalAccessSync = fs.accessSync;
  const installed = new Set([oldPath, newPath]);
  t.mock.method(fs, 'accessSync', (candidate, mode) => {
    if (candidate === oldPath || candidate === newPath) {
      if (installed.has(candidate)) return;
      throw new Error('ENOENT');
    }
    return originalAccessSync(candidate, mode);
  });

  const options = { platform: 'darwin', home, env: { PATH: '' } };
  const candidates = resolveCodexCandidates(options);
  assert.ok(candidates.indexOf(oldPath) < candidates.indexOf(newPath));
  installed.delete(oldPath);
  assert.equal(resolveCodex(options), newPath);
  installed.add(oldPath);
  installed.delete(newPath);
  assert.equal(resolveCodex(options), oldPath);
});

test('macOS 识别用户目录下安装的 Codex', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const codexPath = path.join(home, '.local', 'bin', 'codex');
  fs.mkdirSync(path.dirname(codexPath), { recursive: true });
  fs.writeFileSync(codexPath, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(codexPath, 0o755);

  assert.equal(resolveCodex({
    platform: 'darwin',
    home,
    env: { PATH: '/usr/bin:/bin' },
  }), codexPath);
});

test('Codex 检测优先遵循 PATH 中的安装位置', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const officialPath = path.join(home, '.local', 'bin', 'codex');
  const extraBin = path.join(home, 'custom-bin');
  const extraPath = path.join(extraBin, 'codex');
  for (const executable of [officialPath, extraPath]) {
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(executable, 0o755);
  }
  const candidates = resolveCodexCandidates({ platform: 'darwin', home, env: { PATH: extraBin } });
  assert.equal(candidates[0], extraPath);
  assert.ok(candidates.includes(officialPath));
});

test('Windows 按 PATH 和 PATHEXT 顺序识别 codex.cmd', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const npmBin = path.join(home, 'npm-bin');
  const nativeBin = path.join(home, 'native-bin');
  const commandShim = path.join(npmBin, 'codex.cmd');
  const nativeExecutable = path.join(nativeBin, 'codex.exe');
  fs.mkdirSync(npmBin, { recursive: true });
  fs.mkdirSync(nativeBin, { recursive: true });
  fs.writeFileSync(commandShim, '@echo off\r\n');
  fs.writeFileSync(nativeExecutable, 'codex');

  const options = {
    platform: 'win32',
    home,
    env: {
      PATH: `${npmBin};${nativeBin}`,
      PATHEXT: '.CMD;.EXE',
    },
  };
  const candidates = resolveCodexCandidates(options);

  assert.deepEqual(candidates.slice(0, 2), [commandShim, nativeExecutable]);
  assert.equal(resolveCodex(options), commandShim);
});

test('Windows 命令垫片通过 shell 执行', () => {
  assert.deepEqual(
    codexSpawnOptions('C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd', { cwd: 'C:\\repo' }, 'win32'),
    { cwd: 'C:\\repo', shell: true, windowsHide: true },
  );
  assert.deepEqual(codexSpawnOptions('C:\\codex.exe', { cwd: 'C:\\repo' }, 'win32'), { cwd: 'C:\\repo' });
});

test('Windows PATH 缺失时识别 npm 全局 codex.cmd', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const appData = path.join(home, 'AppData', 'Roaming');
  const commandShim = path.join(appData, 'npm', 'codex.cmd');
  fs.mkdirSync(path.dirname(commandShim), { recursive: true });
  fs.writeFileSync(commandShim, '@echo off\r\n');

  assert.equal(resolveCodex({
    platform: 'win32',
    home,
    env: { APPDATA: appData, PATH: '', PATHEXT: '.EXE;.CMD' },
  }), commandShim);
});
