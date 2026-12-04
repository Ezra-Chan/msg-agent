'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const EMBEDDING_TIMEOUT_MS = 5000;
// NLEmbedding 每条文本约需 100ms，且是 CPU 密集的串行计算。拆成多个进程并行可近似线性加速；
// 每个进程至少处理 MIN_CHUNK_SIZE 条，避免为极短文本频繁拉起进程。
const MIN_CHUNK_SIZE = 8;
const MAX_CACHE_ENTRIES = 32;
const CACHE_TTL_MS = 10 * 60 * 1000;
// helper 超时/异常后短暂停用语义检索：此时语义结果本来就会退化为纯关键词，
// 继续反复等待只会白等 5 秒（见 dispatch 启动耗时问题）。
const FAILURE_COOLDOWN_MS = 60 * 1000;

const scoreCache = new Map();
let cooldownUntil = 0;
let activeHelpers = 0;
const waitingHelpers = [];

function helperPath() {
  const developmentPath = path.join(__dirname, '..', 'app', 'native', 'bin', 'embedding-helper');
  const packagedPath = process.resourcesPath && path.join(process.resourcesPath, 'embedding-helper');
  if (packagedPath && fs.existsSync(packagedPath)) return packagedPath;
  return developmentPath;
}

function maxParallel() {
  let cpus = 4;
  try { cpus = os.cpus().length || cpus; } catch (error) { /* ignore */ }
  return Math.max(2, Math.min(8, cpus));
}

function acquireSlot() {
  if (activeHelpers < maxParallel()) {
    activeHelpers += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waitingHelpers.push(resolve));
}

function releaseSlot() {
  activeHelpers -= 1;
  const next = waitingHelpers.shift();
  if (next) {
    activeHelpers += 1;
    next();
  }
}

function cacheKey(query, texts) {
  return crypto.createHash('sha256').update(query).update('\u0000').update(texts.join('\u0000')).digest('hex');
}

function readCachedScores(key) {
  const entry = scoreCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    scoreCache.delete(key);
    return undefined;
  }
  return entry.scores;
}

function storeCachedScores(key, scores) {
  scoreCache.delete(key);
  scoreCache.set(key, { at: Date.now(), scores });
  while (scoreCache.size > MAX_CACHE_ENTRIES) {
    scoreCache.delete(scoreCache.keys().next().value);
  }
}

function chunkTexts(texts) {
  const parallel = Math.min(maxParallel(), Math.max(1, Math.ceil(texts.length / MIN_CHUNK_SIZE)));
  if (parallel <= 1) return [texts.map((text, index) => ({ text, index }))];
  const chunks = Array.from({ length: parallel }, () => []);
  texts.forEach((text, index) => chunks[index % parallel].push({ text, index }));
  return chunks;
}

function runHelper(executable, query, texts, options) {
  return new Promise((resolve) => {
    const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, options.timeoutMs || EMBEDDING_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) return finish(null);
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const scores = Array.isArray(parsed.scores) ? parsed.scores : null;
        finish(scores && scores.length === texts.length ? scores : null);
      } catch (error) {
        finish(null);
      }
    });
    child.stdin.on('error', () => finish(null));
    child.stdin.end(JSON.stringify({ query, texts }));
  });
}

function embeddingScores(query, texts, options = {}) {
  if (!query || !Array.isArray(texts) || !texts.length || process.platform !== 'darwin') {
    return Promise.resolve(null);
  }
  const executable = options.executable || helperPath();
  if (!fs.existsSync(executable)) return Promise.resolve(null);

  const key = cacheKey(query, texts);
  const cached = readCachedScores(key);
  if (cached !== undefined) return Promise.resolve(cached);
  if (Date.now() < cooldownUntil) return Promise.resolve(null);

  const chunks = chunkTexts(texts);
  const merged = new Array(texts.length).fill(null);
  return Promise.all(chunks.map(async (chunk) => {
    await acquireSlot();
    try {
      const scores = await runHelper(executable, query, chunk.map((item) => item.text), options);
      if (!scores) return false;
      chunk.forEach((item, index) => { merged[item.index] = scores[index]; });
      return true;
    } finally {
      releaseSlot();
    }
  })).then((results) => {
    if (results.some((ok) => !ok)) {
      cooldownUntil = Date.now() + FAILURE_COOLDOWN_MS;
      return null;
    }
    storeCachedScores(key, merged);
    return merged;
  });
}

function clearEmbeddingCache() {
  scoreCache.clear();
  cooldownUntil = 0;
}

module.exports = { embeddingScores, helperPath, clearEmbeddingCache };
