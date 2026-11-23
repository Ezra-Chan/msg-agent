'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const net = require('node:net');
const { JOYCODE_TERMINAL_ACTION } = require('../lib/joycode-terminal-constants');

const scriptPath = path.resolve('scripts/joycode-gateway-term.js');
const MANAGED_START = '# >>> msg-agent joycode gateway >>>';
const MANAGED_END = '# <<< msg-agent joycode gateway <<<';
const MODELS = ['GPT-6 Sol', 'Claude-Opus-5-hq', 'DeepSeek-V3'];

function fixture(context, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'joycode-terminal-'));
  context.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const moduleContext = { exports: {} };
  let running = true;
  let modelRequests = 0;
  const fakeHttp = {
    get: (requestOptions, callback) => {
      const request = { on: () => request, destroy: () => {} };
      if (requestOptions.path === '/v1/models') modelRequests += 1;
      const response = {
        statusCode: running ? 200 : 503,
        resume: () => {},
        setEncoding: () => {},
        on: (event, listener) => {
          if (event === 'data') listener(JSON.stringify(requestOptions.path === '/healthz'
            ? { status: 'ok', source: 'joycode-gateway' }
            : { data: MODELS.map((id) => ({ id })) }));
          if (event === 'end') listener();
        },
      };
      callback(response);
      return request;
    },
  };
  const env = { ...process.env };
  delete env.PKG_EXECPATH;
  const fakeProcess = {
    env,
    versions: options.electron ? { electron: '33.4.11' } : {},
    execPath: options.electron ? '/Applications/msg agent.app/Contents/MacOS/msg-agent' : process.execPath,
    pid: 999999,
    argv: [],
    kill: () => { running = false; },
  };
  function write(relativePath, content, mode) {
    const filePath = path.join(home, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, mode ? { mode } : {});
  }
  write('.joycode/gateway-term.json', JSON.stringify({ port: 18789, token: 'local-test-token', pid: 999999 }));
  write('.joycode/auth.json', '{"login":"keep"}');
  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), {
    module: moduleContext,
    __dirname: path.dirname(scriptPath),
    __filename: options.scriptPath || scriptPath,
    process: fakeProcess,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Buffer,
    setTimeout,
    require: (name) => {
      if (name === 'os') return { homedir: () => home };
      if (name === 'http') return fakeHttp;
      if (name.endsWith('lib/joycode-gateway')) return { readJoyCodeState: () => { if (options.loginError) throw new Error('尚未登录 JoyCode'); } };
      if (name.endsWith('lib/joycode-gateway-proxy')) return { startJoyCodeGatewayProxy: () => assert.fail('不应在测试进程中启动代理') };
      return require(name);
    },
  });
  return {
    ...moduleContext.exports,
    home,
    write,
    read: (relativePath) => fs.readFileSync(path.join(home, relativePath), 'utf8'),
    exists: (relativePath) => fs.existsSync(path.join(home, relativePath)),
    modelRequests: () => modelRequests,
    setRunning: (value) => { running = value; },
  };
}

test('配置先备份，重复配置不覆盖备份，还原原文件和权限且保留登录态', async (context) => {
  const terminal = fixture(context);
  const originals = {
    '.codex/config.toml': 'model = "original"\n\n',
    '.zshrc': 'export ORIGINAL=1\n',
    '.bashrc': 'export ORIGINAL_BASH=1\n',
    '.codex/joycode.config.toml': 'model = "old-profile"\n',
    '.codex/joycode-model-catalog.json': '{"models":[{"slug":"old"}]}\n',
    '.claude/profiles/joycode-gateway.json': '{"original":true}\n',
  };
  for (const [relativePath, content] of Object.entries(originals)) terminal.write(relativePath, content, 0o600);
  const result = await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  assert.equal(result.status.configured, true);
  assert.equal(result.status.running, true);
  const backup = terminal.read('.joycode/gateway-term-backup.json');
  assert.equal(fs.statSync(path.join(terminal.home, '.joycode/gateway-term-backup.json')).mode & 0o777, 0o600);
  assert.match(terminal.read('.zshrc'), /jcodex\(\).*codex --profile joycode/);
  assert.doesNotMatch(terminal.read('.zshrc'), /export ANTHROPIC/);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  assert.equal(terminal.read('.joycode/gateway-term-backup.json'), backup);
  assert.equal(terminal.read('.zshrc').split(MANAGED_START).length, 2);
  const restored = await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.RESTORE);
  assert.equal(restored.status.configured, false);
  assert.equal(restored.status.running, false);
  for (const [relativePath, content] of Object.entries(originals)) {
    assert.equal(terminal.read(relativePath), content);
    assert.equal(fs.statSync(path.join(terminal.home, relativePath)).mode & 0o777, 0o600);
  }
  assert.equal(terminal.read('.joycode/auth.json'), '{"login":"keep"}');
  assert.equal(terminal.exists('.joycode/gateway-term-backup.json'), false);
});

