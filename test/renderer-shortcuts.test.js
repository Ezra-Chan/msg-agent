'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const modulePath = path.join(__dirname, '..', 'app', 'renderer', 'src', 'utils', 'shortcuts.js');
const source = fs.readFileSync(modulePath, 'utf8');
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'MacIntel' },
});

test('Mac 组合键区分 Command、Control 和 Option', async () => {
  const { DEFAULT_SHORTCUTS, matchesShortcut, shortcutFromEvent, shortcutsConflict } = await import(moduleUrl);
  const controlEvent = {
    type: 'keydown', key: 'k', code: 'KeyK', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
  };
  const optionEvent = {
    type: 'keydown', key: '˚', code: 'KeyK', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false,
  };

  assert.equal(shortcutFromEvent(controlEvent), 'Control+K');
  assert.equal(shortcutFromEvent(optionEvent), 'Option+K');
  assert.equal(matchesShortcut(controlEvent, 'Control+K'), true);
  assert.equal(matchesShortcut(controlEvent, 'Command+K'), false);
  assert.equal(matchesShortcut(controlEvent, 'CommandOrControl+K'), true);
  assert.equal(shortcutsConflict('CommandOrControl+K', 'Control+K'), true);
  assert.equal(shortcutsConflict('CommandOrControl+K', 'Command+K'), true);
  assert.equal(shortcutsConflict('Command+K', 'Control+K'), false);
  assert.equal(DEFAULT_SHORTCUTS.newConversation, 'Control+N');
  assert.equal(matchesShortcut({ ...controlEvent, key: 'n', code: 'KeyN' }, DEFAULT_SHORTCUTS.newConversation), true);
  assert.equal(matchesShortcut({ ...controlEvent, key: 'n', code: 'KeyN', ctrlKey: false, metaKey: true }, DEFAULT_SHORTCUTS.newConversation), false);
});

test('单按与双按同一修饰键视为冲突', async () => {
  const { shortcutsConflict } = await import(moduleUrl);
  assert.equal(shortcutsConflict('Control', 'DoubleControl'), true);
  assert.equal(shortcutsConflict('DoubleOption', 'Option'), true);
  assert.equal(shortcutsConflict('Command', 'DoubleCommand'), true);
  assert.equal(shortcutsConflict('Control', 'DoubleOption'), false);
});

test('Mac 修饰键支持单击和连续双击', async () => {
  const { createShortcutEventTracker, matchesShortcut } = await import(moduleUrl);
  const tracker = createShortcutEventTracker({ doubleTapIntervalMs: 400 });
  const event = (type, timeStamp) => ({
    type,
    timeStamp,
    key: 'Control',
    code: 'ControlLeft',
    ctrlKey: type === 'keydown',
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
  });

  assert.equal(tracker.handle(event('keydown', 10)), '');
  assert.equal(tracker.handle(event('keyup', 100)), 'Control');
  tracker.handle(event('keydown', 200));
  const doubleControl = tracker.handle(event('keyup', 350));
  assert.equal(doubleControl, 'DoubleControl');
  assert.equal(matchesShortcut(event('keyup', 350), 'DoubleControl', doubleControl), true);
});

test('修饰键参与组合键时不触发单键快捷键', async () => {
  const { createShortcutEventTracker } = await import(moduleUrl);
  const tracker = createShortcutEventTracker();
  tracker.handle({
    type: 'keydown', timeStamp: 10, key: 'Control', code: 'ControlLeft', ctrlKey: true,
    metaKey: false, altKey: false, shiftKey: false, repeat: false,
  });
  assert.equal(tracker.handle({
    type: 'keydown', timeStamp: 20, key: 'c', code: 'KeyC', ctrlKey: true,
    metaKey: false, altKey: false, shiftKey: false, repeat: false,
  }), 'Control+C');
  assert.equal(tracker.handle({
    type: 'keyup', timeStamp: 30, key: 'Control', code: 'ControlLeft', ctrlKey: false,
    metaKey: false, altKey: false, shiftKey: false, repeat: false,
  }), '');
});
