'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MODEL_CONFIG_VERSION,
  normalizeModelCatalog,
  normalizeModelConfiguration,
  resolveConfiguredModel,
  resolveModelRuntime,
} = require('../lib/model-config');

test('Claude 三种内置别名可映射到具体模型', () => {
  const config = {
    defaultEngine: 'claude',
    defaultModel: 'sonnet',
    modelCatalog: {
      claude: {
        models: [
          { value: 'opus', label: 'Opus', target: 'claude-opus-custom' },
          { value: 'sonnet', label: 'Sonnet', target: 'claude-sonnet-custom' },
          { value: 'haiku', label: 'Haiku', target: 'claude-haiku-custom' },
        ],
      },
    },
  };

  assert.equal(resolveConfiguredModel(config, 'claude', 'opus'), 'claude-opus-custom');
  assert.equal(resolveConfiguredModel(config, 'claude', null), 'claude-sonnet-custom');
  assert.equal(resolveConfiguredModel(config, 'claude', 'haiku'), 'claude-haiku-custom');
});

test('Codex 自定义模型直接解析为配置的模型 ID', () => {
  const config = {
    defaultEngine: 'codex',
    defaultModel: 'gpt-5.2-codex',
    modelCatalog: {
      codex: {
        replaceDefaults: true,
        models: [
          { value: 'gpt-5.2-codex', label: 'Codex 5.2', target: 'gpt-5.2-codex', provider: 'custom' },
        ],
      },
    },
    modelProviders: [{ id: 'custom', label: 'Custom', baseUrl: 'https://example.com/v1', protocol: 'openai-responses' }],
  };

  assert.equal(resolveConfiguredModel(config, 'codex', null), 'gpt-5.2-codex');
  assert.equal(resolveConfiguredModel(config, 'codex', 'gpt-5.2-codex'), 'gpt-5.2-codex');
  assert.equal(resolveModelRuntime(config, 'codex', null).provider.id, 'custom');
});

test('模型目录保留内置项并允许扩展新引擎', () => {
  const catalog = normalizeModelCatalog({
    claude: { models: [{ value: 'opus', label: 'Opus', target: 'mapped-opus' }] },
    future: { label: 'Future', models: [{ value: 'fast', label: 'Fast', target: 'future-fast' }] },
  });

  assert.deepEqual(catalog.claude.models.map((model) => model.value), ['', 'sonnet', 'opus', 'haiku']);
  assert.equal(catalog.claude.models.find((model) => model.value === 'opus').target, 'mapped-opus');
  assert.equal(catalog.future.models[0].target, 'future-fast');
  assert.equal(resolveConfiguredModel({ defaultEngine: 'future', defaultModel: 'fast', modelCatalog: catalog }, 'future'), 'future-fast');
});

test('未登记的模型仍按原始模型 ID 透传', () => {
  assert.equal(resolveConfiguredModel({}, 'codex', 'custom-model'), 'custom-model');
  assert.equal(resolveConfiguredModel({}, 'claude', ''), null);
  assert.equal(resolveConfiguredModel({ defaultEngine: 'claude', defaultModel: 'sonnet' }, 'codex', null), null);
});

test('CodeBuddy 内置模型目录合并 WorkBuddy 与 CodeBuddy 模型且不进入自定义模型池', () => {
  const normalized = normalizeModelConfiguration({
    modelConfigVersion: MODEL_CONFIG_VERSION,
    defaultEngine: 'codebuddy',
    defaultModel: '',
  });
  const models = normalized.modelCatalog.codebuddy.models;
  const values = models.map((model) => model.value);

  assert.equal(models.length, 49);
  assert.equal(new Set(values).size, 49);
  assert.deepEqual(values.slice(0, 3), ['', 'auto', 'max-model']);
  assert.equal(models.find((model) => model.value === 'kimi-k3.2-flash').label, 'Kimi-K3.2-Flash');
  assert.equal(models.find((model) => model.value === 'qwen4-max').label, 'Qwen4-Max');
  assert.equal(models.find((model) => model.value === 'fast-model').label, 'Fast');
  assert.equal(normalized.customModels.length, 0);
  assert.equal(resolveModelRuntime(normalized, 'codebuddy', 'fast-model').model, 'fast-model');
  assert.equal(resolveModelRuntime(normalized, 'codebuddy', 'kimi-k3.2-flash').model, 'kimi-k3.2-flash');
  assert.equal(resolveModelRuntime(normalized, 'codebuddy', '').model, null);
});

