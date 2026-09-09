'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveCodex } = require('../lib/codex');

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
