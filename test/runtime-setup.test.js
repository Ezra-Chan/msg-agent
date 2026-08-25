'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  npmInstallArgs,
  npmInstallEnv,
  STARTUP_RUNTIME_IDS,
} = require('../lib/runtime-setup');

test('启动时只检查基础运行时，不检查 DeepSeek', () => {
  assert.deepEqual(STARTUP_RUNTIME_IDS, ['claude', 'codex']);
});

test('macOS 使用用户目录安装 Codex，无需 sudo', () => {
  assert.deepEqual(
    npmInstallArgs('@openai/codex', 'darwin', '/Users/tester'),
    ['install', '--global', '--prefix', '/Users/tester/.local', '@openai/codex'],
  );
});

test('Windows 保持 npm 默认全局安装目录', () => {
  assert.deepEqual(
    npmInstallArgs('@openai/codex', 'win32', 'C:\\Users\\tester'),
    ['install', '--global', '@openai/codex'],
  );
});

test('安装 Codex 时清理 npm 平台覆盖配置', () => {
  assert.deepEqual(npmInstallEnv({
    PATH: '/usr/local/bin',
    npm_config_platform: 'win32',
    NPM_CONFIG_ARCH: 'arm64',
    npm_config_target_platform: 'win32',
    npm_config_registry: 'https://registry.npmjs.org',
  }), {
    PATH: '/usr/local/bin',
    npm_config_registry: 'https://registry.npmjs.org',
  });
});
