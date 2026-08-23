'use strict';

const DEFAULT_ENGINE = 'claude';

const PROVIDER_PROTOCOL = Object.freeze({
  ANTHROPIC: 'anthropic',
  OPENAI_RESPONSES: 'openai-responses',
  OPENAI_CHAT: 'openai-chat',
});

const DEFAULT_MODEL_CATALOG = Object.freeze({
  claude: {
    label: 'Claude',
    models: [
      { value: '', label: 'CLI 默认', target: '' },
      { value: 'opus', label: 'Opus', target: '' },
      { value: 'sonnet', label: 'Sonnet', target: '' },
      { value: 'haiku', label: 'Haiku', target: '' },
    ],
  },
  codex: {
    label: 'Codex',
    models: [
      { value: '', label: '跟随 Codex 配置', target: '' },
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    models: [
      { value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', target: 'deepseek-v4-flash' },
    ],
  },
});

function cleanText(value, maxLength = 200) {
  return String(value == null ? '' : value).trim().slice(0, maxLength);
}

function normalizeEngineId(engine) {
  return cleanText(engine, 50).toLowerCase() || DEFAULT_ENGINE;
}

function normalizeModelEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const value = cleanText(entry.value);
  const target = cleanText(entry.target);
  const label = cleanText(entry.label, 80) || target || value || '默认模型';
  const provider = cleanText(entry.provider, 80);
  return { value, label, target, provider };
}

function normalizeProviderCatalog(providers) {
  if (!Array.isArray(providers)) return [];
  const seen = new Set();
  return providers.reduce((result, item) => {
    if (!item || typeof item !== 'object') return result;
    const id = cleanText(item.id, 80).replace(/[^A-Za-z0-9_-]/g, '_');
    const baseUrl = cleanText(item.baseUrl, 500).replace(/\/+$/, '');
    const protocol = Object.values(PROVIDER_PROTOCOL).includes(item.protocol)
      ? item.protocol
      : PROVIDER_PROTOCOL.OPENAI_RESPONSES;
    if (!id || seen.has(id)) return result;
    seen.add(id);
    result.push({
      id,
      label: cleanText(item.label, 80) || id,
      baseUrl,
      protocol,
    });
    return result;
  }, []);
}

function mergeEngineModels(engine, configuredModels) {
  const builtins = DEFAULT_MODEL_CATALOG[engine]?.models || [];
  const configured = Array.isArray(configuredModels)
    ? configuredModels.map(normalizeModelEntry).filter(Boolean)
    : [];
  const configuredByValue = new Map(configured.map((model) => [model.value, model]));
  const merged = builtins.map((model) => ({ ...model, ...(configuredByValue.get(model.value) || {}) }));
  const builtinValues = new Set(builtins.map((model) => model.value));
  for (const model of configured) {
    if (!builtinValues.has(model.value)) merged.push(model);
  }
  const seen = new Set();
  return merged.filter((model) => {
    if (seen.has(model.value)) return false;
    seen.add(model.value);
    return true;
  });
}

function normalizeModelCatalog(catalog) {
  const source = catalog && typeof catalog === 'object' ? catalog : {};
  const engineIds = new Set([...Object.keys(DEFAULT_MODEL_CATALOG), ...Object.keys(source)]);
  const normalized = {};

  for (const engineId of engineIds) {
    const engine = cleanText(engineId, 50).toLowerCase();
    if (!engine) continue;
    const configured = source[engineId] && typeof source[engineId] === 'object' ? source[engineId] : {};
    const fallback = DEFAULT_MODEL_CATALOG[engine] || {};
    const models = mergeEngineModels(engine, configured.models);
    if (!models.length) continue;
    normalized[engine] = {
      label: cleanText(configured.label, 50) || fallback.label || engine,
      models,
    };
  }

  return normalized;
}

function resolveConfiguredModel(config, engine, selectedModel) {
  return resolveModelRuntime(config, engine, selectedModel).model;
}

function resolveModelRuntime(config, engine, selectedModel) {
  const normalizedEngine = normalizeEngineId(engine);
  let selected = cleanText(selectedModel);
  if (!selected && normalizeEngineId(config?.defaultEngine) === normalizedEngine) {
    selected = cleanText(config?.defaultModel);
  }
  const catalog = normalizeModelCatalog(config?.modelCatalog);
  const profile = catalog[normalizedEngine]?.models.find((model) => model.value === selected);
  const providerId = cleanText(profile?.provider, 80);
  const providers = normalizeProviderCatalog(config?.modelProviders);
  return {
    model: cleanText(profile?.target) || selected || null,
    provider: providers.find((provider) => provider.id === providerId && provider.baseUrl) || null,
  };
}

module.exports = {
  DEFAULT_MODEL_CATALOG,
  PROVIDER_PROTOCOL,
  normalizeModelCatalog,
  normalizeProviderCatalog,
  resolveConfiguredModel,
  resolveModelRuntime,
};