test('DeepSeek 内置模型可绑定 OpenAI Chat Provider', () => {
  const config = {
    defaultEngine: 'deepseek',
    defaultModel: 'deepseek-v4-flash',
    modelProviders: [{ id: 'deepseek-api', label: 'DeepSeek API', baseUrl: 'https://api.deepseek.com', protocol: 'openai-chat' }],
    modelCatalog: {
      deepseek: {
        models: [{ value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', target: 'deepseek-v4-flash', provider: 'deepseek-api' }],
      },
    },
  };

  const runtime = resolveModelRuntime(config, 'deepseek', null);
  assert.equal(runtime.model, 'deepseek-v4-flash');
  assert.equal(runtime.provider.id, 'deepseek-api');
  assert.equal(runtime.provider.protocol, 'openai-chat');
});

test('DeepSeek 内置模型可映射为 Provider 的实际模型 ID', () => {
  const config = {
    defaultEngine: 'deepseek',
    defaultModel: 'deepseek-v4-flash',
    modelCatalog: {
      deepseek: {
        models: [{
          value: 'deepseek-v4-flash',
          label: 'GPT 5.6 Sol',
          target: 'GPT-5.6-Sol-joybuilder',
          provider: 'deepseek-api',
        }],
      },
    },
    modelProviders: [{ id: 'deepseek-api', label: 'DeepSeek API', baseUrl: 'https://example.com/v1', protocol: 'openai-responses' }],
  };

  const runtime = resolveModelRuntime(config, 'deepseek', null);
  assert.equal(runtime.model, 'GPT-5.6-Sol-joybuilder');
  assert.equal(runtime.provider.id, 'deepseek-api');
});

test('旧模型目录迁移为统一模型池和引擎选择配置', () => {
  const normalized = normalizeModelConfiguration({
    defaultEngine: 'codex',
    defaultModel: 'jd_gateway:openai-responses:gpt-5',
    modelProviders: [
      { id: 'jd-key', label: 'JD', baseUrl: 'http://llm-gw.jd.local/v1', protocol: 'openai-responses', source: 'jd-model-gateway' },
      { id: 'custom-provider', label: 'Custom', baseUrl: 'https://example.com/v1', protocol: 'openai-chat' },
    ],
    modelCatalog: {
      codex: {
        models: [
          {
            value: 'jd_gateway:openai-responses:gpt-5',
            label: 'GPT 5',
            target: 'gpt-5',
            provider: 'jd-key',
            source: 'jd-model-gateway',
            protocol: 'openai-responses',
          },
          { value: 'custom-chat', label: 'Custom Chat', target: 'custom-chat', provider: 'custom-provider' },
        ],
      },
    },
  });

  assert.equal(normalized.modelConfigVersion, MODEL_CONFIG_VERSION);
  assert.equal(normalized.jdGateway.authorizedModels.length, 1);
  const customChat = normalized.customModels.find((model) => model.target === 'custom-chat');
  assert.ok(customChat);
  assert.deepEqual(normalized.engineModelConfig.codex, [
    'jd_gateway:openai-responses:gpt-5',
    customChat.id,
  ]);
  assert.equal(normalized.modelCatalog.codex.models.length, 3);
  assert.equal(normalized.defaultModel, 'jd_gateway:openai-responses:gpt-5');
});

test('引擎选择配置生成 Claude 映射及 Codex、DSH 多模型目录', () => {
  const normalized = normalizeModelConfiguration({
    modelConfigVersion: MODEL_CONFIG_VERSION,
    defaultEngine: 'claude',
    defaultModel: '',
    modelProviders: [
      { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://example.com/anthropic/v1', protocol: 'anthropic' },
      { id: 'chat', label: 'Chat', baseUrl: 'https://example.com/v1', protocol: 'openai-chat' },
    ],
    customModels: [
      { id: 'claude-custom', label: 'Claude Custom', target: 'claude-custom', provider: 'anthropic', protocol: 'anthropic' },
      { id: 'chat-custom', label: 'Chat Custom', target: 'chat-custom', provider: 'chat', protocol: 'openai-chat' },
    ],
    engineModelConfig: {
      claude: { default: 'claude-custom', sonnet: 'claude-custom', opus: '', haiku: '' },
      codex: ['chat-custom'],
      deepseek: ['chat-custom'],
    },
  });

  assert.equal(resolveConfiguredModel(normalized, 'claude', ''), 'claude-custom');
  assert.equal(resolveConfiguredModel(normalized, 'claude', 'sonnet'), 'claude-custom');
  assert.equal(normalized.modelCatalog.claude.models[0].label, 'Claude Custom');
  assert.equal(normalized.modelCatalog.claude.models[1].label, 'Claude Custom');
  assert.deepEqual(normalized.modelCatalog.codex.models.map((model) => model.value), ['', 'chat-custom']);
  assert.deepEqual(normalized.modelCatalog.deepseek.models.map((model) => model.value), ['chat-custom']);
  assert.equal(resolveModelRuntime(normalized, 'deepseek', 'chat-custom').provider.id, 'chat');
});

test('任意协议模型都可分配给 Claude、Codex 和 DSH', () => {
  const normalized = normalizeModelConfiguration({
    modelConfigVersion: MODEL_CONFIG_VERSION,
    modelProviders: [
      { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://example.com/anthropic/v1', protocol: 'anthropic' },
      { id: 'responses', label: 'Responses', baseUrl: 'https://example.com/v1', protocol: 'openai-responses' },
      { id: 'chat', label: 'Chat', baseUrl: 'https://example.com/v1', protocol: 'openai-chat' },
    ],
    customModels: [
      { id: 'anthropic-model', label: 'Anthropic', target: 'anthropic-model', provider: 'anthropic', protocol: 'anthropic' },
      { id: 'responses-model', label: 'Responses', target: 'responses-model', provider: 'responses', protocol: 'openai-responses' },
      { id: 'chat-model', label: 'Chat', target: 'chat-model', provider: 'chat', protocol: 'openai-chat' },
    ],
    engineModelConfig: {
      claude: { default: 'responses-model', sonnet: 'chat-model', opus: 'anthropic-model', haiku: '' },
      codex: ['anthropic-model', 'chat-model'],
      deepseek: ['anthropic-model', 'responses-model'],
    },
  });

  assert.equal(resolveModelRuntime(normalized, 'claude', '').provider.protocol, 'openai-responses');
  assert.equal(resolveModelRuntime(normalized, 'claude', 'sonnet').provider.protocol, 'openai-chat');
  assert.deepEqual(normalized.modelCatalog.codex.models.slice(1).map((model) => model.protocol), ['anthropic', 'openai-chat']);
  assert.deepEqual(normalized.modelCatalog.deepseek.models.map((model) => model.protocol), ['anthropic', 'openai-responses']);
});

test('历史会话模型已不存在时降级为当前引擎第一个模型', () => {
  const config = {
    defaultEngine: 'codex',
    defaultModel: 'current-first',
    modelCatalog: {
      codex: {
        replaceDefaults: true,
        models: [
          { value: 'current-first', label: 'Current First', target: 'current-first-target' },
          { value: 'current-second', label: 'Current Second', target: 'current-second-target' },
        ],
      },
    },
  };

  assert.equal(resolveConfiguredModel(config, 'codex', 'removed-history-model'), 'current-first-target');
});

test('已迁移配置会移除误归类的京东授权自定义模型并保留选择', () => {
  const authorized = {
    id: 'jd_gateway:openai-chat:gpt-5',
    value: 'jd_gateway:openai-chat:gpt-5',
    label: 'GPT 5',
    target: 'gpt-5',
    provider: 'jd-key',
    providerIds: ['jd-key'],
    protocol: 'openai-chat',
    source: 'jd-model-gateway',
    engine: 'codex',
  };
  const normalized = normalizeModelConfiguration({
    modelConfigVersion: MODEL_CONFIG_VERSION,
    defaultEngine: 'codex',
    defaultModel: 'custom_bad_gateway_copy',
    modelProviders: [
      { id: 'jd-key', label: 'JD', baseUrl: 'http://llm-gw.jd.local/v1', protocol: 'openai-chat', source: 'jd-model-gateway' },
    ],
    jdGateway: { authorizedModels: [authorized] },
    customModels: [{
      id: 'custom_bad_gateway_copy',
      value: 'custom_bad_gateway_copy',
      label: 'GPT 5',
      target: 'gpt-5',
      provider: 'jd-key',
      protocol: 'openai-responses',
    }],
    engineModelConfig: {
      claude: { default: '', sonnet: '', opus: '', haiku: '' },
      codex: ['custom_bad_gateway_copy'],
      deepseek: [],
    },
  });

  assert.equal(normalized.customModels.length, 0);
  assert.deepEqual(normalized.engineModelConfig.codex, [authorized.id]);
  assert.equal(normalized.defaultModel, authorized.value);
});

test('未指定 Provider 的自定义模型默认绑定京东模型网关', () => {
  const normalized = normalizeModelConfiguration({
    modelConfigVersion: MODEL_CONFIG_VERSION,
    modelProviders: [
      { id: 'jd-key-1', label: 'JD 1', baseUrl: 'http://llm-gw.jd.local/v1', protocol: 'openai-responses', source: 'jd-model-gateway' },
      { id: 'jd-key-2', label: 'JD 2', baseUrl: 'http://llm-gw.jd.local/v1', protocol: 'openai-responses', source: 'jd-model-gateway' },
      { id: 'jd-claude', label: 'JD Claude', baseUrl: 'http://llm-gw.jd.local/anthropic/v1', protocol: 'anthropic', source: 'jd-model-gateway' },
    ],
    customModels: [{
      id: 'custom-responses',
      label: 'Custom Responses',
      target: 'custom-responses',
      protocol: 'openai-responses',
    }],
    engineModelConfig: {
      claude: { default: '', sonnet: '', opus: '', haiku: '' },
      codex: ['custom-responses'],
      deepseek: [],
    },
  });

  assert.equal(normalized.customModels[0].provider, 'jd-key-1');
  assert.deepEqual(normalized.customModels[0].providerIds, ['jd-key-1', 'jd-key-2']);
  assert.deepEqual(resolveModelRuntime(normalized, 'codex', 'custom-responses').providers.map((provider) => provider.id), [
    'jd-key-1',
    'jd-key-2',
  ]);
});
