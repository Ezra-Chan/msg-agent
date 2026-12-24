'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { MODEL_CONFIG_VERSION, normalizeModelConfiguration, resolveModelRuntime } = require('../lib/model-config');

const source = fs.readFileSync('app/renderer/src/constants/engines.js', 'utf8');
const enginesPromise = import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const ACTUAL_MODEL = 'Claude-Opus-5-hq';
const OLD_CLI_MODEL = 'Claude-Opus-4.8-joybuilder';

function mappedClaudeConfig() {
  return normalizeModelConfiguration({
    modelConfigVersion: MODEL_CONFIG_VERSION,
    defaultEngine: 'claude',
    defaultModel: '',
    customModels: [{ id: 'opus5', label: 'Claude-Opus-5 (JoyCode)', target: ACTUAL_MODEL, protocol: 'anthropic' }],
    engineModelConfig: {
      claude: { default: 'opus5', sonnet: 'opus5', opus: 'opus5', haiku: 'opus5' },
    },
  });
}

test('新会话默认模型映射优先于 CLI 的旧模型，显示与实际调用一致', async () => {
  const { modelForEngine, modelLabel } = await enginesPromise;
  const config = mappedClaudeConfig();
  const selected = modelForEngine('claude', config.defaultModel, config.modelCatalog);

  assert.equal(modelLabel('claude', selected, config.modelCatalog, OLD_CLI_MODEL), ACTUAL_MODEL);
  assert.equal(resolveModelRuntime(config, 'claude', selected).model, ACTUAL_MODEL);
  assert.equal(config.modelCatalog.claude.models[0].label, 'Claude-Opus-5 (JoyCode)');
});

test('Claude 槽位在会话中直接显示实际模型 ID', async () => {
  const { modelLabel } = await enginesPromise;
  const config = mappedClaudeConfig();

  for (const slot of ['', 'opus', 'sonnet', 'haiku']) {
    assert.equal(modelLabel('claude', slot, config.modelCatalog, OLD_CLI_MODEL), ACTUAL_MODEL);
    assert.equal(resolveModelRuntime(config, 'claude', slot).model, ACTUAL_MODEL);
  }
});

test('同一模型的多槽位映射只展示一个选项，并保留当前选中的槽位', async () => {
  const { modelChoicesForEngine } = await enginesPromise;
  const config = mappedClaudeConfig();

  for (const slot of ['', 'opus', 'sonnet', 'haiku']) {
    const choices = modelChoicesForEngine('claude', config.modelCatalog, OLD_CLI_MODEL, slot);
    assert.equal(choices.length, 1);
    assert.equal(choices[0].label, ACTUAL_MODEL);
    assert.equal(choices[0].value, slot);
    assert.equal(resolveModelRuntime(config, 'claude', choices[0].value).model, ACTUAL_MODEL);
  }
});

test('不同实际模型仍可单独选择，不改变原始槽位映射', async () => {
  const { modelChoicesForEngine, modelForEngine } = await enginesPromise;
  const catalog = {
    claude: {
      models: [
        { value: '', label: '默认模型', target: ACTUAL_MODEL, modelRef: 'opus5' },
        { value: 'opus', label: 'Opus', target: ACTUAL_MODEL, modelRef: 'opus5' },
        { value: 'sonnet', label: 'Sonnet', target: 'actual-sonnet', modelRef: 'sonnet-model' },
        { value: 'haiku', label: 'Haiku', target: 'actual-haiku', modelRef: 'haiku-model' },
      ],
    },
  };
  const choices = modelChoicesForEngine('claude', catalog, OLD_CLI_MODEL, 'opus');

  assert.deepEqual(choices.map((model) => model.label), [ACTUAL_MODEL, 'actual-sonnet', 'actual-haiku']);
  assert.deepEqual(choices.map((model) => model.value), ['opus', 'sonnet', 'haiku']);
  assert.equal(modelForEngine('claude', 'opus', catalog), 'opus');
});

test('没有配置默认映射时才展示 CLI 模型，CLI 别名按映射解析', async () => {
  const { modelLabel } = await enginesPromise;
  const catalog = {
    claude: {
      models: [
        { value: '', label: 'CLI 默认', target: '' },
        { value: 'opus', label: 'Opus', target: ACTUAL_MODEL },
      ],
    },
  };

  assert.equal(modelLabel('claude', '', catalog, OLD_CLI_MODEL), OLD_CLI_MODEL);
  assert.equal(modelLabel('claude', '', catalog, 'opus'), ACTUAL_MODEL);
  assert.equal(modelLabel('codex', '', undefined, 'gpt-custom'), 'gpt-custom');
  assert.equal(modelLabel('joycode', '', undefined, 'joycode-custom'), 'joycode-custom');
  assert.equal(modelLabel('codex', '', undefined), '跟随 Codex 配置');
});

test('CodeBuddy 模型菜单展示模型显示名而不是内部模型 ID', async () => {
  const { modelLabel, modelsForEngine } = await enginesPromise;
  const models = modelsForEngine('codebuddy');
  const values = models.map((model) => model.value);

  assert.equal(modelLabel('codebuddy', 'fast-model', undefined), 'Fast');
  assert.equal(modelLabel('codebuddy', 'kimi-k3.2-flash', undefined), 'Kimi-K3.2-Flash');
  assert.equal(modelLabel('codebuddy', '', undefined, 'deepseek-v4.1-flash'), 'DeepSeek-V4.1-Flash');
  assert.equal(modelLabel('codebuddy', '', undefined), '跟随 CodeBuddy 配置');
  assert.equal(models.length, 49);
  assert.equal(new Set(values).size, 49);
  assert.ok(values.includes('kimi-k3.2-flash'));
  assert.ok(values.includes('qwen4-max'));
  assert.ok(values.includes('gpt-6.3-astra'));
  assert.ok(values.includes('gpt-5.6-sol'));
});

test('不同 Provider 的相同模型不会被误合并', async () => {
  const { modelChoicesForEngine } = await enginesPromise;
  const catalog = {
    codex: {
      replaceDefaults: true,
      models: [
        { value: 'provider-a-model', target: 'same-model', provider: 'provider-a', protocol: 'openai-responses' },
        { value: 'provider-b-model', target: 'same-model', provider: 'provider-b', protocol: 'openai-responses' },
      ],
    },
  };

  assert.equal(modelChoicesForEngine('codex', catalog).length, 2);
});

test('会话工具栏、模型菜单和常用组合共用实际模型显示逻辑', () => {
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');

  assert.match(chat, /modelChoicesForEngine\([\s\S]*?cfg\?\.modelCatalog,[\s\S]*?cliDefaults\?\.\[engine\]\?\.model/);
  assert.match(chat, /const currentModelLabel = modelLabel\([\s\S]*?effectiveModelSel,[\s\S]*?cfg\?\.modelCatalog/);
  assert.match(chat, /modelLabel\(profile\.engine, profile\.model, cfg\?\.modelCatalog/);
  assert.doesNotMatch(chat, /model\.value === ''\s*\?/);
});
