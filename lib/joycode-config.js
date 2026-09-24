'use strict';

const { execFile } = require('child_process');
const { codexSpawnOptions } = require('./codex-runtime');
const { buildJoycodeEnv, resolveJoycodeCandidates } = require('./joycode');

const JOYCODE_CONFIG_URL = 'http://127.0.0.1:19876/api/config';

function normalizeJoycodeConfig(config = {}) {
  const text = (value) => typeof value === 'string' ? value.trim().slice(0, 300) : '';
  const seen = new Set();
  const models = (Array.isArray(config?.official_models) ? config.official_models : []).flatMap((entry) => {
    const model = text(entry?.model);
    if (!model || seen.has(model)) return [];
    seen.add(model);
    return [{ model, label: text(entry.label) || model, description: text(entry.description) }];
  });
  return {
    official_models: models,
    model: text(config?.model),
    active_channel: text(config?.active_channel),
    model_reasoning_effort: text(config?.model_reasoning_effort),
  };
}

function runJoycodeModels(candidate, options = {}) {
  return new Promise((resolve, reject) => {
    const execute = options.execFile || execFile;
    const spawnOptions = codexSpawnOptions(candidate, {
      env: buildJoycodeEnv(process.env, candidate),
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    }, options.platform || process.platform);
    execute(candidate, ['models', '--json'], spawnOptions, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message || 'JoyCode CLI 模型读取失败').trim()));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (_) {
        reject(new Error('JoyCode CLI 未返回有效的模型 JSON'));
      }
    });
  });
}

async function fetchJoycodeConfig(fetchConfig = fetch) {
  let response;
  try {
    response = await fetchConfig(JOYCODE_CONFIG_URL, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  } catch (_) {
    throw new Error('无法连接 JoyCode 本地服务，请先运行 joycode-cli web，并在浏览器中完成登录后刷新。');
  }
  if (!response.ok) throw new Error(`JoyCode 配置读取失败（HTTP ${response.status}），请检查浏览器中的登录状态。`);
  const config = await response.json();
  if (!config || !Array.isArray(config.official_models)) throw new Error('JoyCode 配置接口未返回官方模型列表');
  return normalizeJoycodeConfig(config);
}

async function loadJoycodeConfig(options = {}) {
  const candidates = options.candidates || resolveJoycodeCandidates();
  const readModels = options.runModels || runJoycodeModels;
  for (const candidate of candidates) {
    try {
      const result = await readModels(candidate);
      const officialModels = Array.isArray(result?.official) ? result.official : result?.official_models;
      if (!Array.isArray(officialModels) || !officialModels.length) throw new Error('JoyCode CLI 未返回官方模型列表');
      return normalizeJoycodeConfig({
        official_models: officialModels,
        model: result.model,
        active_channel: result.active_channel || 'official',
        model_reasoning_effort: result.model_reasoning_effort,
      });
    } catch (_) {}
  }
  return fetchJoycodeConfig(options.fetchConfig || fetch);
}

module.exports = { JOYCODE_CONFIG_URL, fetchJoycodeConfig, loadJoycodeConfig, normalizeJoycodeConfig, runJoycodeModels };
