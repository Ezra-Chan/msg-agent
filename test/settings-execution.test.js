'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
const picker = source.slice(source.indexOf('function ExecutionModelPicker'), source.indexOf('function ProviderConfiguration'));

test('进入默认执行设置只展示缓存模型，不自动触发授权同步', () => {
  assert.match(picker, /cfg\.jdGateway\?\.authorizedModels/);
  assert.match(picker, /cfg\.modelCatalog\?\.\[selectedEngine\]/);
  assert.doesNotMatch(picker, /useEffect|syncStartedRef|silent/);
});

test('执行设置保留手动刷新授权、加载状态和失败提示', () => {
  assert.match(picker, /async function syncModels\(\)[\s\S]*?await window\.agent\.syncJdGatewayModels\(\)/);
  assert.match(picker, /setCfg\(result\.config\)/);
  assert.match(picker, /loading=\{syncing\} onClick=\{\(\) => syncModels\(\)\}>刷新授权/);
  assert.match(picker, /message\.success\(/);
  assert.match(picker, /catch \(error\)[\s\S]*?setSyncError\([\s\S]*?message\.error\([\s\S]*?finally \{\s*setSyncing\(false\)/);
  assert.match(picker, /\{syncError \? <Text type="danger"/);
});

test('运行选项支持选择需求工作区目录并说明已有目录不迁移', () => {
  assert.match(source, /Field label="需求工作区目录" info="[^"]*已有需求保持原目录，不会自动迁移/);
  assert.match(source, /pickProjectDir\('选择需求工作区目录'\)/);
  assert.match(source, /patchCfg\(\{ requirementWorkspaceDir: selected \}\)/);
});
