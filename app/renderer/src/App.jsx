import React, { useEffect, useState } from 'react';
import { ConfigProvider, Layout } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { resolveTheme } from './theme.js';
import { useStore } from './store.js';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import Chat from './components/Chat.jsx';
import Settings from './components/Settings.jsx';

const { Header: AntHeader, Sider, Content } = Layout;

// 应用外壳：全 antd Layout —— Header(顶栏) + Sider(会话列表) + Content(对话) + Sider(设置抽屉)。
export default function App() {
  const setCfg = useStore((s) => s.setCfg);
  const [themeMode, setThemeMode] = useState('auto');
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    (async () => {
      if (!window.agent) return;
      const c = await window.agent.getConfig();
      setCfg(c);
      setThemeMode((c && c.theme) || 'auto');
    })();
  }, [setCfg]);

  useEffect(() => {
    if (themeMode !== 'auto') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setThemeMode('auto-' + Date.now());
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themeMode]);

  const realMode = themeMode.startsWith('auto') ? 'auto' : themeMode;

  return (
    <ConfigProvider locale={zhCN} theme={{ ...resolveTheme(realMode), cssVar: true, hashed: false }}>
      <Layout style={{ height: '100vh' }}>
        <AntHeader style={{ display: 'flex', alignItems: 'center', padding: '0 16px', height: 48, lineHeight: '48px' }}>
          <Header onToggleSettings={() => setSettingsOpen((v) => !v)} settingsOpen={settingsOpen} />
        </AntHeader>
        <Layout>
          <Sider width={236} theme="light" style={{ borderInlineEnd: '1px solid var(--ant-color-border)' }}>
            <Sidebar />
          </Sider>
          <Content style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <Chat />
          </Content>
          {settingsOpen && (
            <Sider width={320} theme="light" style={{ borderInlineStart: '1px solid var(--ant-color-border)', overflow: 'auto' }}>
              <Settings themeMode={realMode} onThemeChange={setThemeMode} />
            </Sider>
          )}
        </Layout>
      </Layout>
    </ConfigProvider>
  );
}
