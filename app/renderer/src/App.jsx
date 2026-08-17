import React, { useEffect, useState } from 'react';
import { ConfigProvider, Layout, App as AntApp } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { resolveTheme } from './theme.js';
import { useStore } from './store.js';
import { useResizable } from './utils/useResizable.js';
import { useTaskEvents } from './utils/useTaskEvents.js';
import { useScrollbarAutoHide } from './utils/useScrollbarAutoHide.js';
import { DEFAULT_SHORTCUTS, matchesShortcut } from './utils/shortcuts.js';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import Chat from './components/Chat.jsx';
import Settings from './components/Settings.jsx';

const { Header: AntHeader, Sider, Content } = Layout;

// 拖拽改宽的手柄：贴在 Sider 边缘的竖条，hover/拖拽时高亮
function ResizeHandle({ side, dragging, ...rest }) {
  return (
    <div
      {...rest}
      style={{
        position: 'absolute', top: 0, bottom: 0, [side]: -3, width: 6, cursor: 'col-resize',
        zIndex: 10, background: dragging ? 'var(--ant-color-primary)' : 'transparent', transition: 'background .15s',
      }}
      onMouseEnter={(e) => { if (!dragging) e.currentTarget.style.background = 'var(--ant-color-primary-border)'; }}
      onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = 'transparent'; }}
    />
  );
}

// 应用外壳：全 antd Layout —— Header(顶栏) + Sider(会话列表) + Content(对话) + Sider(设置抽屉)。
export default function App() {
  const setCfg = useStore((s) => s.setCfg);
  const [themeMode, setThemeMode] = useState('light');
  const [settingsOpen, setSettingsOpen] = useState(false);

  useTaskEvents();
  useScrollbarAutoHide();

  // 全局 Esc:停掉当前会话正在跑的任务(像 Claude Code 终端按 esc)
  useEffect(() => {
    const onKey = async (e) => {
      const st = useStore.getState();
      const shortcuts = { ...DEFAULT_SHORTCUTS, ...(st.cfg?.shortcuts || {}) };
      if (matchesShortcut(e, shortcuts.search)) {
        e.preventDefault();
        st.requestFocus('search');
        return;
      }
      if (matchesShortcut(e, shortcuts.newConversation)) {
        e.preventDefault();
        st.backToInbox();
        st.requestFocus('composer');
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleNotch)) {
        e.preventDefault();
        const showNotch = st.cfg?.showNotch === false;
        const cfg = await window.agent.setConfig({ showNotch });
        st.setCfg(cfg);
        return;
      }
      if (e.key === 'Escape') {
        const tid = st.currentConvId && st.runningByConv[st.currentConvId];
        if (tid && window.agent) window.agent.abort(tid);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    (async () => {
      if (!window.agent) return;
      const c = await window.agent.getConfig();
      setCfg(c);
      setThemeMode((c && c.theme) || 'light');
      // 预加载 ~/.codex/config.toml 的 model 当前值，避免首次打开设置/会话下拉空白
      useStore.getState().refreshCodexCurrentModel();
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

  const sb = useResizable({ storageKey: 'sidebarW', defaultWidth: 260, min: 255, max: 480, dir: 1 });
  const set = useResizable({ storageKey: 'settingsW', defaultWidth: 340, min: 320, max: 460, dir: -1 });

  return (
    <ConfigProvider locale={zhCN} theme={{ ...resolveTheme(realMode), cssVar: true, hashed: false }}>
      <AntApp>
        <style>{`
          @keyframes msgPulse{0%,100%{opacity:1}50%{opacity:.3}}
          @keyframes msgRowGlow{0%,100%{background:transparent}50%{background:var(--ant-color-primary-bg)}}
          .conv-row-running{animation:msgRowGlow 1.6s ease-in-out infinite}
          .conv-row-running::before{content:'';position:absolute;left:0;top:6px;bottom:6px;width:3px;border-radius:2px;background:var(--ant-color-primary);animation:msgPulse 1.6s ease-in-out infinite}
        `}</style>
        <Layout className="app-shell" style={{ height: '100vh' }}>
          <AntHeader className="app-header" style={{ display: 'flex', alignItems: 'center', padding: '0 18px', height: 58, lineHeight: 'normal', background: 'var(--ant-color-bg-container)', borderBottom: '1px solid var(--ant-color-border)' }}>
            <Header onToggleSettings={() => setSettingsOpen((v) => !v)} settingsOpen={settingsOpen} />
          </AntHeader>
          <Layout className="app-body" style={{ position: 'relative' }}>
            <Sider className="app-sidebar" width={sb.width} ref={(node) => { sb.panelRef.current = node || null; }} style={{ position: 'relative', background: 'var(--ant-color-bg-container)', borderInlineEnd: '1px solid var(--ant-color-border)' }}>
              <Sidebar />
              <ResizeHandle side="right" dragging={sb.dragging} {...sb.handleProps} />
            </Sider>
            <Content className="app-content" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--ant-color-bg-layout)', minWidth: 360 }}>
              <Chat />
            </Content>
            {settingsOpen && (
              <>
                {/* 遮罩：点击关闭设置(覆盖层不参与三栏宽度竞争，左栏拖多宽都不会挤出设置面板) */}
                <div className="settings-backdrop" onClick={() => setSettingsOpen(false)} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.18)', zIndex: 20 }} />
                <div
                  ref={(node) => { set.panelRef.current = node || null; }}
                  className="settings-drawer"
                  style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: set.width, minWidth: set.width, maxWidth: set.width, background: 'var(--ant-color-bg-container)', borderInlineStart: '1px solid var(--ant-color-border)', overflow: 'auto', zIndex: 21, boxShadow: '-4px 0 16px rgba(0,0,0,0.12)' }}
                >
                  <ResizeHandle side="left" dragging={set.dragging} {...set.handleProps} />
                  <Settings themeMode={realMode} onThemeChange={setThemeMode} onClose={() => setSettingsOpen(false)} />
                </div>
              </>
            )}
          </Layout>
        </Layout>
      </AntApp>
    </ConfigProvider>
  );
}
