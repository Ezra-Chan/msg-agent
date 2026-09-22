'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PACKAGE_KIND } = require('../lib/joyanywhere/constants');
const { inspectRuntime } = require('../lib/joyanywhere/runtime');

function writePackage(root, manifest, entryContent = '') {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest));
  if (manifest.main && entryContent) {
    const entry = path.join(root, manifest.main);
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, entryContent);
  }
}

test('识别三个引擎的 Hook，CLI 组件缺少主入口时仍显示已安装', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-joy-runtime-'));
  const claudeRoot = path.join(root, 'claude');
  const codexRoot = path.join(root, 'codex');
  const joycodeRoot = path.join(root, 'joycode');
  const configPath = path.join(root, 'config.json');
  writePackage(claudeRoot, { name: '@jd/joyanywhere-hook', version: '0.1.4', main: 'dist/index.js' }, 'module.exports = {};');
  writePackage(codexRoot, { name: '@jd/joyanywhere-hook-codex', version: '0.2.0', main: 'dist/index.js' });
  writePackage(joycodeRoot, { name: '@jd/joyanywhere-hook-joycode', version: '0.1.1' });
  fs.writeFileSync(configPath, JSON.stringify({ token: 'secret-token', server: 'https://joy.example.test' }));

  const runtime = inspectRuntime({
    configPath,
    npmCommand: path.join(root, 'missing-npm'),
    packageRoots: {
      [PACKAGE_KIND.CLAUDE]: claudeRoot,
      [PACKAGE_KIND.CODEX]: codexRoot,
      [PACKAGE_KIND.JOYCODE]: joycodeRoot,
    },
  });

  assert.equal(runtime.bridgeAvailable, true);
  assert.equal(runtime.components.claude.version, '0.1.4');
  assert.equal(runtime.components.claude.publicEntryAvailable, true);
  assert.equal(runtime.components.codex.installed, true);
  assert.equal(runtime.components.codex.version, '0.2.0');
  assert.equal(runtime.components.codex.publicEntryAvailable, false);
  assert.equal(runtime.components.joycode.installed, true);
  assert.equal(runtime.components.joycode.version, '0.1.1');
  assert.equal(runtime.components.joycode.command, 'joyanywhere-jc');
  assert.equal(runtime.components.joycode.publicEntryAvailable, false);
  assert.equal(runtime.bridgeEntry, runtime.components.claude.entry);
  assert.equal(runtime.config.configured, true);
  assert.equal(runtime.config.server, 'https://joy.example.test');
  assert.doesNotMatch(JSON.stringify(runtime), /secret-token/);

  fs.rmSync(root, { recursive: true, force: true });
});
