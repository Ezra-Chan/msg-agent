'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  MULTI_AGENT_MODE,
  normalizeMultiAgentMode,
  codexMultiAgentArgs,
  codexReasoningEffort,
} = require('../lib/multi-agent-mode');

test('Ultra 仅作为 Codex 多智能体模式生效', () => {
  assert.equal(normalizeMultiAgentMode('codex', 'ULTRA'), MULTI_AGENT_MODE.ULTRA);
  assert.equal(normalizeMultiAgentMode('claude', 'ultra'), null);
  assert.equal(normalizeMultiAgentMode('codex', 'standard'), MULTI_AGENT_MODE.STANDARD);
});

test('Codex 的 Ultra 参数开启原生多智能体', () => {
  assert.deepEqual(codexMultiAgentArgs(MULTI_AGENT_MODE.ULTRA), [
    '--enable',
    'multi_agent',
  ]);
  assert.deepEqual(codexMultiAgentArgs(null), []);
  assert.equal(codexReasoningEffort('max', MULTI_AGENT_MODE.ULTRA), 'ultra');
  assert.equal(codexReasoningEffort('max', null), 'max');
});

test('Codex 续接命令使用已导出的推理强度转换函数', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app/main.js'), 'utf8');
  assert.match(source, /const \{[^}]*codexReasoningEffort[^}]*\} = require\('\.\.\/lib\/multi-agent-mode'\)/);
  assert.match(source, /const cliEffort = codexReasoningEffort\(effort, multiAgentMode\)/);
  assert.doesNotMatch(source, /codexCliReasoningEffort/);
});
