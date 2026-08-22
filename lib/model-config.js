'use strict';

const DEFAULT_ENGINE = 'claude';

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
  return { value, label, target };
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
  const normalizedEngine = normalizeEngineId(engine);
  let selected = cleanText(selectedModel);
  if (!selected && normalizeEngineId(config?.defaultEngine) === normalizedEngine) {
    selected = cleanText(config?.defaultModel);
  }
  const catalog = normalizeModelCatalog(config?.modelCatalog);
  const profile = catalog[normalizedEngine]?.models.find((model) => model.value === selected);
  return cleanText(profile?.target) || selected || null;
}

module.exports = {
  DEFAULT_MODEL_CATALOG,
  normalizeModelCatalog,
  resolveConfiguredModel,
};
