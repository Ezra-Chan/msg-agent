export const DEFAULT_SHORTCUTS = Object.freeze({
  showApp: 'CommandOrControl+1',
  search: 'CommandOrControl+F',
  openBuiltInEditor: 'CommandOrControl+D',
  openTerminal: 'CommandOrControl+T',
  searchWorkspaceText: 'CommandOrControl+Shift+F',
  searchWorkspaceFile: 'CommandOrControl+P',
  focusComposer: 'CommandOrControl+I',
  newConversation: 'CommandOrControl+N',
  switchRunningConversation: 'CommandOrControl+E',
  toggleNotch: 'CommandOrControl+L',
});

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift']);

function normalizedKey(key) {
  if (key === ' ') return 'Space';
  if (key === 'Escape') return 'Esc';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function shortcutFromEvent(event) {
  if (MODIFIER_KEYS.has(event.key)) return '';
  const parts = [];
  if (event.metaKey || event.ctrlKey) parts.push('CommandOrControl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = normalizedKey(event.key);
  if (!key || (!parts.length && key.length === 1)) return '';
  return [...parts, key].join('+');
}

export function matchesShortcut(event, shortcut) {
  if (!shortcut) return false;
  const parts = String(shortcut).split('+').filter(Boolean);
  const key = parts[parts.length - 1];
  const commandOrControl = parts.includes('CommandOrControl');
  if ((event.metaKey || event.ctrlKey) !== commandOrControl) return false;
  if (event.altKey !== parts.includes('Alt')) return false;
  if (event.shiftKey !== parts.includes('Shift')) return false;
  return normalizedKey(event.key) === key;
}

export function shortcutLabel(shortcut) {
  if (!shortcut) return '未设置';
  const isMac = navigator.platform.toLowerCase().includes('mac');
  return String(shortcut)
    .replace('CommandOrControl', isMac ? '⌘' : 'Ctrl')
    .replaceAll('+', isMac ? '' : '+')
    .replace('Alt', isMac ? '⌥' : 'Alt')
    .replace('Shift', isMac ? '⇧' : 'Shift');
}
