'use strict';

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

module.exports = { JOYCODE_CONFIG_URL, fetchJoycodeConfig, normalizeJoycodeConfig };
