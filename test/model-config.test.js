'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeModelCatalog,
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

  assert.deepEqual(catalog.claude.models.map((model) => model.value), ['', 'opus', 'sonnet', 'haiku']);
  assert.equal(catalog.claude.models.find((model) => model.value === 'opus').target, 'mapped-opus');
  assert.equal(catalog.future.models[0].target, 'future-fast');
  assert.equal(resolveConfiguredModel({ defaultEngine: 'future', defaultModel: 'fast', modelCatalog: catalog }, 'future'), 'future-fast');
});

test('未登记的模型仍按原始模型 ID 透传', () => {
  assert.equal(resolveConfiguredModel({}, 'codex', 'custom-model'), 'custom-model');
  assert.equal(resolveConfiguredModel({}, 'claude', ''), null);
  assert.equal(resolveConfiguredModel({ defaultEngine: 'claude', defaultModel: 'sonnet' }, 'codex', null), null);
});
