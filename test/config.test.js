'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-config-'));
process.env.MSG_AGENT_DATA = dataDir;

const { CONFIG_PATH, DEFAULTS, loadConfig, saveConfig } = require('../app/config');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('完成提示音默认开启并可单独关闭', () => {
  assert.equal(DEFAULTS.completionSound, true);
  assert.equal(saveConfig({ notify: true, completionSound: false }).completionSound, false);
  assert.equal(loadConfig().completionSound, false);
});

test('常用引擎模型推理组合持久化', () => {
  assert.deepEqual(DEFAULTS.quickProfiles, []);
  const quickProfiles = [{ engine: 'codex', model: 'gpt-5', effort: 'high' }, { engine: 'claude', model: 'sonnet', effort: '' }];
  saveConfig({ quickProfiles });
  assert.deepEqual(loadConfig().quickProfiles, quickProfiles);
});

test('需求工作区目录默认使用应用数据目录并可配置持久化', () => {
  assert.equal(DEFAULTS.requirementWorkspaceDir, '');
  saveConfig({ requirementWorkspaceDir: '/Users/test/worktrees' });
  assert.equal(loadConfig().requirementWorkspaceDir, '/Users/test/worktrees');
});

test('JoyCode 登录态文件默认为空并可持久化', () => {
  assert.equal(DEFAULTS.joycodeAuthPath, '');
  saveConfig({ joycodeAuthPath: '  /Users/test/joycode-auth.json  ' });
  assert.equal(loadConfig().joycodeAuthPath, '/Users/test/joycode-auth.json');
  saveConfig({ joycodeAuthPath: '' });
  assert.equal(loadConfig().joycodeAuthPath, '');
});

test('默认推理强度按默认引擎归一化并持久化', () => {
  assert.equal(DEFAULTS.defaultEffort, null);

  const codexConfig = saveConfig({ defaultEngine: 'codex', defaultEffort: 'minimal' });
  assert.equal(codexConfig.defaultEffort, 'none');
  assert.equal(loadConfig().defaultEffort, 'none');

  const deepseekConfig = saveConfig({ ...codexConfig, defaultEngine: 'deepseek', defaultEffort: 'high' });
  assert.equal(deepseekConfig.defaultEffort, null);
  assert.equal(loadConfig().defaultEffort, null);
});

test('JoyAnywhere 配置默认关闭并限制轮询参数', () => {
  assert.equal(DEFAULTS.joyAnywhere.enabled, false);
  const config = saveConfig({ joyAnywhere: { enabled: true, pollIntervalMs: 200, permissionPolicy: 'unknown' } });
  assert.equal(config.joyAnywhere.enabled, true);
  assert.equal(config.joyAnywhere.pollIntervalMs, 1000);
  assert.equal(config.joyAnywhere.permissionPolicy, 'inherit');
  assert.equal(loadConfig().joyAnywhere.reportProgress, true);
});

test('首次使用初始化状态默认未完成并持久化', () => {
  assert.equal(DEFAULTS.firstRunSetup.completedAt, 0);
  const config = saveConfig({ firstRunSetup: { version: 1, completedAt: 1234567890 } });
  assert.equal(config.firstRunSetup.completedAt, 1234567890);
  assert.equal(loadConfig().firstRunSetup.completedAt, 1234567890);
});

test('旧版新任务默认快捷键迁移为 Control+N', () => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    shortcuts: {
      openTerminal: 'CommandOrControl+T',
      newConversation: 'CommandOrControl+N',
    },
  }));

  const config = loadConfig();
  assert.equal(DEFAULTS.shortcuts.newConversation, 'Control+N');
  assert.equal(config.shortcuts.newConversation, 'Control+N');
  assert.equal(config.shortcuts.openTerminal, 'CommandOrControl+T');
});
