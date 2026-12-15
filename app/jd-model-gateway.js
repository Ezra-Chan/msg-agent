'use strict';

const {
  PROVIDER_PROTOCOL,
  normalizeModelConfiguration,
  normalizeProviderCatalog,
} = require('../lib/model-config');

const JD_GATEWAY_SOURCE = 'jd-model-gateway';
const JD_GATEWAY_WEB_ORIGIN = 'https://llm-gateway-web.jd.com';
const JD_GATEWAY_CONSOLE_ORIGIN = 'https://llm-gateway-console.jd.com';
const JD_GATEWAY_API_PREFIX = `${JD_GATEWAY_WEB_ORIGIN}/api`;
const JD_GATEWAY_OPENAI_BASE_URL = 'http://llm-gw.jd.local/v1';
const JD_GATEWAY_ANTHROPIC_BASE_URL = 'http://llm-gw.jd.local/anthropic/v1';
const GATEWAY_SUCCESS_CODE = 200;
const API_KEY_STATE = Object.freeze({ DISABLED: 0, ENABLED: 1 });
const API_KEY_SCENE = Object.freeze({
  PERSONAL_OFFICE: Object.freeze({ sceneType: 1, subSceneType: 1 }),
});
const MODEL_STATE = Object.freeze({ ENABLED: 1 });
const MODEL_CHARGE_TYPE = Object.freeze({ CHARGED: 1 });

const API_TYPE_RUNTIME = Object.freeze({
  claude_messages: {
    engine: 'claude',
    protocol: PROVIDER_PROTOCOL.ANTHROPIC,
    baseUrl: JD_GATEWAY_ANTHROPIC_BASE_URL,
  },
  open_ai_responses: {
    engine: 'codex',
    protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES,
    baseUrl: JD_GATEWAY_OPENAI_BASE_URL,
  },
  open_ai_chat_completions: {
    engine: 'codex',
    protocol: PROVIDER_PROTOCOL.OPENAI_CHAT,
    baseUrl: JD_GATEWAY_OPENAI_BASE_URL,
  },
});

function cleanText(value, maxLength = 300) {
  return String(value == null ? '' : value).trim().slice(0, maxLength);
}

function normalizeApiTypes(value) {
  if (Array.isArray(value)) return value.map((item) => cleanText(item, 80)).filter(Boolean);
  return cleanText(value, 500).split(',').map((item) => item.trim()).filter(Boolean);
}

function resolveApiRuntime(apiTypes) {
  const supported = normalizeApiTypes(apiTypes);
  const preferred = ['claude_messages', 'open_ai_responses', 'open_ai_chat_completions']
    .find((apiType) => supported.includes(apiType));
  return preferred ? { apiType: preferred, ...API_TYPE_RUNTIME[preferred] } : null;
}

