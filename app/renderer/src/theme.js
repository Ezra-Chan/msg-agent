import { theme as antdTheme } from 'antd';

// 把原 index.html 的自研 CSS 变量配色映射到 antd6 主题 token。
// 浅/深两套；auto 跟随系统由 App 里根据 prefers-color-scheme 选择。
const shared = {
  token: {
    colorPrimary: '#5B5CF0',
    colorSuccess: '#16A47A',
    colorWarning: '#F59E0B',
    colorError: '#EF5261',
    borderRadius: 10,
    fontFamily: '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
  },
};

export const lightTheme = {
  algorithm: antdTheme.defaultAlgorithm,
  token: {
    ...shared.token,
    colorPrimary: '#5B5CF0',
    colorBgLayout: '#F4F5F9',
    colorBgContainer: '#FFFFFF',
    colorBorder: '#E3E5EC',
  },
};

export const darkTheme = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    ...shared.token,
    colorPrimary: '#8B8CF8',
    colorBgLayout: '#0C1019',
    colorBgContainer: '#131824',
    colorBorder: '#282F40',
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
