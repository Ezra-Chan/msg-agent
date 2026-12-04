'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  API_KEY_SCENE,
  JD_GATEWAY_SOURCE,
  buildManagedCatalog,
  fetchAuthorizedModels,
  mergeManagedCatalog,
  resolveApiRuntime,
} = require('../app/jd-model-gateway');
const { buildJoyCodeGatewayCatalog, mergeJoyCodeGatewayCatalog } = require('../lib/joycode-gateway-config');

test('京东模型协议自动映射到执行引擎', () => {
  assert.deepEqual(resolveApiRuntime('claude_messages'), {
    apiType: 'claude_messages',
    engine: 'claude',
    protocol: 'anthropic',
    baseUrl: 'http://llm-gw.jd.local/anthropic/v1',
  });
  assert.equal(resolveApiRuntime('open_ai_responses').engine, 'codex');
  assert.equal(resolveApiRuntime('open_ai_chat_completions').protocol, 'openai-chat');
  assert.equal(resolveApiRuntime('gemini_responses'), null);
});

test('同一模型聚合多个已授权 API Key', () => {
  const entries = [6572, 9681].map((id) => ({
    apiKey: { id, key: `secret-${id}`, keyId: `oxygen-${id}` },
    models: [{
      id: 35,
      name: 'Claude-Sonnet-4.6-hq',
      identifier: 'Claude-Sonnet-4.6-joybuilder',
      apiTypes: 'claude_messages',
      provider: 'JoyBuilder',
      charged: 1,
      dataCrossDomainType: 1,
    }],
  }));
  const managed = buildManagedCatalog(entries);
  const model = managed.modelsByEngine.claude[0];

  assert.equal(managed.providers.length, 2);
  assert.equal(model.providerIds.length, 2);
  assert.equal(model.provider, model.providerIds[0]);
  assert.equal(model.protocol, 'anthropic');
  assert.equal(Object.keys(managed.secrets).length, 2);
  assert.ok(Object.values(managed.secrets).every((secret) => secret.startsWith('secret-')));
});

test('同步授权模型时只获取个人办公用途的 API Key', async () => {
  const calls = [];
  const fetchJd = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (url.endsWith('/apiKey/list')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 200,
          data: {
            datas: [
              { id: 1, key: 'personal-secret', keyId: 'oxygen-personal', state: 1, ...API_KEY_SCENE.PERSONAL_OFFICE },
              { id: 2, key: 'prod-secret', keyId: 'oxygen-prod', state: 1, sceneType: 0, subSceneType: 0 },
              { id: 3, key: 'tool-secret', keyId: 'oxygen-tool', state: 1, sceneType: 1, subSceneType: 2 },
            ],
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ code: 200, data: [] }) };
  };

  const entries = await fetchAuthorizedModels(fetchJd);

  assert.equal(calls[0].body.sceneType, API_KEY_SCENE.PERSONAL_OFFICE.sceneType);
  assert.equal(calls[0].body.subSceneType, API_KEY_SCENE.PERSONAL_OFFICE.subSceneType);
  assert.deepEqual(entries.map((entry) => entry.apiKey.id), [1]);
  assert.equal(calls.filter((call) => call.url.endsWith('/apiKey/authorize/list')).length, 1);
});

