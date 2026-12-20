'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PRODUCT_MODEL_AUTO_COMPACT_TOKENS,
  ensureCodexModelCatalog,
  resolveContextWindow,
} = require('../lib/codex-model-catalog');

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
  assert.match(source, /ensureCodexModelCatalog\(bin, \{ model: opts\.model, inputTokenLimit: opts\.inputTokenLimit \}\)/);
  assert.match(source, /model_catalog_json=\$\{JSON\.stringify\(modelCatalogPath\)\}/);
});

test('Codex 目录里没有的模型补一条 1M 条目', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
  const bin = makeFakeCodex(path.join(dir, 'runs.txt'));
  const catalogPath = path.join(dir, 'catalog.json');
  const productCatalogPath = path.join(dir, 'catalog.product.json');

  const result = ensureCodexModelCatalog(bin, {
    catalogPath,
    metaPath: path.join(dir, 'catalog.meta.json'),
    productCatalogPath,
    model: 'Inner-Model-joybuilder',
  });
  assert.equal(result, productCatalogPath);
  const catalog = JSON.parse(fs.readFileSync(productCatalogPath, 'utf8'));
  const added = catalog.models.find((model) => model.slug === 'Inner-Model-joybuilder');
  assert.equal(added.context_window, 1000000);
  assert.equal(added.max_context_window, 1000000);
  assert.equal(added.effective_context_window_percent, 95);
  assert.equal(added.auto_compact_token_limit, PRODUCT_MODEL_AUTO_COMPACT_TOKENS);
  assert.ok(catalog.models.some((model) => model.slug === 'fake-model'));
});

test('模型已在 Codex 目录里时沿用原目录', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
  const bin = makeFakeCodex(path.join(dir, 'runs.txt'));
  const catalogPath = path.join(dir, 'catalog.json');

  const result = ensureCodexModelCatalog(bin, {
    catalogPath,
    metaPath: path.join(dir, 'catalog.meta.json'),
    productCatalogPath: path.join(dir, 'catalog.product.json'),
    model: 'fake-model',
  });
  assert.equal(result, catalogPath);
  assert.equal(fs.existsSync(path.join(dir, 'catalog.product.json')), false);
});

test('Codex app-server 启动参数注入本地模型目录', () => {
  const source = fs.readFileSync('lib/codex-app-server.js', 'utf8');
  assert.match(source, /ensureCodexModelCatalog\(codexBin, \{ model, inputTokenLimit: opts\.inputTokenLimit \}\)/);
  assert.match(source, /model_catalog_json=\$\{JSON\.stringify\(modelCatalogPath\)\}/);
});

test('网关给的输入窗口优先于默认 1M', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
  const bin = makeFakeCodex(path.join(dir, 'runs.txt'));
  const productCatalogPath = path.join(dir, 'catalog.product.json');

  const result = ensureCodexModelCatalog(bin, {
    catalogPath: path.join(dir, 'catalog.json'),
    metaPath: path.join(dir, 'catalog.meta.json'),
    productCatalogPath,
    model: 'Inner-Model-joybuilder',
    inputTokenLimit: '1024',
  });
  const catalog = JSON.parse(fs.readFileSync(productCatalogPath, 'utf8'));
  const added = catalog.models.find((model) => model.slug === 'Inner-Model-joybuilder');
  assert.equal(result, productCatalogPath);
  assert.equal(added.context_window, 1048576);
  assert.equal(added.max_context_window, 1048576);
  assert.equal(added.auto_compact_token_limit, PRODUCT_MODEL_AUTO_COMPACT_TOKENS);
});

test('小窗口模型按窗口的 80% 设置自动压缩阈值', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-'));
  const bin = makeFakeCodex(path.join(dir, 'runs.txt'));
  const productCatalogPath = path.join(dir, 'catalog.product.json');

  ensureCodexModelCatalog(bin, {
    catalogPath: path.join(dir, 'catalog.json'),
    metaPath: path.join(dir, 'catalog.meta.json'),
    productCatalogPath,
    model: 'Small-Window-Model',
    inputTokenLimit: '128',
  });
  const catalog = JSON.parse(fs.readFileSync(productCatalogPath, 'utf8'));
  const added = catalog.models.find((model) => model.slug === 'Small-Window-Model');
  assert.equal(added.context_window, 131072);
  assert.equal(added.auto_compact_token_limit, Math.floor(131072 * 0.8));
});

test('网关上下文窗口按单位换算', () => {
  assert.equal(resolveContextWindow('1024'), 1048576);
  assert.equal(resolveContextWindow('1024K'), 1048576);
  assert.equal(resolveContextWindow('1M'), 1048576);
  assert.equal(resolveContextWindow(1048576), 1048576);
  assert.equal(resolveContextWindow(1000000), 1000000);
  assert.equal(resolveContextWindow(''), null);
  assert.equal(resolveContextWindow('–'), null);
});
