'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MANAGED_END,
  MANAGED_START,
  collectLegacyProviderNames,
  prepareCodexProviderConfig,
  replaceManagedBlock,
  syncCodexProviderConfig,
} = require('../lib/codex-provider-config');

function temporaryCodexHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codex-provider-'));
}

test('读取历史 Codex 会话使用的 msg-agent Provider', () => {
  const root = temporaryCodexHome();
  const sessionDir = path.join(root, 'sessions', '2026', '08', '29');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'rollout.jsonl'), `${JSON.stringify({
    type: 'session_meta',
    payload: {
      model_provider: 'msg_agent_5a20a1de4f4a',
      base_instructions: { text: 'x'.repeat(32 * 1024) },
    },
  })}\n${JSON.stringify({ type: 'event_msg' })}\n`);
  fs.writeFileSync(path.join(sessionDir, 'ignored.jsonl'), `${JSON.stringify({
    type: 'session_meta',
    payload: { model_provider: 'openai' },
  })}\n`);

  assert.deepEqual(collectLegacyProviderNames(root), ['msg_agent_5a20a1de4f4a']);
});

test('同步 Provider 到用户 config.toml 并为历史会话补别名', () => {
  const root = temporaryCodexHome();
  const sessionDir = path.join(root, 'sessions', '2026', '08', '29');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'config.toml'), 'model_reasoning_effort = "high"\n');
  fs.writeFileSync(path.join(sessionDir, 'rollout.jsonl'), `${JSON.stringify({
    type: 'session_meta',
    payload: { model_provider: 'msg_agent_5a20a1de4f4a' },
  })}\n`);
  const savedTokens = [];

  const result = syncCodexProviderConfig({
    id: 'jd_gateway_6572_openai-responses',
    label: '京东模型网关',
    baseUrl: 'http://llm-gw.jd.local/v1',
  }, 'secret-key', {
    codexHome: root,
    saveKeychainToken: (name, token) => {
      savedTokens.push([name, token]);
      return true;
    },
  });

  const config = fs.readFileSync(path.join(root, 'config.toml'), 'utf8');
  assert.equal(result.ok, true);
  assert.equal(result.auth, 'keychain');
  assert.match(config, /model_reasoning_effort = "high"/);
  assert.match(config, new RegExp(MANAGED_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(config, /\[model_providers\.msg_agent_5a20a1de4f4a\]/);
  assert.match(config, new RegExp(`\\[model_providers\\.${result.name}\\]`));
  assert.match(config, /base_url = "http:\/\/llm-gw\.jd\.local\/v1"/);
  assert.match(config, /command = "\/usr\/bin\/security"/);
  assert.match(config, new RegExp(MANAGED_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(savedTokens.map(([name]) => name).sort(), ['msg_agent_5a20a1de4f4a', result.name].sort());
  assert.ok(savedTokens.every(([, token]) => token === 'secret-key'));
});

test('同步 Provider 不覆盖其他已登记 Provider 的钥匙串', () => {
  const root = temporaryCodexHome();
  const sessionDir = path.join(root, 'sessions', '2026', '12', '16');
  const existingName = 'msg_agent_61f8da6c52e0';
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'rollout.jsonl'), `${JSON.stringify({
    type: 'session_meta',
    payload: { model_provider: existingName },
  })}\n`);
  fs.writeFileSync(path.join(root, 'msg-agent-model-providers.json'), `${JSON.stringify({
    providers: {
      [existingName]: {
        name: existingName,
        label: 'Headroom · 观星台',
        baseUrl: 'http://127.0.0.1:8790/v1',
        auth: 'keychain',
      },
    },
  })}\n`);
  const savedTokens = [];

  const result = syncCodexProviderConfig({
    id: 'provider_mxpkmf7f',
    label: '观星台',
    baseUrl: 'http://127.0.0.1:61149/v1',
  }, 'ephemeral-proxy-token', {
    codexHome: root,
    saveKeychainToken: (name, token) => {
      savedTokens.push([name, token]);
      return true;
    },
  });

  assert.deepEqual(savedTokens, [[result.name, 'ephemeral-proxy-token']]);
  const state = JSON.parse(fs.readFileSync(path.join(root, 'msg-agent-model-providers.json'), 'utf8'));
  assert.equal(state.providers[existingName].baseUrl, 'http://127.0.0.1:8790/v1');
});

