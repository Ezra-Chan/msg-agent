'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fixPath } = require('../app/fix-path');

test('公开版启动时补入用户级 Codex 安装目录', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-path-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const localBin = path.join(home, '.local', 'bin');
  fs.mkdirSync(localBin, { recursive: true });
  for (const command of ['claude', 'codex']) {
    const executable = path.join(localBin, command);
    fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(executable, 0o755);
  }
  const env = { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' };

  const result = fixPath({ env, home });

  assert.equal(result.fixed, true);
  assert.ok(env.PATH.split(path.delimiter).includes(localBin));
});
