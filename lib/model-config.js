'use strict';

const { normalizeJoycodeConfig } = require('./joycode-config');
const { CODEBUDDY_MODELS } = require('./codebuddy-config');

const DEFAULT_ENGINE = 'claude';
const MODEL_CONFIG_VERSION = 1;

const PROVIDER_PROTOCOL = Object.freeze({
  ANTHROPIC: 'anthropic',
  OPENAI_RESPONSES: 'openai-responses',
  OPENAI_CHAT: 'openai-chat',
});

const MODEL_SOURCE = Object.freeze({
  CUSTOM: 'custom',
  JD_GATEWAY: 'jd-model-gateway',
  JOYCODE_GATEWAY: 'joycode-gateway',
});

const CLAUDE_MODEL_SLOTS = Object.freeze([
  { key: 'default', value: '', label: '默认模型' },
  { key: 'sonnet', value: 'sonnet', label: 'Sonnet' },
  { key: 'opus', value: 'opus', label: 'Opus' },
  { key: 'haiku', value: 'haiku', label: 'Haiku' },
]);

// 这些引擎(codex、joycode-cli、codebuddy)的模型列表里有一个「跟随 CLI 配置」空占位，
// 它不是自定义模型，迁移时必须跳过，否则会被收成一条无 target 的脏数据。
const CLI_FOLLOW_ENGINES = Object.freeze(['codex', 'joycode', 'codebuddy']);
const SUPPORTED_MODEL_ENGINES = Object.freeze(['claude', 'codex', 'deepseek']);

const DEFAULT_CUSTOM_MODELS = Object.freeze([
  {
    id: 'deepseek-v4-flash',
    value: 'deepseek-v4-flash',
    label: 'DeepSeek V4 Flash',
    target: 'deepseek-v4-flash',
    protocol: PROVIDER_PROTOCOL.OPENAI_CHAT,
    provider: '',
    providerIds: [],
    source: MODEL_SOURCE.CUSTOM,
  },
]);

const DEFAULT_ENGINE_MODEL_CONFIG = Object.freeze({
  claude: Object.freeze({ default: '', sonnet: '', opus: '', haiku: '' }),
  codex: Object.freeze([]),
  deepseek: Object.freeze(['deepseek-v4-flash']),
  joycode: Object.freeze([]),
  codebuddy: Object.freeze([]),
});

const DEFAULT_MODEL_CATALOG = Object.freeze({
  claude: {
    label: 'Claude',
    models: [
      { value: '', label: '默认模型', target: '' },
      { value: 'sonnet', label: 'Sonnet', target: '' },
      { value: 'opus', label: 'Opus', target: '' },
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
    label: 'DSH',
    models: [
      { value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', target: 'deepseek-v4-flash' },
    ],
  },
  joycode: {
    label: 'JoyCode',
    models: [
      { value: '', label: '跟随 JoyCode 配置', target: '' },
    ],
  },
  codebuddy: {
    label: 'CodeBuddy',
    models: [
      { value: '', label: '跟随 CodeBuddy 配置', target: '' },
      ...CODEBUDDY_MODELS.map((model) => ({
        value: model.model,
        label: model.label,
        target: model.model,
        source: 'codebuddy-official',
      })),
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
  const providerIds = [...new Set([
    provider,
    ...(Array.isArray(entry.providerIds) ? entry.providerIds : []),
  ].map((id) => cleanText(id, 80)).filter(Boolean))];
  return {
    value,
    label,
    target,
    provider: providerIds[0] || '',
    providerIds,
    id: cleanText(entry.id, 160),
    modelRef: cleanText(entry.modelRef, 160),
    source: cleanText(entry.source, 80),
    protocol: cleanText(entry.protocol, 80),
    apiType: cleanText(entry.apiType, 100),
    manufacturer: cleanText(entry.manufacturer, 100),
    gatewayProvider: cleanText(entry.gatewayProvider, 100),
    capacities: cleanText(entry.capacities, 300),
    inputTokenLimit: cleanText(entry.inputTokenLimit, 40),
    outputTokenLimit: cleanText(entry.outputTokenLimit, 40),
    charged: entry.charged === true,
    dataCrossDomainType: Number.isFinite(Number(entry.dataCrossDomainType))
      ? Number(entry.dataCrossDomainType)
      : null,
    keyIds: Array.isArray(entry.keyIds)
      ? entry.keyIds.map((id) => cleanText(id, 100)).filter(Boolean)
      : [],
  };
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
      source: cleanText(item.source, 80),
      apiKeyId: Number.isFinite(Number(item.apiKeyId)) ? Number(item.apiKeyId) : null,
      keyId: cleanText(item.keyId, 100),
    });
    return result;
  }, []);
}

function mergeEngineModels(engine, configuredModels, replaceDefaults = false) {
  const builtins = replaceDefaults ? [] : (DEFAULT_MODEL_CATALOG[engine]?.models || []);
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
    const replaceDefaults = configured.replaceDefaults === true;
    const models = mergeEngineModels(engine, configured.models, replaceDefaults);
    if (!models.length && !replaceDefaults) continue;
    normalized[engine] = {
      label: cleanText(configured.label, 50) || fallback.label || engine,
      models,
      ...(replaceDefaults ? { replaceDefaults: true } : {}),
    };
  }
  return normalized;
}

