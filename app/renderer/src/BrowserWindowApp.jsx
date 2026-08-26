import { useEffect, useState } from 'react';
import { App, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { resolveTheme } from './theme.js';
import { THEME_MODE } from './constants/theme.js';
import BrowserWorkspace from './components/BrowserWorkspace.jsx';

export default function BrowserWindowApp() {
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event) => setDark(event.matches);
    media.addEventListener('change', handleChange);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    return () => media.removeEventListener('change', handleChange);
  }, [dark]);

  return (
    <ConfigProvider locale={zhCN} theme={{ ...resolveTheme(dark ? THEME_MODE.DARK : THEME_MODE.LIGHT), cssVar: true, hashed: false }}>
      <App>
        <main className="browser-window-shell">
          <BrowserWorkspace
            active
            standalone
            onChangeDisplayMode={() => window.agent.browser.embed()}
            onClose={() => window.agent.browser.closeWindow()}
          />
        </main>
      </App>
    </ConfigProvider>
  );
}
