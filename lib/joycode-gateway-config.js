'use strict';

/**
 * JoyCode 网关模型发现与 catalog 构建
 *
 * 通过 joycode-cli models --json 获取可用模型列表，
 * 构建 providers + models（模型名拼接 -joycode 后缀），
 * 合并到 msg-agent 配置中。
 */

const { execFile: execFileAsync } = require('child_process');
const {
  MODEL_SOURCE,
  PROVIDER_PROTOCOL,
  normalizeModelConfiguration,
  normalizeProviderCatalog,
} = require('./model-config');

const { buildJoycodeEnv, resolveJoycodeCandidates } = require('./joycode');
const { codexSpawnOptions } = require('./codex-runtime');
const { clearJoyCodeLoginCache } = require('./joycode-gateway');

const JOYCODE_GATEWAY_SOURCE = MODEL_SOURCE.JOYCODE_GATEWAY;
const MODEL_SUFFIX = '-joycode';
const JOYCODE_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
let pendingLogin = null;

function loginJoyCodeGateway(options = {}) {
  if (pendingLogin) return pendingLogin;
  const candidate = (options.candidates || resolveJoycodeCandidates())[0];
  if (!candidate) return Promise.reject(new Error('未找到 joycode-cli，请先在设置中安装 JoyCode 引擎。'));
  const run = options.execFile || execFileAsync;
  pendingLogin = new Promise((resolve, reject) => {
    run(candidate, ['login'], codexSpawnOptions(candidate, {
      env: buildJoycodeEnv(process.env, candidate),
      timeout: JOYCODE_LOGIN_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }, options.platform || process.platform), (error) => {
      if (error) {
        reject(new Error(error.killed
          ? 'JoyCode 登录等待超时，请重新打开登录页，或完成登录后再次同步。'
          : 'JoyCode 登录未完成，请重试；也可在终端运行 joycode-cli login。'));
        return;
      }
      clearJoyCodeLoginCache();
      resolve();
    });
  }).finally(() => { pendingLogin = null; });
  return pendingLogin;
}

// GPT 系列模型走 Responses 协议（GPT-5.6 Sol / GPT-6 Sol / GPT-6 Astra 等）
// Claude 系列走 Responses 协议（如 Claude-Opus-5-hq）
// 其余模型走 Chat Completions 协议
const CHAT_PROTOCOL_PATTERNS = [
  /^kimi/i,
  /^deepseek/i,
  /^glm/i,
  /^minimax/i,
  /^doubao/i,
  /^joyai/i,
];

function inferProtocol(modelId) {
  const id = String(modelId || '');
  // DeepSeek 的 JD 网关型号（如 JD-DeepSeek-V4.1-Flash-1214）也走 Chat Completions。
  // 该前缀需在 GPT/Claude 默认走 Responses 之前判断，否则协议错配会触发网关 1032。
  if (/^JD-DeepSeek/i.test(id) || CHAT_PROTOCOL_PATTERNS.some((pattern) => pattern.test(id))) {
    return PROVIDER_PROTOCOL.OPENAI_CHAT;
  }
  // GPT 系列、Claude 系列等其他模型走 Responses
  return PROVIDER_PROTOCOL.OPENAI_RESPONSES;
}

/**
 * 从 joycode-cli models --json 获取模型列表。
 *
 * 返回格式（joycode-cli 1.0.10）:
 * {
 *   official: [{ model: "GPT-6 Sol", label: "GPT-6 Sol", channel: "official" }, ...],
 *   custom: []
 * }
 */
async function fetchJoyCodeCliModels(options = {}) {
  const candidates = options.candidates || resolveJoycodeCandidates();
  const run = options.execFile || execFileAsync;
  const errors = [];

  for (const candidate of candidates) {
    try {
      const stdout = await new Promise((resolve, reject) => {
        run(candidate, ['models', '--json'], codexSpawnOptions(candidate, {
          env: buildJoycodeEnv(process.env, candidate),
          encoding: 'utf8',
          timeout: 10000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        }, options.platform || process.platform), (error, output) => error ? reject(error) : resolve(output));
      });
      const parsed = JSON.parse(stdout);
      const official = Array.isArray(parsed.official) ? parsed.official : parsed.official_models;
      if (Array.isArray(official) && official.length) {
        return official.map((item) => ({
          model: typeof item === 'string' ? item : (item.model || item.id || item.name),
          label: typeof item === 'string' ? item : (item.label || item.model || item.name),
        })).filter((item) => item.model);
      }
      throw new Error('未获取到 JoyCode 官方模型，请检查登录状态、模型权限或网络后重试。');
    } catch (error) {
      errors.push(`${candidate}: ${error.message}`);
    }
  }
  throw new Error(`joycode-cli models 读取失败: ${errors.join('; ')}`);
}

