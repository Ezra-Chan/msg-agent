'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {
  buildJoyCodeGatewayCatalog,
  loginJoyCodeGateway,
  JOYCODE_LOGIN_TIMEOUT_MS,
} = require('../lib/joycode-gateway-config');
const { GatewayError, extractLogin } = require('../lib/joycode-gateway');

test('JoyCode 来源入口仅在模型来源展示，不在引擎模型重复展示', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const engineConfiguration = settings.slice(settings.indexOf('function EngineModelConfiguration'), settings.indexOf('function QuickProfileSettings'));
  const engineTab = settings.slice(settings.indexOf("key: 'engines'"), settings.indexOf("key: 'sources'"));
  const sourcesTab = settings.slice(settings.indexOf("key: 'sources'"), settings.indexOf("key: 'advanced'"));
  assert.doesNotMatch(engineConfiguration + engineTab, /JoycodeModelPicker|JoycodeGatewaySection|JoyCode 官方模型/);
  assert.match(sourcesTab, /label="JoyCode 官方模型"[\s\S]*?<JoycodeModelPicker cfg=\{cfg\}/);
  assert.match(sourcesTab, /<JoycodeGatewaySection cfg=\{cfg\}/);
  assert.equal((settings.match(/label="JoyCode 官方模型"/g) || []).length, 1);
  assert.equal((settings.match(/<JoycodeGatewaySection /g) || []).length, 1);
});

test('网关同步错误提供可见提示和登录按钮，登录完成后重新同步', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const section = settings.slice(settings.indexOf('function JoycodeGatewaySection'), settings.indexOf('function JoycodeModelPicker'));
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  assert.match(section, /<Alert[\s\S]*?title=\{error\}/);
  assert.match(section, /action=\{<Button[^>]*loading=\{loggingIn\}[^>]*onClick=\{login\}[\s\S]*?打开 JoyCode 登录页/);
  assert.match(section, /await window\.agent\.loginJoycodeGateway\(\)[\s\S]*?await refresh\(\)/);
  assert.match(section, /disabled=\{loggingIn\} onClick=\{refresh\}/);
  assert.match(preload, /loginJoycodeGateway: \(\) => ipcRenderer\.invoke\('joycodeGateway:login'\)/);
});

function gatewayHandlers(overrides = {}) {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const handlers = new Map();
  vm.runInNewContext(source.slice(
    source.indexOf("ipcMain.handle('joycodeGateway:syncModels'"),
    source.indexOf("ipcMain.handle('runtime:status'"),
  ), {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    readJoyCodeState: () => ({ jdhLoginInfo: { ptKey: 'test', loginType: 'ERP', base_url: 'https://example.com' } }),
    extractLogin,
    buildJoyCodeGatewayCatalog: () => assert.fail('不应读取模型'),
    loadConfig: () => assert.fail('不应读取配置'),
    mergeJoyCodeGatewayCatalog: () => assert.fail('不应覆盖模型'),
    saveConfig: () => assert.fail('不应保存配置'),
    syncCodexAppProviderConfig: () => assert.fail('不应同步 Provider'),
    loginJoyCodeGateway: () => assert.fail('不应自动打开登录页'),
    ...overrides,
  });
  return handlers;
}

test('未登录时同步直接返回明确错误，不清除已有模型或启动登录', async () => {
  const handlers = gatewayHandlers({
    readJoyCodeState: (options) => {
      assert.equal(options.force, true);
      throw new GatewayError(401, '尚未登录 JoyCode，请打开登录页');
    },
  });
  const result = await handlers.get('joycodeGateway:syncModels')();
  assert.equal(result.ok, false);
  assert.match(result.error, /尚未登录 JoyCode.*登录页/);
});

test('CLI 失败或空目录不会被保存成同步成功', async () => {
  for (const buildCatalog of [
    async () => { throw new Error('网络不可用'); },
    async () => ({ available: false, models: [], providers: [] }),
  ]) {
    const result = await gatewayHandlers({ buildJoyCodeGatewayCatalog: buildCatalog }).get('joycodeGateway:syncModels')();
    assert.equal(result.ok, false);
    assert.ok(result.error);
  }
});