test('重复同步只更新受管区块，不重复写入 Provider', () => {
  const root = temporaryCodexHome();
  const options = { codexHome: root, saveKeychainToken: () => false };
  const provider = { id: 'custom', label: 'Custom', baseUrl: 'https://example.com/v1' };

  syncCodexProviderConfig(provider, '', options);
  syncCodexProviderConfig({ ...provider, baseUrl: 'https://new.example.com/v1' }, '', options);

  const config = fs.readFileSync(path.join(root, 'config.toml'), 'utf8');
  assert.equal(config.split(MANAGED_START).length - 1, 1);
  assert.equal(config.split('[model_providers.').length - 1, 1);
  assert.match(config, /base_url = "https:\/\/new\.example\.com\/v1"/);
});

test('清理第三方工具重写后残留的未标记 Provider 表', () => {
  const stale = [
    '[model_providers.msg_agent_5a20a1de4f4a]',
    'name = "旧 Provider"',
    'base_url = "http://llm-gw.jd.local/v1"',
    'wire_api = "responses"',
    '  [model_providers.msg_agent_5a20a1de4f4a.auth]',
    '  command = "/usr/bin/security"',
    '  args = ["find-generic-password", "-w", "-a", "x", "-s", "com.msg-agent.codex-provider"]',
    '',
    '[model_providers.other]',
    'name = "保留我"',
    'base_url = "https://example.com/v1"',
  ].join('\n');
  const block = [
    '[model_providers.msg_agent_5a20a1de4f4a]',
    'name = "新 Provider"',
    'base_url = "http://llm-gw.jd.local/v1"',
    'wire_api = "responses"',
  ].join('\n');

  const result = replaceManagedBlock(`model = "keep"\n\n${stale}\n`, block);

  assert.equal(result.split('[model_providers.msg_agent_5a20a1de4f4a]').length - 1, 1);
  assert.doesNotMatch(result, /旧 Provider/);
  assert.doesNotMatch(result, /msg_agent_5a20a1de4f4a\.auth/);
  assert.match(result, /\[model_providers\.other\]/);
  assert.match(result, /name = "保留我"/);
  assert.match(result, /model = "keep"/);
  assert.equal(result.split(MANAGED_START).length - 1, 1);
});

test('钥匙串认证时运行参数不再重复注入 env_key', () => {
  const root = temporaryCodexHome();
  const result = prepareCodexProviderConfig({
    id: 'jd_gateway_9681_openai-responses',
    label: '京东模型网关',
    baseUrl: 'http://llm-gw.jd.local/v1',
  }, 'secret-key', {
    codexHome: root,
    saveKeychainToken: () => true,
  });

  assert.equal(result.synced.auth, 'keychain');
  assert.equal(result.runtime.args.some((arg) => arg.includes('.env_key=')), false);
  assert.deepEqual(result.runtime.env, {});
});

test('临时本地代理令牌只注入当前进程，不写入共享钥匙串', () => {
  const root = temporaryCodexHome();
  const savedTokens = [];
  const provider = {
    id: 'joycode',
    label: 'JoyCode',
    baseUrl: 'http://127.0.0.1:12345/v1',
    codexConfig: { id: 'joycode', baseUrl: 'http://127.0.0.1:12344/v1', apiKey: 'gateway-token', ephemeralAuth: true },
  };
  const options = { codexHome: root, saveKeychainToken: (...args) => { savedTokens.push(args); return true; } };

  const first = prepareCodexProviderConfig(provider, 'proxy-token-1', options);
  const second = prepareCodexProviderConfig(provider, 'proxy-token-2', options);
  const config = fs.readFileSync(path.join(root, 'config.toml'), 'utf8');

  assert.equal(first.synced.auth, '');
  assert.equal(second.synced.auth, '');
  assert.deepEqual(savedTokens, []);
  assert.doesNotMatch(config, /\[model_providers\.[^.]+\.auth\]/);
  assert.ok(first.runtime.args.some((arg) => arg.includes('.env_key=')));
  assert.ok(second.runtime.args.some((arg) => arg.includes('.env_key=')));
  const envKey = Object.keys(first.runtime.env)[0];
  assert.equal(first.runtime.env[envKey], 'proxy-token-1');
  assert.equal(second.runtime.env[envKey], 'proxy-token-2');
});
