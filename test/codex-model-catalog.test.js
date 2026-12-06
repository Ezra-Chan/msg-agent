'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ensureCodexModelCatalog } = require('../lib/codex-model-catalog');

function makeFakeCodex(counterPath, { fail = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-bin-'));
  const bin = path.join(dir, 'codex');
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9"; exit 0; fi
if [ "$1" = "debug" ] && [ "$2" = "models" ] && [ "$3" = "--bundled" ]; then
  echo run >> "${counterPath}"
  ${fail ? 'exit 1' : `printf '%s' '{"models":[{"slug":"fake-model"}]}'`}
  exit 0
fi
exit 1
`;
  fs.writeFileSync(bin, script, { mode: 0o755 });
  return bin;
}

test('Codex 模型目录优先使用本地缓存，避免启动时联网刷新', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
  const counterPath = path.join(dir, 'runs.txt');
  const bin = makeFakeCodex(counterPath);
  const catalogPath = path.join(dir, 'catalog.json');
  const metaPath = path.join(dir, 'catalog.meta.json');

  const first = await ensureCodexModelCatalog(bin, { catalogPath, metaPath });
  assert.equal(first, catalogPath);
  assert.deepEqual(JSON.parse(fs.readFileSync(catalogPath, 'utf8')), { models: [{ slug: 'fake-model' }] });
  assert.equal(fs.readFileSync(counterPath, 'utf8').trim(), 'run');

  const second = await ensureCodexModelCatalog(bin, { catalogPath, metaPath });
  assert.equal(second, catalogPath);
  assert.equal(fs.readFileSync(counterPath, 'utf8').trim(), 'run');
});

test('Codex 模型目录生成失败时不阻塞任务', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
  const bin = makeFakeCodex(path.join(dir, 'runs.txt'), { fail: true });

  const result = await ensureCodexModelCatalog(bin, {
    catalogPath: path.join(dir, 'catalog.json'),
    metaPath: path.join(dir, 'catalog.meta.json'),
  });
  assert.equal(result, null);
});

test('Codex exec 启动参数注入本地模型目录', () => {
  const source = fs.readFileSync('lib/codex-exec.js', 'utf8');
  assert.match(source, /ensureCodexModelCatalog\(bin\)/);
  assert.match(source, /model_catalog_json=\$\{JSON\.stringify\(modelCatalogPath\)\}/);
});
