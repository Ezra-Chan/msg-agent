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