/**
 * 构建 JoyCode 网关的 providers 和模型 catalog。
 *
 * @param {Object} options
 * @param {Array} [options.fallbackModels] - 从 joycode-config 获取的官方模型列表（回退用）
 * @param {string} [options.joyCodeStateDb] - 自定义 state.vscdb 路径（已不用，保留兼容）
 */
async function buildJoyCodeGatewayCatalog(options = {}) {
  let models = null;

  // 优先使用直接传入的模型列表（测试用）
  if (Array.isArray(options.models) && options.models.length) {
    models = options.models;
  }

  // 其次通过 joycode-cli models --json 获取
  if (!models && !options.skipCliFetch) {
    try {
      models = await fetchJoyCodeCliModels(options);
    } catch (error) {
      // 回退到外部传入的模型列表
      if (Array.isArray(options.fallbackModels) && options.fallbackModels.length) {
        models = options.fallbackModels.map((item) => ({
          model: item.model || item,
          label: item.label || item.model || item,
        }));
        models = models.filter((m) => m.model);
      } else {
        throw error;
      }
    }
  }

  if (!models || !models.length) {
    return {
      providers: [],
      models: [],
      unsupported: [],
      available: false,
    };
  }

  // joycode-cli models --json 返回的模型名已是网关识别的名称，
  // 不再需要别名转换。
  const providerId = 'joycode_gateway';
  const providers = [{
    id: providerId,
    label: 'JoyCode 网关',
    baseUrl: 'http://127.0.0.1:0/v1', // 占位，实际由运行时代理替换
    protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES,
    source: JOYCODE_GATEWAY_SOURCE,
  }];

  const catalogModels = models.map((item) => {
    const originalId = String(item.model).trim();
    const label = String(item.label || item.model || originalId).trim();
    const value = originalId.endsWith(MODEL_SUFFIX) ? originalId : `${originalId}${MODEL_SUFFIX}`;
    const protocol = inferProtocol(originalId);
    return {
      value,
      label: `${label} (JoyCode)`,
      target: originalId,
      provider: providerId,
      providerIds: [providerId],
      source: JOYCODE_GATEWAY_SOURCE,
      protocol,
      id: value,
      engine: 'codex',
    };
  });

  return {
    providers,
    models: catalogModels,
    unsupported: [],
    available: true,
  };
}

/**
 * 将 JoyCode 网关 catalog 合并到现有配置中。
 */
function mergeJoyCodeGatewayCatalog(config, managed, syncedAt = Date.now()) {
  const current = normalizeModelConfiguration(config || {});

  const modelProviders = [
    ...normalizeProviderCatalog(current.modelProviders)
      .filter((provider) => provider.source !== JOYCODE_GATEWAY_SOURCE),
    ...managed.providers,
  ];

  const existingAuthorized = (current.jdGateway?.authorizedModels || [])
    .filter((model) => model.source !== JOYCODE_GATEWAY_SOURCE);
  const authorizedModels = [...existingAuthorized, ...managed.models];

  const nextIds = new Set(authorizedModels.map((model) => model.id));
  const currentSelected = current.modelCatalog?.codex?.models
    ?.find((model) => model.value === (current.defaultModel || ''));
  const currentRef = currentSelected?.modelRef || currentSelected?.value;

  const candidate = {
    ...current,
    modelProviders,
    jdGateway: {
      ...(current.jdGateway || {}),
      authorizedModels,
    },
    joycodeGateway: {
      ...(current.joycodeGateway || {}),
      lastSyncedAt: syncedAt,
      available: managed.available,
      modelCount: managed.models.length,
    },
  };

  if (currentSelected?.source === JOYCODE_GATEWAY_SOURCE && !nextIds.has(currentRef)) {
    const replacement = authorizedModels.find((model) => model.source === JOYCODE_GATEWAY_SOURCE);
    if (replacement) {
      candidate.engineModelConfig = {
        ...(candidate.engineModelConfig || {}),
        codex: [
          ...new Set([
            ...(candidate.engineModelConfig?.codex || []),
            replacement.id,
          ]),
        ],
      };
      candidate.defaultModel = replacement.value;
    }
  }

  return normalizeModelConfiguration(candidate);
}

module.exports = {
  JOYCODE_GATEWAY_SOURCE,
  MODEL_SUFFIX,
  buildJoyCodeGatewayCatalog,
  mergeJoyCodeGatewayCatalog,
  fetchJoyCodeCliModels,
  loginJoyCodeGateway,
  JOYCODE_LOGIN_TIMEOUT_MS,
  inferProtocol,
};
