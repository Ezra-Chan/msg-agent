'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { dataPath, ensureDir } = require('./paths');

const DEFAULT_CATALOG_PATH = dataPath('cache', 'codex-model-catalog.json');
const DEFAULT_META_PATH = dataPath('cache', 'codex-model-catalog.meta.json');
const CATALOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FAILURE_RETRY_MS = 10 * 60 * 1000;

// Codex 目录里没有的模型(内网网关模型)会回退到 272k 窗口，config 的 model_context_window
// 也压不过目录上限。给这类模型补一条 1M 条目，Codex 才按 1M 计窗口。
const PRODUCT_MODEL_CONTEXT_WINDOW = 1000000;
const PRODUCT_MODEL_EFFECTIVE_PERCENT = 95;
// 内网模型通常声明 1M 窗口，但长会话每多一轮工具调用都会重放完整历史。
// 在远低于窗口上限时主动压缩，避免单会话长期停在 30 万~90 万 token。
const PRODUCT_MODEL_AUTO_COMPACT_TOKENS = 200000;
const PRODUCT_MODEL_AUTO_COMPACT_RATIO = 0.8;
const PRODUCT_TEMPLATE_SLUG = 'gpt-5.5';

// 网关的上下文窗口(inTokenLimit)按 K 给值(如 1024)，带单位或已是 token 数时按原值换算。
function resolveContextWindow(raw) {
  const match = String(raw ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'm') return Math.round(amount * 1048576);
  if (unit === 'k') return Math.round(amount * 1024);
  return amount >= 100000 ? Math.round(amount) : Math.round(amount * 1024);
}

const versionCache = new Map();
const failureUntil = new Map();

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function catalogVersion(bin) {
  if (!versionCache.has(bin)) {
    const result = spawnSync(bin, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 1024 * 1024,
    });
    versionCache.set(bin, result.status === 0 ? String(result.stdout || '').trim() : '');
  }
  return versionCache.get(bin);
}

function writeFileAtomic(filePath, content) {
  ensureDir(path.dirname(filePath));
  const tempPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tempPath, content, { mode: 0o600 });
  fs.renameSync(tempPath, filePath);
}

function cachedCatalog(catalogPath) {
  try {
    return fs.statSync(catalogPath).size > 0 ? catalogPath : null;
  } catch (_) {
    return null;
  }
}

// Codex 启动时会先刷新在线模型目录；内网访问 chatgpt.com 会超时，导致
// thread.started 延迟数秒到数十秒。用本地 catalog 跳过这次在线刷新。
function ensureBundledCatalog(bin, options = {}) {
  if (!bin || options.disabled) return null;
  // 仅对可定位到的真实可执行文件生成目录；测试或自定义 PATH 场景直接回退在线刷新。
  if (!path.isAbsolute(bin) || !fs.existsSync(bin)) return null;
  const catalogPath = options.catalogPath || DEFAULT_CATALOG_PATH;
  const metaPath = options.metaPath || DEFAULT_META_PATH;
  const version = catalogVersion(bin);
  const meta = readJson(metaPath);
  const expectedVersion = version || 'unknown';
  try {
    const stat = fs.statSync(catalogPath);
    if (stat.size > 0
      && meta && meta.codexVersion === expectedVersion
      && Date.now() - stat.mtimeMs < CATALOG_MAX_AGE_MS) {
      return catalogPath;
    }
  } catch (_) {}

  if ((failureUntil.get(bin) || 0) > Date.now()) return cachedCatalog(catalogPath);

  try {
    const result = spawnSync(bin, ['debug', 'models', '--bundled'], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0) throw new Error(String(result.stderr || 'catalog generation failed'));
    const stdout = String(result.stdout || '');
    const catalog = JSON.parse(stdout);
    if (!catalog || !Array.isArray(catalog.models) || !catalog.models.length) {
      throw new Error('empty model catalog');
    }
    writeFileAtomic(catalogPath, stdout);
    writeFileAtomic(metaPath, `${JSON.stringify({ codexVersion: expectedVersion, generatedAt: new Date().toISOString() })}\n`);
    failureUntil.delete(bin);
    return catalogPath;
  } catch (_) {
    failureUntil.set(bin, Date.now() + FAILURE_RETRY_MS);
    return cachedCatalog(catalogPath);
  }
}

// 给 Codex 目录里不存在的模型补一条窗口条目；模型已在目录里时原样返回 bundled 目录。
function buildProductCatalog(bundled, model, contextWindow) {
  const models = Array.isArray(bundled?.models) ? bundled.models : [];
  const slug = String(model || '').trim();
  if (!slug || models.some((item) => item?.slug === slug)) return null;
  const template = models.find((item) => item?.slug === PRODUCT_TEMPLATE_SLUG) || models[0];
  if (!template) return null;
  const window = resolveContextWindow(contextWindow) || PRODUCT_MODEL_CONTEXT_WINDOW;
  const autoCompactTokenLimit = Math.min(
    PRODUCT_MODEL_AUTO_COMPACT_TOKENS,
    Math.floor(window * PRODUCT_MODEL_AUTO_COMPACT_RATIO),
  );
  return {
    ...bundled,
    models: [...models, {
      ...template,
      slug,
      display_name: slug,
      description: slug,
      context_window: window,
      max_context_window: window,
      effective_context_window_percent: PRODUCT_MODEL_EFFECTIVE_PERCENT,
      auto_compact_token_limit: autoCompactTokenLimit,
      priority: 1000,
    }],
  };
}

function withProductModel(bundledPath, options = {}) {
  const catalog = buildProductCatalog(readJson(bundledPath), options.model, options.inputTokenLimit);
  if (!bundledPath || !catalog) return bundledPath;
  // 按模型分文件：并发跑不同模型时互不覆盖各自的目录。
  const slugHash = crypto.createHash('md5').update(String(options.model)).digest('hex').slice(0, 12);
  const productPath = options.productCatalogPath
    || dataPath('cache', `codex-model-catalog.product-${slugHash}.json`);
  const content = JSON.stringify(catalog);
  try {
    if (!fs.existsSync(productPath) || fs.readFileSync(productPath, 'utf8') !== content) {
      writeFileAtomic(productPath, content);
    }
    return productPath;
  } catch (_) {
    return bundledPath;
  }
}

function ensureCodexModelCatalog(bin, options = {}) {
  return withProductModel(ensureBundledCatalog(bin, options), options);
}

module.exports = {
  DEFAULT_CATALOG_PATH,
  DEFAULT_META_PATH,
  PRODUCT_MODEL_AUTO_COMPACT_TOKENS,
  PRODUCT_MODEL_CONTEXT_WINDOW,
  resolveContextWindow,
  ensureCodexModelCatalog,
};
