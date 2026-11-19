'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WORKSPACE_OPENERS, vscodeOpenCommand } = require('../app/workspace-ipc');

const openersById = new Map(WORKSPACE_OPENERS.map((opener) => [opener.id, opener]));

test('macOS VS Code 独立窗口通过应用传递参数，不受已有窗口设置影响', () => {
  const target = '/Users/example/项目 总览.code-workspace';
  assert.deepEqual(vscodeOpenCommand({ command: '/usr/bin/open', appName: 'Visual Studio Code' }, target, 'darwin'), {
    command: '/usr/bin/open', args: ['-n', '-a', 'Visual Studio Code', '--args', '--new-window', target],
  });
});

test('Windows、Linux 和 macOS CLI 后备均通过单独参数打开路径', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const command = platform === 'win32' ? 'C:\\Program Files\\Microsoft VS Code\\Code.exe' : 'code';
    const target = platform === 'win32' ? 'C:\\开发目录\\项目 总览.code-workspace' : '/tmp/需求 工作区';
    assert.deepEqual(vscodeOpenCommand({ command }, target, platform), { command, args: ['--new-window', target] });
  }
});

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
