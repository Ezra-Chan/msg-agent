'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveCodex } = require('../lib/codex');

test('Windows 打包版优先使用内置 Codex 运行时', (t) => {
  const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-'));
  t.after(() => fs.rmSync(resourcesPath, { recursive: true, force: true }));

  const codexPath = path.join(resourcesPath, 'codex', 'win32-x64', 'bin', 'codex.exe');
  fs.mkdirSync(path.dirname(codexPath), { recursive: true });
  fs.writeFileSync(codexPath, 'codex');
  fs.chmodSync(codexPath, 0o755);

  assert.equal(resolveCodex({
    platform: 'win32',
    arch: 'x64',
    env: {},
    home: resourcesPath,
    resourcesPath,
  }), codexPath);
});
