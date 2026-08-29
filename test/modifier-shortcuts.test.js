'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { electronAccelerator, isModifierShortcut, shortcutForModifierTap } = require('../lib/modifier-shortcuts');

test('识别 Mac 单击和双击修饰键快捷键', () => {
  assert.equal(isModifierShortcut('Control'), true);
  assert.equal(isModifierShortcut('Option'), true);
  assert.equal(isModifierShortcut('DoubleCommand'), true);
  assert.equal(isModifierShortcut('Command+K'), false);
});

test('把修饰键点击转换为快捷键', () => {
  assert.equal(shortcutForModifierTap('Control', 1), 'Control');
  assert.equal(shortcutForModifierTap('Control', 2), 'DoubleControl');
  assert.equal(shortcutForModifierTap('Command', 2), 'DoubleCommand');
  assert.equal(shortcutForModifierTap('Shift', 2), '');
});

test('Electron 注册前将 Option 转为 Alt', () => {
  assert.equal(electronAccelerator('Option+K'), 'Alt+K');
  assert.equal(electronAccelerator('Command+Option+K'), 'Command+Alt+K');
});
