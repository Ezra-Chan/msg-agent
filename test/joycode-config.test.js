'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchJoycodeConfig, loadJoycodeConfig, normalizeJoycodeConfig, runJoycodeModels } = require('../lib/joycode-config');
const { normalizeModelConfiguration, resolveModelRuntime } = require('../lib/model-config');

const official = { official_models: [{ model: 'GPT-6 Astra', label: '官方 Astra', description: '测试模型' }], model: 'GPT-6 Astra', active_channel: 'official' };

test('JoyCode 配置只保留模型元数据，不保存登录凭据或供应商密钥', async () => {
  const result = await fetchJoycodeConfig(async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:19876/api/config');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return { ok: true, json: async () => ({ ...official, token: 'secret', providers: [{ api_key: 'secret' }], custom_models: [{ model: 'custom' }] }) };
  });
  assert.deepEqual(result, { ...official, model_reasoning_effort: '' });
  assert.doesNotMatch(JSON.stringify(result), /secret|api_key|custom_models/);
  assert.equal(normalizeJoycodeConfig({ official_models: [null, {}, ...official.official_models, ...official.official_models] }).official_models.length, 1);
});

test('JoyCode 模型优先通过支持 models --json 的 CLI 直接读取', async () => {
  const calls = [];
  const result = await loadJoycodeConfig({
    candidates: ['/old/joycode-cli', '/new/joycode-cli'],
    runModels: async (candidate) => {
      calls.push(candidate);
      if (candidate.includes('/old/')) throw new Error('unknown command models');
      return { official: official.official_models, custom: [] };
    },
    fetchConfig: async () => { throw new Error('不应启动 Web 回退'); },
  });

  assert.deepEqual(calls, ['/old/joycode-cli', '/new/joycode-cli']);
  assert.deepEqual(result.official_models, official.official_models);
  assert.equal(result.active_channel, 'official');
});

test('Windows 通过 cmd 包装器读取 JoyCode 模型时启用 shell', async () => {
  let spawnOptions;
  await runJoycodeModels('C:\\Users\\demo\\joycode-cli.cmd', {
    platform: 'win32',
    execFile: (_candidate, _args, options, callback) => {
      spawnOptions = options;
      callback(null, JSON.stringify({ official: official.official_models }), '');
    },
  });

  assert.equal(spawnOptions.shell, true);
  assert.equal(spawnOptions.windowsHide, true);
});

test('CLI 不支持模型列表时回退 JoyCode 本地服务', async () => {
  let fetched = false;
  const result = await loadJoycodeConfig({
    candidates: ['/old/joycode-cli'],
    runModels: async () => { throw new Error('unknown command models'); },
    fetchConfig: async () => {
      fetched = true;
      return { ok: true, json: async () => official };
    },
  });

  assert.equal(fetched, true);
  assert.deepEqual(result, { ...official, model_reasoning_effort: '' });
});

test('JoyCode 服务不可用或响应不完整时明确提示，不返回空目录覆盖缓存', async () => {
  await assert.rejects(fetchJoycodeConfig(async () => { throw new Error('ECONNREFUSED'); }), /joycode-cli web/);
  await assert.rejects(fetchJoycodeConfig(async () => ({ ok: false, status: 401 })), /登录状态/);
  await assert.rejects(fetchJoycodeConfig(async () => ({ ok: true, json: async () => ({}) })), /官方模型列表/);
});

test('JoyCode 官方模型独立于授权模型，配置往返后仍不注入应用 Provider', () => {
  const config = normalizeModelConfiguration({ modelConfigVersion: 1, defaultEngine: 'joycode', defaultModel: 'GPT-6 Astra', joycodeConfig: official });
  assert.deepEqual(config.modelCatalog.joycode.models.map((m) => m.value), ['', 'GPT-6 Astra']);
  assert.equal(config.defaultModel, 'GPT-6 Astra');
  assert.deepEqual(normalizeModelConfiguration(config), config);
  const runtime = resolveModelRuntime(config, 'joycode', 'GPT-6 Astra');
  assert.equal(runtime.model, 'GPT-6 Astra');
  assert.equal(runtime.provider, null);
  assert.deepEqual(runtime.providers, []);
  assert.equal(resolveModelRuntime(config, 'joycode', '').model, null);
  assert.equal(resolveModelRuntime(config, 'joycode', undefined).model, 'GPT-6 Astra');
});

test('JoyCode 不再使用应用授权模型引用', () => {
  const config = normalizeModelConfiguration({ modelConfigVersion: 1, joycodeConfig: official, engineModelConfig: { joycode: ['gateway-model'] }, customModels: [{ id: 'gateway-model', value: 'gateway-model', target: 'unrelated', protocol: 'openai-responses' }] });
  assert.deepEqual(config.engineModelConfig.joycode, []);
  assert.deepEqual(config.modelCatalog.joycode.models.map((m) => m.value), ['', 'GPT-6 Astra']);
});