test('登录有效且获取模型成功时才保存最新配置', async () => {
  const managed = { available: true, models: [{ id: 'test-joycode' }] };
  const current = { defaultEngine: 'claude' };
  const config = { ...current, joycodeGateway: { available: true, modelCount: 1 } };
  const calls = [];
  const handlers = gatewayHandlers({
    buildJoyCodeGatewayCatalog: async () => { calls.push('models'); return managed; },
    loadConfig: () => { calls.push('config'); return current; },
    mergeJoyCodeGatewayCatalog: (latest, catalog) => {
      assert.equal(latest, current);
      assert.equal(catalog, managed);
      return config;
    },
    saveConfig: (value) => { assert.equal(value.defaultEngine, current.defaultEngine); return config; },
    syncCodexAppProviderConfig: (value) => assert.equal(value, config),
  });
  const result = await handlers.get('joycodeGateway:syncModels')();
  assert.equal(result.ok, true);
  assert.equal(result.config, config);
  assert.deepEqual(calls, ['models', 'config']);
});

test('登录 IPC 等待 CLI 完成并返回失败提示', async () => {
  const success = gatewayHandlers({ loginJoyCodeGateway: async () => {} });
  assert.equal((await success.get('joycodeGateway:login')()).ok, true);
  const failure = gatewayHandlers({ loginJoyCodeGateway: async () => { throw new Error('登录超时'); } });
  const result = await failure.get('joycodeGateway:login')();
  assert.equal(result.ok, false);
  assert.equal(result.error, '登录超时');
});

test('读取不到任何 JoyCode 登录来源时返回未登录错误', () => {
  const moduleContext = { exports: {} };
  vm.runInNewContext(fs.readFileSync('lib/joycode-gateway.js', 'utf8'), {
    module: moduleContext,
    require: (name) => {
      if (name === 'fs') return { readFileSync: () => { throw new Error('missing'); } };
      if (name === 'child_process') return { execSync: () => { throw new Error('missing'); } };
      return require(name);
    },
  });
  assert.throws(() => moduleContext.exports.readJoyCodeState({ force: true }), (error) => {
    assert.equal(error.statusCode, 401);
    assert.match(error.publicMessage, /尚未登录 JoyCode.*登录页/);
    return true;
  });
});

test('CLI 返回空官方目录时向调用方传播失败', async () => {
  await assert.rejects(buildJoyCodeGatewayCatalog({
    candidates: ['fake-joycode'],
    execFile: (_file, _args, _options, callback) => callback(null, JSON.stringify({ official: [], custom: [] })),
  }), /未获取到 JoyCode 官方模型.*登录状态/);
});

test('CLI 执行失败且没有回退目录时保留错误', async () => {
  await assert.rejects(buildJoyCodeGatewayCatalog({
    candidates: ['fake-joycode'],
    execFile: (_file, _args, _options, callback) => callback(new Error('网络不可用')),
  }), /网络不可用/);
});

test('登录使用 CLI 的浏览器认证流程，重复点击复用同一请求', async () => {
  let finish;
  const pending = loginJoyCodeGateway({
    candidates: ['/fake/joycode-cli'],
    execFile: (file, args, options, callback) => {
      assert.equal(file, '/fake/joycode-cli');
      assert.deepEqual(args, ['login']);
      assert.equal(options.timeout, JOYCODE_LOGIN_TIMEOUT_MS);
      assert.equal(options.windowsHide, true);
      finish = callback;
    },
  });
  assert.equal(loginJoyCodeGateway(), pending);
  finish(null);
  await pending;
});

test('Windows 登录正确启动 cmd 包装器', async () => {
  await loginJoyCodeGateway({
    candidates: ['C:\\JoyCode\\joycode-cli.cmd'],
    platform: 'win32',
    execFile: (_file, _args, options, callback) => {
      assert.equal(options.shell, true);
      callback(null);
    },
  });
});

test('未安装、登录失败及超时都有提示，失败后允许重试', async () => {
  await assert.rejects(loginJoyCodeGateway({ candidates: [] }), /未找到 joycode-cli/);
  await assert.rejects(loginJoyCodeGateway({
    candidates: ['fake-joycode'],
    execFile: (_file, _args, _options, callback) => callback(new Error('failed')),
  }), /登录未完成/);
  await assert.rejects(loginJoyCodeGateway({
    candidates: ['fake-joycode'],
    execFile: (_file, _args, _options, callback) => callback(Object.assign(new Error('timeout'), { killed: true })),
  }), /登录等待超时/);
  await loginJoyCodeGateway({
    candidates: ['fake-joycode'],
    execFile: (_file, _args, _options, callback) => callback(null),
  });
});
