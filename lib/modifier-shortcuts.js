'use strict';

const MODIFIER_SHORTCUTS = new Set([
  'Control',
  'Option',
  'Command',
  'DoubleControl',
  'DoubleOption',
  'DoubleCommand',
]);

function isModifierShortcut(shortcut) {
  return MODIFIER_SHORTCUTS.has(shortcut);
}

function shortcutForModifierTap(modifier, count) {
  if (!['Control', 'Option', 'Command'].includes(modifier)) return '';
  return count === 2 ? `Double${modifier}` : modifier;
}

function electronAccelerator(shortcut) {
  return String(shortcut || '').replaceAll('Option', 'Alt');
}

module.exports = { electronAccelerator, isModifierShortcut, shortcutForModifierTap };
