export const DEFAULT_SHORTCUTS = Object.freeze({
  showApp: 'CommandOrControl+1',
  search: 'CommandOrControl+F',
  searchConversation: 'CommandOrControl+Alt+F',
  openBuiltInEditor: 'CommandOrControl+D',
  openTerminal: 'CommandOrControl+T',
  searchWorkspaceText: 'CommandOrControl+Shift+F',
  searchWorkspaceFile: 'CommandOrControl+P',
  focusComposer: 'CommandOrControl+I',
  newConversation: 'Control+N',
  switchRunningConversation: 'CommandOrControl+E',
  toggleNotch: 'CommandOrControl+L',
  toggleBookmarkBar: 'CommandOrControl+B',
});

export const MODIFIER_TAP_INTERVAL_MS = 400;

const MODIFIER_KEYS = Object.freeze({
  Control: 'Control',
  Meta: 'Command',
  Alt: 'Option',
});

const MODIFIER_SHORTCUTS = new Set([
  'Control',
  'Option',
  'Command',
  'DoubleControl',
  'DoubleOption',
  'DoubleCommand',
]);

function isMacPlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return String(platform).toLowerCase().includes('mac');
}

function normalizedKey(event) {
  if (event.code?.startsWith('Key')) return event.code.slice(3).toUpperCase();
  if (event.code?.startsWith('Digit')) return event.code.slice(5);
  if (event.key === ' ') return 'Space';
  if (event.key === 'Escape') return 'Esc';
  if (event.key.length === 1) return event.key.toUpperCase();
  return event.key;
}

function modifierFromEvent(event) {
  return MODIFIER_KEYS[event.key] || '';
}

function hasOtherModifier(event, modifier) {
  return (event.metaKey && modifier !== 'Command')
    || (event.ctrlKey && modifier !== 'Control')
    || (event.altKey && modifier !== 'Option')
    || event.shiftKey;
}

export function shortcutFromEvent(event) {
  if (modifierFromEvent(event) || event.key === 'Shift') return '';

  const parts = [];
  if (isMacPlatform()) {
    if (event.metaKey) parts.push('Command');
    if (event.ctrlKey) parts.push('Control');
    if (event.altKey) parts.push('Option');
  } else {
    if (event.metaKey || event.ctrlKey) parts.push('CommandOrControl');
    if (event.altKey) parts.push('Alt');
  }
  if (event.shiftKey) parts.push('Shift');

  const key = normalizedKey(event);
  if (!key || (!parts.length && key.length === 1)) return '';
  return [...parts, key].join('+');
}

export function createShortcutEventTracker({ doubleTapIntervalMs = MODIFIER_TAP_INTERVAL_MS } = {}) {
  const pressed = new Map();
  const lastTapAt = new Map();

  return {
    handle(event) {
      if (!isMacPlatform()) return event.type === 'keydown' ? shortcutFromEvent(event) : '';

      const modifier = modifierFromEvent(event);
      if (event.type === 'keydown') {
        if (modifier) {
          if (event.repeat) return '';
          pressed.forEach((state) => { state.chorded = true; });
          pressed.set(modifier, { chorded: hasOtherModifier(event, modifier) });
          return '';
        }
        pressed.forEach((state) => { state.chorded = true; });
        return shortcutFromEvent(event);
      }

      if (event.type !== 'keyup' || !modifier) return '';
      const state = pressed.get(modifier);
      pressed.delete(modifier);
      if (!state || state.chorded) return '';

      const now = Number.isFinite(event.timeStamp) ? event.timeStamp : Date.now();
      const previousTapAt = lastTapAt.get(modifier) || 0;
      if (previousTapAt && now - previousTapAt <= doubleTapIntervalMs) {
        lastTapAt.delete(modifier);
        return `Double${modifier}`;
      }
      lastTapAt.set(modifier, now);
      return modifier;
    },
  };
}

export function matchesShortcut(event, shortcut, trackedShortcut = '') {
  if (!shortcut) return false;
  if (MODIFIER_SHORTCUTS.has(shortcut)) return trackedShortcut === shortcut;
  if (event.type && event.type !== 'keydown') return false;

  const parts = String(shortcut).split('+').filter(Boolean);
  const key = parts[parts.length - 1];
  const commandOrControl = parts.includes('CommandOrControl');
  const command = parts.includes('Command');
  const control = parts.includes('Control');
  const option = parts.includes('Option') || parts.includes('Alt');

  if (commandOrControl) {
    if (!event.metaKey && !event.ctrlKey) return false;
  } else if (event.metaKey !== command) return false;
  if (!commandOrControl && event.ctrlKey !== control) return false;
  if (event.altKey !== option) return false;
  if (event.shiftKey !== parts.includes('Shift')) return false;
  return normalizedKey(event) === key;
}

export function shortcutsConflict(firstShortcut, secondShortcut) {
  if (!firstShortcut || !secondShortcut) return false;
  const variants = (shortcut) => {
    const normalized = String(shortcut).replaceAll('Alt', 'Option');
    if (MODIFIER_SHORTCUTS.has(normalized)) return [normalized.replace(/^Double/, '')];
    if (!normalized.includes('CommandOrControl')) return [normalized];
    return [
      normalized.replaceAll('CommandOrControl', 'Command'),
      normalized.replaceAll('CommandOrControl', 'Control'),
    ];
  };
  const firstVariants = new Set(variants(firstShortcut));
  return variants(secondShortcut).some((shortcut) => firstVariants.has(shortcut));
}

export function shortcutLabel(shortcut) {
  if (!shortcut) return '未设置';
  const isMac = isMacPlatform();
  if (isMac && MODIFIER_SHORTCUTS.has(shortcut)) {
    const modifier = shortcut.replace('Double', '');
    const symbol = { Command: '⌘', Control: '⌃', Option: '⌥' }[modifier];
    return shortcut.startsWith('Double') ? `${symbol} ${symbol}` : symbol;
  }

  return String(shortcut)
    .replaceAll('CommandOrControl', isMac ? '⌘' : 'Ctrl')
    .replaceAll('Command', isMac ? '⌘' : 'Command')
    .replaceAll('Control', isMac ? '⌃' : 'Ctrl')
    .replaceAll('Option', isMac ? '⌥' : 'Alt')
    .replaceAll('Alt', isMac ? '⌥' : 'Alt')
    .replaceAll('Shift', isMac ? '⇧' : 'Shift')
    .replaceAll('+', isMac ? '' : '+');
}
