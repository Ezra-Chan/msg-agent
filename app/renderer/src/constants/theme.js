export const THEME_MODE = Object.freeze({
  LIGHT: 'light',
  DARK: 'dark',
  AUTO: 'auto',
});

export const DEFAULT_THEME_MODE = THEME_MODE.LIGHT;

export const THEME_OPTIONS = [
  { label: '浅色', value: THEME_MODE.LIGHT },
  { label: '深色', value: THEME_MODE.DARK },
  { label: '跟随系统', value: THEME_MODE.AUTO },
];

export function normalizeThemeMode(mode) {
  return Object.values(THEME_MODE).includes(mode) ? mode : DEFAULT_THEME_MODE;
}
