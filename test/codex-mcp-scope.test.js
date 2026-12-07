'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  buildDisabledGlobalMcpArgs,
  readGlobalMcpServerNames,
} = require('../lib/codex-mcp-bridge');

function makeConfigDir(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-mcp-scope-'));
  fs.writeFileSync(path.join(dir, 'config.toml'), text);
  return dir;
}

test('读取全局 MCP 名称时兼容子表和带引号的键', () => {
  const dir = makeConfigDir([
    '[mcp_servers.playwright]',
    'command = "npx"',
    '[mcp_servers.jd-sso.env]',
    'A = "b"',
    '[mcp_servers."a.b"]',
    'command = "x"',
    '[profiles.fast.mcp_servers.ignored]',
    'command = "y"',
  ].join('\n'));
  try {
    assert.deepEqual(readGlobalMcpServerNames({ configPath: path.join(dir, 'config.toml') }), [
      'playwright',
      'jd-sso',
      'a.b',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('只禁用不在本次白名单里的全局 MCP', () => {
  const dir = makeConfigDir([
    '[mcp_servers.playwright]',
    'command = "npx"',
    '[mcp_servers.codegraph]',
    'command = "codegraph"',
    '[mcp_servers.jd-sso]',
    'command = "jd-sso"',
  ].join('\n'));
  try {
    const args = buildDisabledGlobalMcpArgs(JSON.stringify({
      mcpServers: { codegraph: { command: 'codegraph' } },
    }), { configPath: path.join(dir, 'config.toml') });
    assert.deepEqual(args, [
      '-c', 'mcp_servers.playwright.enabled=false',
      '-c', 'mcp_servers.jd-sso.enabled=false',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('配置不存在时不追加任何禁用参数', () => {
  assert.deepEqual(buildDisabledGlobalMcpArgs(null, { configPath: '/tmp/definitely-missing-config.toml' }), []);
});

test('App Server 启动参数包含非白名单全局 MCP 的禁用项', async (context) => {
  const dir = makeConfigDir([
    '[mcp_servers.playwright]',
    'command = "npx"',
    '[mcp_servers.codegraph]',
    'command = "codegraph"',
  ].join('\n'));
  const child = new EventEmitter();
  child.stdin = { write() {}, end() {}, destroyed: false, writableEnded: false };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  const spawnCalls = [];
  context.mock.method(require('node:child_process'), 'spawn', (...args) => {
    spawnCalls.push(args);
    return child;
  });
  delete require.cache[require.resolve('../lib/codex-app-server')];
  const { callCodexAppServer } = require('../lib/codex-app-server');
  try {
    const promise = callCodexAppServer('/usr/bin/codex', 'hi', {
      cwd: dir,
      env: { ...process.env, CODEX_HOME: dir },
      mcpConfig: JSON.stringify({ mcpServers: { codegraph: { command: 'codegraph' } } }),
    });
    assert.equal(spawnCalls.length, 1);
    const args = spawnCalls[0][1];
    assert.ok(args.includes('mcp_servers.playwright.enabled=false'));
    assert.ok(!args.includes('mcp_servers.codegraph.enabled=false'));
    assert.ok(args.includes('app-server'));
    const appServerIndex = args.indexOf('app-server');
    const configIndexes = args
      .map((arg, index) => (arg.startsWith('mcp_servers.') ? index : -1))
      .filter((index) => index >= 0);
    assert.ok(configIndexes.length > 0);
    assert.ok(configIndexes.every((index) => index < appServerIndex));
    child.emit('close', 1);
    await assert.rejects(promise);
  } finally {
    delete require.cache[require.resolve('../lib/codex-app-server')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