test('还原保留配置后的共享配置改动，删除新建专用文件，重复还原幂等', async (context) => {
  const terminal = fixture(context);
  terminal.write('.zshrc', 'export USER_CONFIG=1\n');
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  terminal.write('.codex/config.toml', `${terminal.read('.codex/config.toml')}\n[model_providers.msg_agent_test]\nname = "Application Provider"\n`);
  terminal.write('.zshrc', `${terminal.read('.zshrc')}\nexport ADDED_LATER=1\n`);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.RESTORE);
  assert.match(terminal.read('.codex/config.toml'), /model_providers\.msg_agent_test/);
  assert.doesNotMatch(terminal.read('.codex/config.toml'), /joycode_gateway|msg-agent joycode gateway/);
  assert.match(terminal.read('.zshrc'), /USER_CONFIG=1[\s\S]*ADDED_LATER=1/);
  for (const relativePath of ['.codex/joycode.config.toml', '.codex/joycode-model-catalog.json', '.claude/profiles/joycode-gateway.json']) assert.equal(terminal.exists(relativePath), false);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.RESTORE);
  assert.match(terminal.read('.zshrc'), /ADDED_LATER=1/);
});

test('停止代理保留配置和备份', async (context) => {
  const terminal = fixture(context);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  const stopped = await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.STOP);
  assert.equal(stopped.status.running, false);
  assert.equal(stopped.status.configured, true);
  assert.equal(stopped.status.backedUp, true);
});

test('终端未配置时同步不写用户文件；已配置时使用本次模型而非守护进程旧目录', async (context) => {
  const terminal = fixture(context);
  assert.equal(await terminal.syncTerminalCatalog([{ model: 'GPT-New' }]), false);
  assert.equal(terminal.exists('.codex/joycode-model-catalog.json'), false);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  const requests = terminal.modelRequests();
  assert.equal(await terminal.syncTerminalCatalog([{ model: 'GPT-New' }, { model: 'Claude-New' }]), true);
  assert.equal(terminal.modelRequests(), requests);
  assert.deepEqual(JSON.parse(terminal.read('.codex/joycode-model-catalog.json')).models.map((model) => model.slug), ['GPT-New']);
  terminal.setRunning(false);
  await terminal.syncTerminalCatalog([{ model: 'GPT-Offline' }]);
  assert.deepEqual(JSON.parse(terminal.read('.codex/joycode-model-catalog.json')).models.map((model) => model.slug), ['GPT-Offline']);
});

test('旧版无备份还原仅清理可识别文件，并提醒无法找回被覆盖内容', async (context) => {
  const terminal = fixture(context);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  fs.unlinkSync(path.join(terminal.home, '.joycode/gateway-term-backup.json'));
  terminal.write('.claude/profiles/joycode-gateway.json', '{"custom":"keep"}');
  const result = await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.RESTORE);
  assert.match(result.message, /旧版未备份/);
  assert.equal(terminal.exists('.codex/joycode.config.toml'), false);
  assert.equal(terminal.exists('.codex/joycode-model-catalog.json'), false);
  assert.equal(terminal.read('.claude/profiles/joycode-gateway.json'), '{"custom":"keep"}');
});

test('旧版升级后仍可移除旧 managed 块，不恢复终端接入', async (context) => {
  const terminal = fixture(context);
  terminal.write('.codex/config.toml', `model = "keep"\n${MANAGED_START}\n[model_providers.joycode_gateway]\n${MANAGED_END}\n`);
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.RESTORE);
  assert.equal(terminal.read('.codex/config.toml'), 'model = "keep"\n');
});

test('无登录态或无 GPT 模型时不修改终端配置', async (context) => {
  const terminal = fixture(context, { loginError: true });
  await assert.rejects(terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS }), /尚未登录/);
  assert.equal(terminal.exists('.codex/config.toml'), false);
  assert.equal(terminal.exists('.joycode/gateway-term-backup.json'), false);
  const noGpt = fixture(context);
  await assert.rejects(noGpt.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: ['Claude-Opus-5-hq'] }), /GPT/);
  assert.equal(noGpt.exists('.codex/config.toml'), false);
});

