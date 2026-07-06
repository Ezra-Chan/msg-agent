import { theme as antdTheme } from 'antd';

// 把原 index.html 的自研 CSS 变量配色映射到 antd6 主题 token。
// 浅/深两套；auto 跟随系统由 App 里根据 prefers-color-scheme 选择。
const shared = {
  token: {
    colorPrimary: '#3B82F6',
    colorSuccess: '#10B981',
    colorWarning: '#F59E0B',
    colorError: '#EF4444',
    borderRadius: 8,
    fontFamily: '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
  },
};

export const lightTheme = {
  algorithm: antdTheme.defaultAlgorithm,
  token: {
    ...shared.token,
    colorPrimary: '#3B82F6',
    colorBgLayout: '#F8F9FB',
    colorBgContainer: '#FFFFFF',
    colorBorder: '#E6E8EC',
  },
};

export const darkTheme = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    ...shared.token,
    colorPrimary: '#60A5FA',
    colorBgLayout: '#0F1420',
    colorBgContainer: '#161B26',
    colorBorder: '#232A38',
  },
};

// 根据配置项(light/dark/auto)解析出实际用哪套主题
export function resolveTheme(mode) {
  if (mode === 'light') return lightTheme;
  if (mode === 'dark') return darkTheme;
  // auto：跟随系统
  const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? darkTheme : lightTheme;
}
