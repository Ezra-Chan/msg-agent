'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WORKSPACE_OPENERS } = require('../app/workspace-ipc');

const openersById = new Map(WORKSPACE_OPENERS.map((opener) => [opener.id, opener]));

test('工作区打开方式包含新增开发工具', () => {
  assert.equal(openersById.get('wechat-devtools')?.label, '微信开发者工具');
  assert.equal(openersById.get('android-studio')?.label, 'Android Studio');
  assert.equal(openersById.get('xcode')?.label, 'Xcode');
  assert.equal(openersById.get('joycode')?.label, 'JoyCode');
});

test('新增开发工具配置可供当前平台检测和启动', () => {
  assert.deepEqual(openersById.get('wechat-devtools')?.appNames, ['wechatwebdevtools', '微信开发者工具']);
  assert.equal(openersById.get('android-studio')?.appName, 'Android Studio');
  assert.equal(openersById.get('android-studio')?.command, 'studio');
  assert.equal(openersById.get('xcode')?.appName, 'Xcode');
  assert.equal(openersById.get('joycode')?.appName, 'JoyCode');
  assert.equal(openersById.get('joycode')?.command, 'joycode');
});
