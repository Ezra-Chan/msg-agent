'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-config-'));
process.env.MSG_AGENT_DATA = dataDir;

const { DEFAULTS, loadConfig, saveConfig } = require('../app/config');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('默认推理强度按默认引擎归一化并持久化', () => {
  assert.equal(DEFAULTS.defaultEffort, null);

  const codexConfig = saveConfig({ defaultEngine: 'codex', defaultEffort: 'minimal' });
  assert.equal(codexConfig.defaultEffort, 'none');
  assert.equal(loadConfig().defaultEffort, 'none');

  const deepseekConfig = saveConfig({ ...codexConfig, defaultEngine: 'deepseek', defaultEffort: 'high' });
  assert.equal(deepseekConfig.defaultEffort, null);
  assert.equal(loadConfig().defaultEffort, null);
});
