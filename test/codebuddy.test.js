'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');

test('CodeBuddy 可选模型为 WorkBuddy 与 CodeBuddy 的去重并集', () => {
  const { CODEBUDDY_MODELS, codebuddyModelCatalog } = require('../lib/codebuddy-config');
  const values = CODEBUDDY_MODELS.map((model) => model.model);

  assert.equal(CODEBUDDY_MODELS.length, 48);
  assert.equal(new Set(values).size, 48);
  assert.ok(values.includes('kimi-k3.2-flash'));
  assert.ok(values.includes('qwen4-max'));
  assert.ok(values.includes('gpt-6.3-astra'));
  assert.ok(values.includes('fast-model'));
  assert.ok(values.includes('gpt-5.6-sol'));
  assert.equal(codebuddyModelCatalog().length, 49);
});

test('CodeBuddy 路径解析优先使用显式路径并支持 ~/.local/bin', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-codebuddy-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const binDir = path.join(home, '.local', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, 'codebuddy');
  fs.writeFileSync(bin, '#!/bin/sh\n');
  fs.chmodSync(bin, 0o755);

  const { resolveCodebuddy, resolveCodebuddyCandidates } = require('../lib/codebuddy');
  const env = { PATH: '', CODEBUDDY_BIN: bin };
  assert.equal(resolveCodebuddy({ home, env, platform: 'darwin' }), bin);
  assert.deepEqual(resolveCodebuddyCandidates({ home, env, platform: 'darwin' }), [bin]);
});

test('CodeBuddy 环境变量保留 PATH 并补充 CLI 所在目录', () => {
  const { buildCodebuddyEnv } = require('../lib/codebuddy');
  const env = buildCodebuddyEnv({ PATH: '/usr/bin' }, '/tmp/codebuddy');
  assert.equal(env.PATH, `/tmp${path.delimiter}/usr/bin`);
});

test('CodeBuddy 推理强度 none 映射为 CLI 支持的 minimal', () => {
  const { codebuddyEffort } = require('../lib/codebuddy');
  assert.equal(codebuddyEffort('none'), 'minimal');
  assert.equal(codebuddyEffort('high'), 'high');
  assert.equal(codebuddyEffort(''), null);
});

test('CodeBuddy JSON 输出从事件数组提取 result 事件', () => {
  const { parseCodebuddyJsonOutput } = require('../lib/codebuddy');
  const result = parseCodebuddyJsonOutput([
    { type: 'system', subtype: 'init' },
    { type: 'result', result: '完成', session_id: 'session-1', is_error: false },
  ]);
  assert.equal(result.result, '完成');
  assert.equal(result.session_id, 'session-1');
  assert.throws(() => parseCodebuddyJsonOutput([{ type: 'system' }]), /未返回 result 事件/);
});

test('callCodebuddy 复用 Claude 风格适配层并传入 CodeBuddy 配置', async (t) => {
  const claude = require('../lib/claude');
  let captured;
  mock.method(claude, 'callClaudeLike', async (prompt, opts, profile) => {
    captured = { prompt, opts, profile };
    return { result: 'ok', isError: false };
  });
  t.after(() => {
    mock.restoreAll();
    delete require.cache[require.resolve('../lib/codebuddy')];
  });
  delete require.cache[require.resolve('../lib/codebuddy')];
  const { callCodebuddy } = require('../lib/codebuddy');

  const result = await callCodebuddy('hello', { model: 'fast-model', effort: 'none', cwd: '/tmp' });

  assert.equal(result.result, 'ok');
  assert.equal(captured.prompt, 'hello');
  assert.equal(captured.opts.model, 'fast-model');
  assert.equal(captured.opts.effort, 'minimal');
  assert.equal(captured.profile.label, 'CodeBuddy');
  assert.equal(captured.profile.defaultTimeoutMs, 10 * 60 * 1000);
  assert.equal(typeof captured.profile.resolveBin, 'function');
  assert.equal(typeof captured.profile.buildEnv, 'function');
  assert.equal(typeof captured.profile.parseJsonOutput, 'function');
});
