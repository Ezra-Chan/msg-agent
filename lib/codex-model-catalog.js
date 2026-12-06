'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { dataPath, ensureDir } = require('./paths');

const DEFAULT_CATALOG_PATH = dataPath('cache', 'codex-model-catalog.json');
const DEFAULT_META_PATH = dataPath('cache', 'codex-model-catalog.meta.json');
const CATALOG_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FAILURE_RETRY_MS = 10 * 60 * 1000;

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
function ensureCodexModelCatalog(bin, options = {}) {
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

module.exports = {
  DEFAULT_CATALOG_PATH,
  DEFAULT_META_PATH,
  ensureCodexModelCatalog,
};