function providerIdFor(apiKeyId, protocol) {
  return `jd_gateway_${String(apiKeyId).replace(/[^A-Za-z0-9_-]/g, '_')}_${protocol.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

function modelValueFor(identifier, protocol) {
  return `jd_gateway:${protocol}:${identifier}`;
}

function gatewayHeaders() {
  return {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    Origin: JD_GATEWAY_WEB_ORIGIN,
    Referer: `${JD_GATEWAY_WEB_ORIGIN}/`,
    'X-Requested-With': 'XMLHttpRequest',
    'x-proxy-opts': JSON.stringify({
      target: JD_GATEWAY_CONSOLE_ORIGIN,
      pathRewrite: { '^/api/(.*)': '/$1' },
    }),
  };
}

async function requestGateway(fetchJd, path, body) {
  const response = await fetchJd(`${JD_GATEWAY_API_PREFIX}${path}`, {
    method: 'POST',
    headers: gatewayHeaders(),
    body: JSON.stringify(body || {}),
  });
  const payload = await response.json();
  if (!response.ok || Number(payload?.code) !== GATEWAY_SUCCESS_CODE) {
    throw new Error(payload?.message || `京东模型网关请求失败（HTTP ${response.status}）`);
  }
  return payload.data;
}

async function fetchAuthorizedModels(fetchJd) {
  const keyPage = await requestGateway(fetchJd, '/apiKey/list', {
    pageNum: 1,
    pageSize: 100,
    states: Object.values(API_KEY_STATE),
    ...API_KEY_SCENE.PERSONAL_OFFICE,
    sortField: 'create_time',
    sortMethod: 'desc',
  });
  const apiKeys = Array.isArray(keyPage?.datas)
    ? keyPage.datas.filter((item) => (
      Number(item?.state) === API_KEY_STATE.ENABLED
      && Number(item?.sceneType) === API_KEY_SCENE.PERSONAL_OFFICE.sceneType
      && Number(item?.subSceneType) === API_KEY_SCENE.PERSONAL_OFFICE.subSceneType
      && cleanText(item?.key)
    ))
    : [];
  const entries = await Promise.all(apiKeys.map(async (apiKey) => ({
    apiKey,
    models: await requestGateway(fetchJd, '/apiKey/authorize/list', { apiKeyId: apiKey.id }),
  })));
  return entries;
}

function buildManagedCatalog(entries) {
  const providers = new Map();
  const secrets = new Map();
  const modelsByEngine = new Map();
  const unsupported = new Map();

  for (const entry of entries || []) {
    const apiKey = entry?.apiKey || {};
    const apiKeyId = Number(apiKey.id);
    const secret = cleanText(apiKey.key, 1000);
    if (!Number.isFinite(apiKeyId) || !secret) continue;

    for (const model of Array.isArray(entry.models) ? entry.models : []) {
      if (model?.state != null && Number(model.state) !== MODEL_STATE.ENABLED) continue;
      const identifier = cleanText(model?.identifier, 200);
      const runtime = resolveApiRuntime(model?.apiTypes);
      if (!identifier || !runtime) {
        if (identifier) unsupported.set(identifier, cleanText(model?.name, 100) || identifier);
        continue;
      }

      const providerId = providerIdFor(apiKeyId, runtime.protocol);
      if (!providers.has(providerId)) {
        providers.set(providerId, {
          id: providerId,
          label: `京东模型网关 · ${cleanText(apiKey.keyId, 80) || apiKeyId}`,
          baseUrl: runtime.baseUrl,
          protocol: runtime.protocol,
          source: JD_GATEWAY_SOURCE,
          apiKeyId,
          keyId: cleanText(apiKey.keyId, 100),
        });
        secrets.set(providerId, secret);
      }

      if (!modelsByEngine.has(runtime.engine)) modelsByEngine.set(runtime.engine, new Map());
      const engineModels = modelsByEngine.get(runtime.engine);
      const value = modelValueFor(identifier, runtime.protocol);
      const existing = engineModels.get(value);
      const providerIds = existing?.providerIds || [];
      if (!providerIds.includes(providerId)) providerIds.push(providerId);
      engineModels.set(value, {
        value,
        label: cleanText(model.name, 100) || identifier,
        target: identifier,
        provider: providerIds[0],
        providerIds,
        source: JD_GATEWAY_SOURCE,
        protocol: runtime.protocol,
        apiType: runtime.apiType,
        manufacturer: cleanText(model.manufacturer, 100),
        gatewayProvider: cleanText(model.provider, 100),
        capacities: cleanText(model.capacities, 300),
        inputTokenLimit: cleanText(model.inTokenLimit, 40),
        outputTokenLimit: cleanText(model.outTokenLimit, 40),
        charged: Number(model.charged) === MODEL_CHARGE_TYPE.CHARGED,
        dataCrossDomainType: Number.isFinite(Number(model.dataCrossDomainType))
          ? Number(model.dataCrossDomainType)
          : null,
        keyIds: providerIds.map((id) => providers.get(id)?.keyId || String(providers.get(id)?.apiKeyId || '')),
      });
    }
  }

  return {
    providers: [...providers.values()],
    secrets: Object.fromEntries(secrets),
    modelsByEngine: Object.fromEntries([...modelsByEngine].map(([engine, models]) => [engine, [...models.values()]])),
    unsupported: [...unsupported].map(([identifier, label]) => ({ identifier, label })),
  };
}

function mergeManagedCatalog(config, managed, syncedAt = Date.now()) {
  const current = normalizeModelConfiguration(config || {});
  const modelProviders = [
    ...normalizeProviderCatalog(current.modelProviders)
      .filter((provider) => provider.source !== JD_GATEWAY_SOURCE),
    ...managed.providers,
  ];
  const jdModels = Object.entries(managed.modelsByEngine || {}).flatMap(([engine, models]) => (
    models.map((model) => ({ ...model, id: model.value, engine }))
  ));
  const authorizedModels = [
    ...(current.jdGateway?.authorizedModels || []).filter((model) => model.source !== JD_GATEWAY_SOURCE),
    ...jdModels,
  ];
  const currentSelected = current.modelCatalog?.[current.defaultEngine]?.models
    ?.find((model) => model.value === (current.defaultModel || ''));
  const currentRef = currentSelected?.modelRef || currentSelected?.value;
  const nextRefs = new Set(jdModels.map((model) => model.id));
  const candidate = {
    ...current,
    modelProviders,
    jdGateway: {
      ...(current.jdGateway || {}),
      autoFailover: current.jdGateway?.autoFailover !== false,
      lastSyncedAt: syncedAt,
      keyCount: new Set(managed.providers.map((provider) => provider.apiKeyId)).size,
      modelCount: jdModels.length,
      unsupportedCount: managed.unsupported.length,
      authorizedModels,
    },
  };
  if (currentSelected?.source === JD_GATEWAY_SOURCE && !nextRefs.has(currentRef)) {
    const replacement = jdModels[0];
    if (replacement) {
      candidate.engineModelConfig = {
        ...(current.engineModelConfig || {}),
        ...(replacement.engine === 'claude'
          ? {
            claude: {
              ...(current.engineModelConfig?.claude || {}),
              default: replacement.id,
            },
          }
          : {
            [replacement.engine]: [
              ...new Set([...(current.engineModelConfig?.[replacement.engine] || []), replacement.id]),
            ],
          }),
      };
      candidate.defaultEngine = replacement.engine;
      candidate.defaultModel = replacement.engine === 'claude' ? '' : replacement.value;
    }
  }
  return normalizeModelConfiguration(candidate);
}

module.exports = {
  API_KEY_SCENE,
  API_TYPE_RUNTIME,
  JD_GATEWAY_SOURCE,
  buildManagedCatalog,
  fetchAuthorizedModels,
  gatewayHeaders,
  mergeManagedCatalog,
  modelValueFor,
  providerIdFor,
  requestGateway,
  resolveApiRuntime,
};
