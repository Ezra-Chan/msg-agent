'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DECO_SERVER_NAME, wantsDeco, parseTomlSections, getDecoMcpServer,
} = require('../lib/deco-mcp-config');

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-deco-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test('Deco 只在明确提到高保真/线上代码时启用', () => {
  assert.equal(wantsDeco('先取 Deco 高保真代码'), true);
  assert.equal(wantsDeco('取线上代码还原页面'), true);
  assert.equal(wantsDeco('获取设计稿代码'), true);
  assert.equal(wantsDeco('修复登录页白屏'), false);
});

test('Codex TOML 配置能解析多行 args', () => {
  const sections = parseTomlSections(`
[mcp_servers.deco-mcp-server-prod]
args = [
  "run",
  "-y",
]
command = "/bin/volta"
`);
  assert.deepEqual(sections['mcp_servers.deco-mcp-server-prod'].args, ['run', '-y']);
  assert.equal(sections['mcp_servers.deco-mcp-server-prod'].command, '/bin/volta');
});

test('Claude 从当前项目或根配置读取 Deco', (t) => {
  const home = tempHome(t);
  writeJson(path.join(home, '.claude.json'), {
    mcpServers: {
      [DECO_SERVER_NAME]: { type: 'sse', url: 'http://root/deco' },
    },
    projects: {
      '/work/demo': {
        mcpServers: {
          [DECO_SERVER_NAME]: { type: 'sse', url: 'http://project/deco' },
        },
      },
    },
  });
  assert.equal(getDecoMcpServer('claude', { home, cwd: '/work/demo/src' }).url, 'http://project/deco');
  assert.equal(getDecoMcpServer('claude', { home, cwd: '/other' }).url, 'http://root/deco');
});

test('Codex 从自己的 config.toml 读取 Deco', (t) => {
  const home = tempHome(t);
  const codexHome = path.join(home, '.codex');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'), `
[mcp_servers.deco-mcp-server-prod]
args = [
  "run",
  "mcp-remote",
  "http://codex/deco",
]
command = "/bin/volta"
`);
  const server = getDecoMcpServer('codex', { home, env: { CODEX_HOME: codexHome } });
  assert.equal(server.command, '/bin/volta');
  assert.deepEqual(server.args, ['run', 'mcp-remote', 'http://codex/deco']);
});

test('JoyCode 的 Deco 被禁用时不挂载，启用后使用 sse', (t) => {
  const home = tempHome(t);
  const joycodeHome = path.join(home, '.joycode');
  const file = path.join(joycodeHome, 'joycode-mcp.json');
  const env = { JOYCODE_HOME: joycodeHome };
  writeJson(file, { mcpServers: { 'Deco MCP（Relay官方MCP）': { type: 'sse', url: 'http://joy/deco', disabled: true } } });
  assert.equal(getDecoMcpServer('joycode', { home, env }), null);
  writeJson(file, { mcpServers: { 'Deco MCP（Relay官方MCP）': { type: 'sse', url: 'http://joy/deco', disabled: false } } });
  assert.equal(getDecoMcpServer('joycode', { home, env }).url, 'http://joy/deco');
});

test('DSH 不支持 MCP，不挂载 Deco', () => {
  assert.equal(getDecoMcpServer('deepseek', { home: '/tmp' }), null);
});

test('dispatcher 按条件把 Deco 注入 mcpConfig 和只读白名单', () => {
  const source = fs.readFileSync(path.join(__dirname, '../lib/dispatcher.js'), 'utf8');
  assert.match(source, /wantsDeco\(/);
  assert.match(source, /getDecoMcpServer\(opts\.engine/);
  assert.match(source, /\[DECO_SERVER_NAME\]: decoMcp/);
  assert.match(source, /mcp__\$\{DECO_SERVER_NAME\}/);
  assert.match(source, /【Deco 高保真代码】/);
});