test('未知操作和无效备份不修改配置', async (context) => {
  const terminal = fixture(context);
  await assert.rejects(terminal.terminalAction('invalid'), /不支持/);
  terminal.write('.joycode/gateway-term-backup.json', '{"files":[]}');
  await assert.rejects(terminal.terminalAction(JOYCODE_TERMINAL_ACTION.RESTORE), /备份无效/);
  assert.equal((await terminal.terminalStatus()).running, true);
});

test('进程状态过期时停止仅清理记录，不发送信号到其他进程', async (context) => {
  const terminal = fixture(context);
  terminal.setRunning(false);
  const result = await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.STOP);
  assert.equal(result.status.running, false);
  assert.equal(JSON.parse(terminal.read('.joycode/gateway-term.json')).pid, 0);
});

test('打包后 Shell 自动启动命令正确引用含空格路径和 unpacked 脚本', async (context) => {
  const terminal = fixture(context, {
    electron: true,
    scriptPath: '/Applications/msg agent.app/Contents/Resources/app.asar/scripts/joycode-gateway-term.js',
  });
  terminal.write('.zshrc', '');
  await terminal.terminalAction(JOYCODE_TERMINAL_ACTION.SETUP, { models: MODELS });
  assert.match(terminal.read('.zshrc'), /ELECTRON_RUN_AS_NODE=1 "\/Applications\/msg agent.app/);
  assert.match(terminal.read('.zshrc'), /app\.asar\.unpacked\/scripts\/joycode-gateway-term\.js" start/);
  const packageConfig = require('../package.json');
  assert.ok(packageConfig.build.files.includes('scripts/joycode-gateway-term.js'));
  for (const relativePath of ['scripts/joycode-gateway-term.js', 'lib/joycode-gateway.js', 'lib/joycode-gateway-proxy.js', 'lib/joycode-terminal-constants.js']) assert.ok(packageConfig.build.asarUnpack.includes(relativePath));
});

test('首次启动失败正确返回非零退出码，不残留假成功状态', (context) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'joycode-terminal-cli-'));
  context.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home };
  delete env.PKG_EXECPATH;
  delete env.JOYCODE_GATEWAY_TERM_CHILD;
  const result = spawnSync(process.execPath, [scriptPath, 'start'], { env, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /尚未登录 JoyCode/);
  assert.equal(fs.existsSync(path.join(home, '.joycode/gateway-term.json')), false);
});

test('真实 CLI 配置在后台启动成功后退出，可停止重启并还原，不访问上游', async (context) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'joycode-terminal-daemon-'));
  const statePath = path.join(home, '.joycode/gateway-term.json');
  context.after(() => {
    try {
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (state.pid) process.kill(state.pid, 'SIGTERM');
    } catch (_) {}
    fs.rmSync(home, { recursive: true, force: true });
  });
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  fs.mkdirSync(path.join(home, '.joycode'));
  fs.writeFileSync(statePath, JSON.stringify({ port, token: 'integration-test-token', pid: 0 }));
  fs.writeFileSync(path.join(home, '.joycode/auth.json'), JSON.stringify({ tokens: { access_token: 'fake-login' }, login_type: 'ERP', base_url: 'https://example.invalid' }));
  fs.writeFileSync(path.join(home, '.zshrc'), 'export ORIGINAL=1\n');
  const fakeCliPath = path.join(home, 'joycode-cli');
  fs.writeFileSync(fakeCliPath, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify({ official: MODELS.map((model) => ({ model })) }))});\n`, { mode: 0o700 });
  const env = { ...process.env, HOME: home, MSG_AGENT_JOYCODE_BIN: fakeCliPath };
  delete env.PKG_EXECPATH;
  delete env.JOYCODE_GATEWAY_TERM_CHILD;
  delete env.MSG_AGENT_JOYCODE_AUTH_JSON;
  const execute = promisify(execFile);
  const runCommand = (command) => execute(process.execPath, [scriptPath, command], { env, timeout: 10000 });
  const setup = await runCommand('setup');
  assert.match(setup.stdout, /完成/);
  const firstState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.ok(firstState.pid);
  assert.match((await runCommand('status')).stdout, /运行中/);
  await runCommand('stop');
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).pid, 0);
  await runCommand('start');
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).token, firstState.token);
  assert.match((await runCommand('models')).stdout, /GPT-6 Sol/);
  const restore = await runCommand('restore');
  assert.match(restore.stdout, /已还原/);
  assert.equal(fs.readFileSync(path.join(home, '.zshrc'), 'utf8'), 'export ORIGINAL=1\n');
  assert.equal(fs.existsSync(path.join(home, '.codex/config.toml')), false);
  assert.equal(fs.existsSync(path.join(home, '.joycode/auth.json')), true);
});