function inferModelProtocol(model, engine, providers) {
  if (Object.values(PROVIDER_PROTOCOL).includes(model.protocol)) return model.protocol;
  const provider = providers.find((item) => item.id === model.provider);
  if (provider) return provider.protocol;
  if (engine === 'claude') return PROVIDER_PROTOCOL.ANTHROPIC;
  if (engine === 'deepseek') return PROVIDER_PROTOCOL.OPENAI_CHAT;
  return PROVIDER_PROTOCOL.OPENAI_RESPONSES;
}

function modelIdentity(model) {
  return [model.source, model.protocol, model.provider, model.target || model.value].join('|');
}

function createCustomModelId(engine, model, usedIds) {
  const base = cleanText(`custom_${engine}_${model.value || model.target || 'model'}`, 160)
    .replace(/[^A-Za-z0-9_-]/g, '_');
  let id = base || `custom_${engine}_model`;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${base}_${suffix}`;
    suffix += 1;
  }
  return id;
}

function normalizeAuthorizedModels(models) {
  const seen = new Set();
  return (Array.isArray(models) ? models : []).reduce((result, item) => {
    const model = normalizeModelEntry(item);
    if (!model) return result;
    const engine = normalizeEngineId(item.engine || (model.protocol === PROVIDER_PROTOCOL.ANTHROPIC ? 'claude' : 'codex'));
    const id = cleanText(item.id || item.modelRef || model.value, 160);
    if (!id || seen.has(id)) return result;
    seen.add(id);
    result.push({
      ...model,
      id,
      value: model.value || id,
      engine,
      source: cleanText(item.source, 40) || MODEL_SOURCE.JD_GATEWAY,
    });
    return result;
  }, []);
}

function collectAuthorizedModels(catalog) {
  return normalizeAuthorizedModels(Object.entries(catalog || {}).flatMap(([engine, entry]) => (
    (entry?.models || [])
      .filter((model) => model.source === MODEL_SOURCE.JD_GATEWAY)
      .map((model) => ({ ...model, id: model.modelRef || model.id || model.value, engine }))
  )));
}

function collectCustomModels(catalog, providers) {
  const usedIds = new Set();
  const identities = new Set();
  const result = [];
  for (const [engine, entry] of Object.entries(catalog || {})) {
    if (engine === 'codebuddy') continue;
    for (const item of entry?.models || []) {
      const model = normalizeModelEntry(item);
      if (!model || model.source === MODEL_SOURCE.JD_GATEWAY) continue;
      const isClaudePlaceholder = engine === 'claude'
        && CLAUDE_MODEL_SLOTS.some((slot) => slot.value === model.value)
        && !model.target && !model.provider;
      const isCodexPlaceholder = CLI_FOLLOW_ENGINES.includes(engine)
        && !model.value && !model.target && !model.provider;
      if (isClaudePlaceholder || isCodexPlaceholder) continue;
      const protocol = inferModelProtocol(model, engine, providers);
      const normalized = { ...model, protocol, source: MODEL_SOURCE.CUSTOM };
      const identity = modelIdentity(normalized);
      if (identities.has(identity)) continue;
      const id = cleanText(model.modelRef || model.id, 160) || createCustomModelId(engine, model, usedIds);
      usedIds.add(id);
      identities.add(identity);
      result.push({ ...normalized, id, value: model.value || id });
    }
  }
  return result;
}

function normalizeCustomModels(models, providers) {
  const seen = new Set();
  return (Array.isArray(models) ? models : []).reduce((result, item) => {
    const model = normalizeModelEntry(item);
    if (!model) return result;
    const id = cleanText(item.id || item.modelRef || model.value, 160);
    const target = model.target || model.value;
    if (!id || !target || seen.has(id)) return result;
    seen.add(id);
    result.push({
      ...model,
      id,
      value: model.value || id,
      target,
      protocol: inferModelProtocol(model, '', providers),
      source: MODEL_SOURCE.CUSTOM,
    });
    return result;
  }, []);
}

function bindDefaultGatewayProvider(model, providers) {
  if (model.provider || model.providerIds.length) return model;
  const providerIds = providers
    .filter((provider) => provider.source === MODEL_SOURCE.JD_GATEWAY && provider.protocol === model.protocol)
    .map((provider) => provider.id);
  if (!providerIds.length) return model;
  return { ...model, provider: providerIds[0], providerIds };
}

function supportsEngine(model, engine) {
  return SUPPORTED_MODEL_ENGINES.includes(normalizeEngineId(engine))
    && Object.values(PROVIDER_PROTOCOL).includes(model?.protocol);
}

function findModelRef(model, models) {
  if (!model) return '';
  const directRef = cleanText(model.modelRef || model.id, 160);
  if (directRef && models.some((item) => item.id === directRef)) return directRef;
  const normalized = normalizeModelEntry(model);
  const match = models.find((item) => (
    item.source === normalized.source
    && item.protocol === normalized.protocol
    && item.provider === normalized.provider
    && (item.target || item.value) === (normalized.target || normalized.value)
  )) || models.find((item) => item.value === normalized.value);
  return match?.id || '';
}

function normalizeReferences(refs, models, engine) {
  const valid = new Set(models.filter((model) => supportsEngine(model, engine)).map((model) => model.id));
  return [...new Set((Array.isArray(refs) ? refs : [])
    .map((ref) => cleanText(ref, 160))
    .filter((ref) => valid.has(ref)))];
}

function migrateEngineModelConfig(config, catalog, models) {
  const claudeModels = catalog.claude?.models || [];
  const claude = Object.fromEntries(CLAUDE_MODEL_SLOTS.map((slot) => {
    let model = claudeModels.find((item) => item.value === slot.value);
    if (slot.key === 'default' && config.defaultEngine === 'claude' && config.defaultModel) {
      model = claudeModels.find((item) => item.value === config.defaultModel) || model;
    }
    return [slot.key, findModelRef(model, models)];
  }));
  return {
    claude,
    codex: normalizeReferences((catalog.codex?.models || []).map((model) => findModelRef(model, models)), models, 'codex'),
    deepseek: normalizeReferences((catalog.deepseek?.models || []).map((model) => findModelRef(model, models)), models, 'deepseek'),
    joycode: normalizeReferences((catalog.joycode?.models || []).map((model) => findModelRef(model, models)), models, 'joycode'),
    codebuddy: [],
  };
}

function normalizeEngineModelConfig(config, catalog, models, hasSchema) {
  if (!hasSchema) return migrateEngineModelConfig(config, catalog, models);
  const source = config.engineModelConfig || {};
  const claudeSource = source.claude || {};
  const validClaude = new Set(models.filter((model) => supportsEngine(model, 'claude')).map((model) => model.id));
  return {
    claude: Object.fromEntries(CLAUDE_MODEL_SLOTS.map((slot) => {
      const ref = cleanText(claudeSource[slot.key], 160);
      return [slot.key, validClaude.has(ref) ? ref : ''];
    })),
    codex: normalizeReferences(source.codex, models, 'codex'),
    deepseek: normalizeReferences(source.deepseek, models, 'deepseek'),
    joycode: normalizeReferences(source.joycode, models, 'joycode'),
    codebuddy: [],
  };
}

function mappedModel(model, value, label) {
  if (!model) return { value, label, target: '' };
  return {
    ...model,
    value,
    label: model.label || model.target || label,
    target: model.target || model.value,
    modelRef: model.id,
  };
}

function buildConfiguredCatalog(models, engineModelConfig, joycodeConfig = {}) {
  const byId = new Map(models.map((model) => [model.id, model]));
  const claudeConfig = engineModelConfig.claude || {};
  const claudeModels = CLAUDE_MODEL_SLOTS.map((slot) => (
    mappedModel(byId.get(claudeConfig[slot.key]), slot.value, slot.label)
  ));
  const selectedModels = (engine) => (engineModelConfig[engine] || [])
    .map((ref) => byId.get(ref))
    .filter((model) => model && supportsEngine(model, engine))
    .map((model) => mappedModel(model, model.value || model.id, model.label));
  return normalizeModelCatalog({
    claude: { label: 'Claude', models: claudeModels, replaceDefaults: true },
    codex: {
      label: 'Codex',
      models: [{ value: '', label: '跟随 Codex 配置', target: '' }, ...selectedModels('codex')],
      replaceDefaults: true,
    },
    deepseek: { label: 'DSH', models: selectedModels('deepseek'), replaceDefaults: true },
    joycode: {
      label: 'JoyCode',
      models: [
        { value: '', label: '跟随 JoyCode 配置', target: '' },
        ...normalizeJoycodeConfig(joycodeConfig).official_models.map((model) => ({
          value: model.model, target: model.model, label: model.label, source: 'joycode-official',
        })),
      ],
      replaceDefaults: true,
    },
    codebuddy: {
      label: 'CodeBuddy',
      models: [
        { value: '', label: '跟随 CodeBuddy 配置', target: '' },
        ...CODEBUDDY_MODELS.map((model) => ({
          value: model.model,
          target: model.model,
          label: model.label,
          source: 'codebuddy-official',
        })),
      ],
      replaceDefaults: true,
    },
  });
}

function normalizeModelConfiguration(config) {
  const providers = normalizeProviderCatalog(config?.modelProviders);
  const legacyCatalog = normalizeModelCatalog(config?.modelCatalog);
  const hasSchema = Number(config?.modelConfigVersion) >= MODEL_CONFIG_VERSION;
  const storedAuthorized = config?.jdGateway?.authorizedModels;
  const authorizedModels = normalizeAuthorizedModels(
    Array.isArray(storedAuthorized) ? storedAuthorized : collectAuthorizedModels(legacyCatalog),
  );
  const normalizedCustomModels = (hasSchema
    ? normalizeCustomModels(config?.customModels, providers)
    : normalizeCustomModels(collectCustomModels(legacyCatalog, providers), providers))
    .map((model) => bindDefaultGatewayProvider(model, providers));
  const managedProviderIds = new Set(providers
    .filter((provider) => provider.source === MODEL_SOURCE.JD_GATEWAY || provider.source === MODEL_SOURCE.JOYCODE_GATEWAY)
    .map((provider) => provider.id));
  const referenceAliases = new Map();
  const customModels = normalizedCustomModels.filter((model) => {
    if (!managedProviderIds.has(model.provider)) return true;
    const authorized = authorizedModels.find((item) => (
      (item.target || item.value) === (model.target || model.value)
      && item.providerIds.includes(model.provider)
    ));
    if (authorized) referenceAliases.set(model.id, authorized.id);
    return !authorized;
  });
  const remapReference = (ref) => referenceAliases.get(ref) || ref;
  const rawEngineConfig = config?.engineModelConfig || {};
  const remappedConfig = {
    ...config,
    defaultModel: remapReference(config?.defaultModel || ''),
    engineModelConfig: {
      ...rawEngineConfig,
      claude: Object.fromEntries(CLAUDE_MODEL_SLOTS.map((slot) => [
        slot.key,
        remapReference(rawEngineConfig.claude?.[slot.key] || ''),
      ])),
      codex: (rawEngineConfig.codex || []).map(remapReference),
      deepseek: (rawEngineConfig.deepseek || []).map(remapReference),
      joycode: (rawEngineConfig.joycode || []).map(remapReference),
      codebuddy: [],
    },
  };
  const models = [...authorizedModels, ...customModels];
  const engineModelConfig = normalizeEngineModelConfig(remappedConfig, legacyCatalog, models, hasSchema);
  const joycodeConfig = normalizeJoycodeConfig(config?.joycodeConfig);
  const modelCatalog = buildConfiguredCatalog(models, engineModelConfig, joycodeConfig);
  let defaultEngine = normalizeEngineId(remappedConfig.defaultEngine);
  let defaultModel = cleanText(remappedConfig.defaultModel);
  if (!hasSchema && defaultEngine === 'claude' && defaultModel && engineModelConfig.claude.default) {
    defaultModel = '';
  }
  const defaultModels = modelCatalog[defaultEngine]?.models || [];
  if (!defaultModels.some((model) => model.value === defaultModel)) {
    defaultModel = defaultModels[0]?.value || '';
  }
  return {
    modelConfigVersion: MODEL_CONFIG_VERSION,
    modelProviders: providers,
    customModels,
    engineModelConfig,
    modelCatalog,
    joycodeConfig,
    defaultEngine,
    defaultModel,
    jdGateway: {
      ...(config?.jdGateway || {}),
      authorizedModels,
    },
    joycodeGateway: {
      lastSyncedAt: 0,
      available: false,
      modelCount: 0,
      ...(config?.joycodeGateway || {}),
    },
  };
}

function resolveConfiguredModel(config, engine, selectedModel) {
  return resolveModelRuntime(config, engine, selectedModel).model;
}

function resolveModelRuntime(config, engine, selectedModel) {
  const normalizedEngine = normalizeEngineId(engine);
  let selected = cleanText(selectedModel);
  if (!selected && ((normalizedEngine !== 'joycode' && normalizedEngine !== 'codebuddy') || selectedModel == null)
    && normalizeEngineId(config?.defaultEngine) === normalizedEngine) {
    selected = cleanText(config?.defaultModel);
  }
  const catalog = normalizeModelCatalog(config?.modelCatalog);
  const models = catalog[normalizedEngine]?.models || [];
  const configuredModels = config?.modelCatalog?.[normalizedEngine]?.models;
  const profile = models.find((model) => model.value === selected)
    || (Array.isArray(configuredModels) && configuredModels.length ? models[0] : null);
  if (profile) selected = profile.value;
  const providers = normalizeProviderCatalog(config?.modelProviders);
  const providerIds = [...new Set([
    profile?.provider,
    ...(Array.isArray(profile?.providerIds) ? profile.providerIds : []),
  ].map((id) => cleanText(id, 80)).filter(Boolean))];
  const matchedProviders = providerIds
    .map((providerId) => providers.find((provider) => provider.id === providerId && provider.baseUrl))
    .filter(Boolean);
  return {
    model: cleanText(profile?.target) || selected || null,
    provider: matchedProviders[0] || null,
    providers: matchedProviders,
    profile: profile || null,
  };
}

module.exports = {
  CLAUDE_MODEL_SLOTS,
  DEFAULT_CUSTOM_MODELS,
  DEFAULT_ENGINE_MODEL_CONFIG,
  DEFAULT_MODEL_CATALOG,
  MODEL_CONFIG_VERSION,
  MODEL_SOURCE,
  PROVIDER_PROTOCOL,
  buildConfiguredCatalog,
  normalizeCustomModels,
  normalizeEngineModelConfig,
  normalizeModelCatalog,
  normalizeModelConfiguration,
  normalizeProviderCatalog,
  resolveConfiguredModel,
  resolveModelRuntime,
  supportsEngine,
};