test('同步授权模型时替换旧托管项并保留自定义配置', () => {
  const managed = buildManagedCatalog([{
    apiKey: { id: 6572, key: 'secret', keyId: 'oxygen-6572' },
    models: [{
      name: 'GPT-5.5',
      identifier: 'GPT-5.5-joybuilder',
      apiTypes: 'open_ai_chat_completions',
    }],
  }]);
  const patch = mergeManagedCatalog({
    modelProviders: [
      { id: 'custom', label: 'Custom', baseUrl: 'https://example.com/v1', protocol: 'openai-responses' },
      { id: 'old-managed', label: 'Old', baseUrl: 'https://old.example.com', protocol: 'openai-chat', source: JD_GATEWAY_SOURCE },
    ],
    modelCatalog: {
      codex: {
        models: [
          { value: 'custom-model', label: 'Custom Model', target: 'custom-model', provider: 'custom' },
          { value: 'old-model', label: 'Old Model', target: 'old-model', provider: 'old-managed', source: JD_GATEWAY_SOURCE },
        ],
      },
    },
  }, managed, 123);

  assert.ok(patch.modelProviders.some((provider) => provider.id === 'custom'));
  assert.ok(!patch.modelProviders.some((provider) => provider.id === 'old-managed'));
  assert.ok(patch.modelCatalog.codex.models.some((model) => model.value === 'custom-model'));
  assert.ok(!patch.modelCatalog.codex.models.some((model) => model.value === 'old-model'));
  assert.equal(patch.jdGateway.authorizedModels.length, 1);
  assert.equal(patch.jdGateway.authorizedModels[0].target, 'GPT-5.5-joybuilder');
  assert.equal(patch.jdGateway.lastSyncedAt, 123);
});

test('刷新京东授权时保留已选 JoyCode 网关模型和引擎配置', async () => {
  const joycode = await buildJoyCodeGatewayCatalog({ models: [{ model: 'GPT-6 Sol', label: 'GPT-6 Sol' }] });
  const initial = mergeJoyCodeGatewayCatalog({ defaultEngine: 'codex' }, joycode);
  const joycodeModel = joycode.models[0];
  const configured = {
    ...initial,
    defaultModel: joycodeModel.value,
    engineModelConfig: { ...initial.engineModelConfig, codex: [joycodeModel.id] },
  };

  const refreshed = mergeManagedCatalog(configured, buildManagedCatalog([]));

  assert.ok(refreshed.jdGateway.authorizedModels.some((model) => model.id === joycodeModel.id));
  assert.ok(refreshed.modelProviders.some((provider) => provider.id === joycodeModel.provider));
  assert.deepEqual(refreshed.engineModelConfig.codex, [joycodeModel.id]);
  assert.equal(refreshed.defaultEngine, 'codex');
  assert.equal(refreshed.defaultModel, joycodeModel.value);
  assert.equal(refreshed.joycodeGateway.modelCount, 1);
  assert.equal(refreshed.jdGateway.modelCount, 0);
});

test('模型同步完成后才读取最新配置，避免覆盖同步期间保存的默认模型', () => {
  const source = fs.readFileSync('app/main.js', 'utf8');
  for (const [channel, awaitedCall] of [
    ['joycode:syncModels', "require('../lib/joycode-config').loadJoycodeConfig()"],
    ['jdGateway:syncModels', 'fetchAuthorizedModels('],
    ['joycodeGateway:syncModels', 'buildJoyCodeGatewayCatalog('],
  ]) {
    const start = source.indexOf(`ipcMain.handle('${channel}'`);
    assert.ok(start >= 0, `${channel} 必须存在`);
    const handler = source.slice(start, source.indexOf("ipcMain.handle('", start + 1));
    const syncAt = handler.indexOf(`await ${awaitedCall}`);
    assert.ok(syncAt >= 0 && handler.indexOf('loadConfig()') > syncAt, `${channel} 不应写入同步前的配置快照`);
  }
});

test('已选授权模型失效时切换到新的可用授权模型', () => {
  const managed = buildManagedCatalog([{
    apiKey: { id: 6572, key: 'secret', keyId: 'oxygen-6572' },
    models: [{
      name: 'GPT-5.5',
      identifier: 'GPT-5.5-joybuilder',
      apiTypes: 'open_ai_responses',
    }],
  }]);
  const patch = mergeManagedCatalog({
    defaultEngine: 'claude',
    defaultModel: 'jd_gateway:anthropic:expired-model',
    modelCatalog: {
      claude: {
        models: [{
          value: 'jd_gateway:anthropic:expired-model',
          label: 'Expired Model',
          target: 'expired-model',
          source: JD_GATEWAY_SOURCE,
        }],
      },
    },
  }, managed);

  assert.equal(patch.defaultEngine, 'codex');
  assert.equal(patch.defaultModel, managed.modelsByEngine.codex[0].value);
});
