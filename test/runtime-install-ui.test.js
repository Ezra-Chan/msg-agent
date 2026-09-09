'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('发送前会实时复查缓存中缺失的运行时', () => {
  const source = fs.readFileSync('app/renderer/src/utils/runtimeInstall.jsx', 'utf8');

  assert.match(source, /if \(cached\?\.installed\) return true;[\s\S]*?await refreshRuntimeStatus\(\[runtimeId\]\)/);
  assert.match(source, /await window\.agent\.installRuntimes\(\[runtimeId\]\);[\s\S]*?await refreshRuntimeStatus\(\[runtimeId\]\)/);
});
