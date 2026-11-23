'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {
  buildJoyCodeGatewayCatalog,
  mergeJoyCodeGatewayCatalog,
  loginJoyCodeGateway,
  JOYCODE_LOGIN_TIMEOUT_MS,
} = require('../lib/joycode-gateway-config');
const { GatewayError, extractLogin } = require('../lib/joycode-gateway');
const { JOYCODE_TERMINAL_ACTION } = require('../lib/joycode-terminal-constants');

test('JoyCode 来源入口仅在模型来源展示，不在引擎模型重复展示', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const engineConfiguration = settings.slice(settings.indexOf('function EngineModelConfiguration'), settings.indexOf('function QuickProfileSettings'));
  const engineTab = settings.slice(settings.indexOf("key: 'engines'"), settings.indexOf("key: 'sources'"));
  const sourcesTab = settings.slice(settings.indexOf("key: 'sources'"), settings.indexOf("key: 'advanced'"));
  assert.doesNotMatch(engineConfiguration + engineTab, /JoycodeModelPicker|JoycodeSourceSection|JoyCode 官方模型/);
  assert.match(sourcesTab, /<JoycodeSourceSection cfg=\{cfg\}/);
  assert.doesNotMatch(settings, /label="JoyCode 官方模型"|JoycodeGatewaySection/);
  assert.doesNotMatch(sourcesTab, /JoycodeModelPicker/);
  assert.equal((settings.match(/label="JoyCode 模型来源"/g) || []).length, 1);
  assert.equal((settings.match(/<JoycodeSourceSection /g) || []).length, 1);
});

