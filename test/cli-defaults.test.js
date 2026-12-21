'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseClaudeDefaults,
  parseCodebuddyDefaults,
  parseCodexDefaults,
  parseRootTomlString,
} = require('../lib/cli-defaults');

test('读取 Codex 顶层模型与推理强度', () => {
  const config = [
    'model = "gpt-5.6-sol"',
    'model_reasoning_effort = "max"',
    '',
    '[profiles.fast]',
    'model = "gpt-5.6-luna"',
  ].join('\n');

  assert.equal(parseRootTomlString(config, 'model'), 'gpt-5.6-sol');
  assert.deepEqual(parseCodexDefaults(config), { model: 'gpt-5.6-sol', effort: 'max', multiAgentMode: null });
});

test('Codex 未配置强度时使用 CLI 默认值', () => {
  assert.deepEqual(parseCodexDefaults('model = "gpt-5.6-sol"'), {
    model: 'gpt-5.6-sol',
    effort: 'medium',
    multiAgentMode: null,
  });
});

test('Codex Ultra 配置拆分为最高推理和多智能体模式', () => {
  assert.deepEqual(parseCodexDefaults('model_reasoning_effort = "ultra"'), {
    model: '',
    effort: 'max',
    multiAgentMode: 'ultra',
  });
});

test('读取 Claude 模型与推理强度并尊重环境变量', () => {
  const settings = JSON.stringify({ model: 'opus', effortLevel: 'medium' });
  assert.deepEqual(parseClaudeDefaults(settings, {}), { model: 'opus', effort: 'medium' });
  assert.deepEqual(parseClaudeDefaults(settings, { CLAUDE_CODE_EFFORT_LEVEL: 'max' }), {
    model: 'opus',
    effort: 'max',
  });
});

test('Claude 自动强度映射为 CLI 的实际默认值', () => {
  assert.deepEqual(parseClaudeDefaults('{"effortLevel":"auto"}', {}), {
    model: '',
    effort: 'high',
  });
});

test('读取 CodeBuddy 模型与推理强度并兼容 minimal 旧值', () => {
  assert.deepEqual(parseCodebuddyDefaults(JSON.stringify({ model: 'deepseek-v4.1-flash', effort: 'high' })), {
    model: 'deepseek-v4.1-flash',
    effort: 'high',
  });
  assert.deepEqual(parseCodebuddyDefaults('{"model":"fast-model"}'), {
    model: 'fast-model',
    effort: 'medium',
  });
  assert.deepEqual(parseCodebuddyDefaults('{"model":"fast-model","effortLevel":"minimal"}'), {
    model: 'fast-model',
    effort: 'none',
  });
});