test('统一来源展示一份模型列表，注明网关可供多种引擎使用，默认执行仅选择模型', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const section = settings.slice(settings.indexOf('function JoycodeSourceSection'), settings.indexOf('function JoycodeModelPicker'));
  const picker = settings.slice(settings.indexOf('function JoycodeModelPicker'), settings.indexOf('function ExecutionModelPicker'));
  assert.equal((section.match(/\{models\.map\(/g) || []).length, 1);
  assert.equal((section.match(/onClick=\{refresh\}/g) || []).length, 1);
  assert.match(section, /JoyCode 引擎：由 joycode-cli 执行任务/);
  assert.match(section, /JoyCode 网关模型：Codex、Claude Code 等引擎可通过本地代理调用/);
  assert.match(section, /网关模型已同步/);
  assert.match(section, /网关模型待同步/);
  assert.doesNotMatch(section, /已同步到 Codex|Codex 网关协议|Codex 网关目录/);
  assert.match(section, /同步 JoyCode 模型/);
  assert.match(picker, /<Select[\s\S]*?onChange=\{\(defaultModel\) => onChange\(\{ defaultModel \}\)\}/);
  assert.match(picker, /onClick=\{onManageSources\}>管理 JoyCode 模型来源/);
  assert.doesNotMatch(picker, /syncJoycode|刷新 JoyCode|打开兼容 Web 服务|useEffect/);
});

test('网关同步错误提供可见提示和登录按钮，登录完成后重新同步', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const section = settings.slice(settings.indexOf('function JoycodeSourceSection'), settings.indexOf('function JoycodeModelPicker'));
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  assert.match(section, /<Alert[\s\S]*?title=\{error\}/);
  assert.match(section, /action=\{<Button[^>]*loading=\{loggingIn\}[^>]*onClick=\{login\}[\s\S]*?打开 JoyCode 登录页/);
  assert.match(section, /await window\.agent\.loginJoycodeGateway\(\)[\s\S]*?await refresh\(\)/);
  assert.match(section, /disabled=\{loggingIn\} onClick=\{refresh\}/);
  assert.match(section, /\{!error \? <Button[^>]*loading=\{loggingIn\}[^>]*onClick=\{login\}>打开 JoyCode 登录页/);
  assert.match(preload, /loginJoycodeGateway: \(\) => ipcRenderer\.invoke\('joycodeGateway:login'\)/);
});

test('JoyCode 登录态文件支持选择、恢复我的登录态并展示当前生效路径', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const section = settings.slice(settings.indexOf('function JoycodeSourceSection'), settings.indexOf('function JoycodeModelPicker'));
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(section, /label="JoyCode 登录态文件"/);
  assert.match(section, /window\.agent\.pickFile\(\{[\s\S]*?filters: \[\{ name: 'JSON', extensions: \['json'\] \}\]/);
  assert.match(section, /saveAuthPath\(defaultAuthPath \|\| '~\/\.joycode\/auth\.json'\)\}>恢复我的登录态/);
  assert.match(section, /当前生效：\{authPathInfo\.path\}/);
  assert.match(section, /已覆盖环境变量/);
  assert.match(section, /只会更新 ~\/\.joycode\/auth\.json/);
  assert.match(preload, /pickFile: \(options\) => ipcRenderer\.invoke\('dialog:pickFile', options\)/);
  assert.match(preload, /joycodeAuthPathInfo: \(\) => ipcRenderer\.invoke\('joycodeGateway:authPathInfo'\)/);
  assert.match(main, /ipcMain\.handle\('joycodeGateway:authPathInfo', \(\) => joyCodeAuthPathInfo\(\)\)/);
  assert.match(main, /setJoyCodeAuthPath\(cfg\.joycodeAuthPath\)/);
});

function gatewayHandlers({ loadJoycodeConfig = async () => ({ official_models: [{ model: 'test', label: 'Test' }] }), ...overrides } = {}) {
  const source = fs.readFileSync('app/main.js', 'utf8');
  const handlers = new Map();
  vm.runInNewContext(source.slice(
    source.indexOf("ipcMain.handle('joycodeGateway:syncModels'"),
    source.indexOf("ipcMain.handle('runtime:status'"),
  ), {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    require: (name) => {
      assert.equal(name, '../lib/joycode-config');
      return { loadJoycodeConfig };
    },
    readJoyCodeState: () => ({ jdhLoginInfo: { ptKey: 'test', loginType: 'ERP', base_url: 'https://example.com' } }),
    extractLogin,
    buildJoyCodeGatewayCatalog: () => assert.fail('不应读取模型'),
    loadConfig: () => assert.fail('不应读取配置'),
    mergeJoyCodeGatewayCatalog: () => assert.fail('不应覆盖模型'),
    saveConfig: () => assert.fail('不应保存配置'),
    syncCodexAppProviderConfig: () => assert.fail('不应同步 Provider'),
    loginJoyCodeGateway: () => assert.fail('不应自动打开登录页'),
    joycodeTerminal: { syncTerminalCatalog: async () => false },
    JOYCODE_TERMINAL_ACTION,
    ...overrides,
  });
  return handlers;
}

test('未登录时同步直接返回明确错误，不清除已有模型或启动登录', async () => {
  const handlers = gatewayHandlers({
    loadJoycodeConfig: () => assert.fail('未登录不应读取模型'),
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
  const discovered = { official_models: [{ model: 'test', label: 'Test' }] };
  const current = { defaultEngine: 'claude' };
  const config = { ...current, joycodeGateway: { available: true, modelCount: 1 } };
  const calls = [];
  const handlers = gatewayHandlers({
    loadJoycodeConfig: async () => { calls.push('models'); return discovered; },
    buildJoyCodeGatewayCatalog: async (options) => {
      assert.equal(options.models, discovered.official_models);
      assert.equal(options.skipCliFetch, true);
      return managed;
    },
    loadConfig: () => { calls.push('config'); return current; },
    mergeJoyCodeGatewayCatalog: (latest, catalog) => {
      assert.equal(latest.defaultEngine, current.defaultEngine);
      assert.equal(latest.joycodeConfig.official_models, discovered.official_models);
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

test('一次读取同时更新 JoyCode 官方目录和网关模型目录，保留原有默认模型及推理配置', async () => {
  const discovered = { official_models: [{ model: 'test', label: 'Test' }], model: '', model_reasoning_effort: '' };
  const current = {
    defaultEngine: 'joycode',
    defaultModel: 'test',
    themeMode: 'dark',
    joycodeConfig: { official_models: [{ model: 'old', label: 'Old' }], model: 'test', model_reasoning_effort: 'high' },
  };
  let reads = 0;
  let saves = 0;
  const handlers = gatewayHandlers({
    loadJoycodeConfig: async () => { reads += 1; return discovered; },
    buildJoyCodeGatewayCatalog,
    mergeJoyCodeGatewayCatalog,
    loadConfig: () => current,
    saveConfig: (value) => { saves += 1; return value; },
    syncCodexAppProviderConfig: () => {},
  });
  const result = await handlers.get('joycodeGateway:syncModels')();
  assert.equal(result.ok, true);
  assert.equal(reads, 1);
  assert.equal(saves, 1);
  assert.equal(result.config.defaultEngine, 'joycode');
  assert.equal(result.config.defaultModel, 'test');
  assert.equal(result.config.themeMode, 'dark');
  assert.equal(result.config.joycodeConfig.model, 'test');
  assert.equal(result.config.joycodeConfig.model_reasoning_effort, 'high');
  assert.deepEqual(result.config.modelCatalog.joycode.models.map((model) => model.value), ['', 'test']);
  assert.deepEqual(result.config.jdGateway.authorizedModels.map((model) => model.target), ['test']);
  assert.equal(result.config.jdGateway.authorizedModels[0].id, 'test-joycode');
  assert.equal(result.config.joycodeGateway.available, true);
  assert.equal(result.config.joycodeGateway.modelCount, 1);
});

test('统一读取失败或返回空目录时，两份模型目录的缓存均不被覆盖', async () => {
  for (const loadJoycodeConfig of [
    async () => { throw new Error('JoyCode 模型读取失败'); },
    async () => ({ official_models: [] }),
  ]) {
    const handlers = gatewayHandlers({ loadJoycodeConfig, buildJoyCodeGatewayCatalog });
    const result = await handlers.get('joycodeGateway:syncModels')();
    assert.equal(result.ok, false);
    assert.match(result.error, /读取失败|未获取到/);
  }
});

test('登录 IPC 等待 CLI 完成并返回失败提示', async () => {
  const success = gatewayHandlers({ loginJoyCodeGateway: async () => {} });
  assert.equal((await success.get('joycodeGateway:login')()).ok, true);
  const failure = gatewayHandlers({ loginJoyCodeGateway: async () => { throw new Error('登录超时'); } });
  const result = await failure.get('joycodeGateway:login')();
  assert.equal(result.ok, false);
  assert.equal(result.error, '登录超时');
});

test('同步模型复用本次官方目录刷新终端列表，失败不回滚应用内目录', async () => {
  const discovered = { official_models: [{ model: 'GPT-6 Sol', label: 'GPT' }] };
  const options = {
    loadJoycodeConfig: async () => discovered,
    buildJoyCodeGatewayCatalog,
    mergeJoyCodeGatewayCatalog,
    loadConfig: () => ({}),
    saveConfig: (config) => config,
    syncCodexAppProviderConfig: () => {},
    joycodeTerminal: {
      syncTerminalCatalog: async (models) => {
        assert.equal(models, discovered.official_models);
        return true;
      },
    },
  };
  const result = await gatewayHandlers(options).get('joycodeGateway:syncModels')();
  assert.equal(result.ok, true);
  assert.equal(result.terminalCatalogUpdated, true);
  const failed = await gatewayHandlers({
    ...options,
    joycodeTerminal: { syncTerminalCatalog: async () => { throw new Error('写入失败'); } },
  }).get('joycodeGateway:syncModels')();
  assert.equal(failed.ok, true);
  assert.match(failed.terminalCatalogError, /应用内模型已同步.*写入失败/);
});

test('终端 IPC 透传四种操作和状态，并返回明确失败', async () => {
  const calls = [];
  const handlers = gatewayHandlers({
    loadJoycodeConfig: async () => ({ official_models: [{ model: 'GPT-6 Sol' }] }),
    joycodeTerminal: {
      terminalStatus: async () => ({ configured: true, running: false }),
      terminalAction: async (action, options) => {
        calls.push(action);
        if (action === JOYCODE_TERMINAL_ACTION.SETUP) assert.deepEqual(Array.from(options.models), ['GPT-6 Sol']);
        return { message: action, status: { configured: true } };
      },
    },
  });
  assert.equal((await handlers.get('joycodeGateway:terminalStatus')()).status.configured, true);
  for (const action of Object.values(JOYCODE_TERMINAL_ACTION)) {
    assert.equal((await handlers.get('joycodeGateway:terminalAction')({}, action)).message, action);
  }
  assert.deepEqual(calls, Object.values(JOYCODE_TERMINAL_ACTION));
  const failed = gatewayHandlers({ joycodeTerminal: { terminalAction: async () => { throw new Error('启动失败'); } } });
  assert.equal((await failed.get('joycodeGateway:terminalAction')({}, JOYCODE_TERMINAL_ACTION.START)).error, '启动失败');
});

test('设置展示终端操作、状态、还原确认和权限提示，preload 保持沙箱兼容', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const controls = settings.slice(settings.indexOf('function JoycodeTerminalControls'), settings.indexOf('function JoycodeModelPicker'));
  for (const label of ['一键配置', '启动', '停止', '还原配置']) assert.ok(controls.includes(`>${label}</Button>`));
  assert.match(controls, /modal\.confirm/);
  assert.match(controls, /默认跳过权限确认/);
  assert.match(controls, /同步 JoyCode 模型/);
  assert.match(controls, /await window\.agent\.joycodeTerminalStatus/);
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  assert.match(preload, /joycodeTerminalAction: \(action\) => ipcRenderer\.invoke\('joycodeGateway:terminalAction', action\)/);
  assert.doesNotMatch(preload, /require\(['"]\.\./);
  const constantsContext = {};
  vm.runInNewContext(preload.slice(preload.indexOf('const JOYCODE_TERMINAL_ACTION'), preload.indexOf('const APP_OPEN_CONVERSATIONS_CHANNEL')) + '\nthis.actions = JOYCODE_TERMINAL_ACTION;', constantsContext);
  assert.deepEqual({ ...constantsContext.actions }, JOYCODE_TERMINAL_ACTION);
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
