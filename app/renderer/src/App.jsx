import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ConfigProvider, Layout, App as AntApp, Modal, Progress, Typography } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { resolveTheme } from './theme.js';
import { DEFAULT_THEME_MODE, THEME_MODE, normalizeThemeMode } from './constants/theme.js';
import { useStore } from './store.js';
import { useResizable } from './utils/useResizable.js';
import { useTaskEvents } from './utils/useTaskEvents.js';
import { useScrollbarAutoHide } from './utils/useScrollbarAutoHide.js';
import { downloadDetail, installPercent } from './utils/installProgress.js';
import { createShortcutEventTracker, DEFAULT_SHORTCUTS, matchesShortcut } from './utils/shortcuts.js';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import Chat from './components/Chat.jsx';
import CodeWorkspace from './components/CodeWorkspace.jsx';
import BrowserWorkspace from './components/BrowserWorkspace.jsx';
import Settings from './components/Settings.jsx';

const { Header: AntHeader, Sider, Content } = Layout;
const { Text } = Typography;
const BROWSER_DISPLAY_MODE = window.agent.browser.displayModes;

function RuntimeInstallProgress({ labels, progress }) {
  const percent = installPercent(progress);
  const detail = downloadDetail(progress);
  return (
    <div>
      <div style={{ marginBottom: 14 }}>正在准备：{labels.join('、')}</div>
      <Progress percent={percent} status={progress?.status === 'failed' ? 'exception' : 'active'} />
      <Text type="secondary">{progress?.step || '准备安装…'}</Text>
      {detail ? <div><Text type="secondary">{detail}</Text></div> : null}
    </div>
  );
}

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

// 应用外壳：全 antd Layout —— Header(顶栏) + Sider(会话列表) + Content(对话)。
function RuntimeSetup() {
  const { modal, message } = AntApp.useApp();

  useEffect(() => {
    if (!window.agent?.runtimeStatus) return undefined;
    let active = true;
    let prompt;
    let labels = [];
    const removeProgress = window.agent.onRuntimeInstallProgress?.((progress) => {
      if (!active || !prompt) return;
      prompt.update({ content: <RuntimeInstallProgress labels={labels} progress={progress} /> });
    });
    window.agent.runtimeStatus().then((status) => {
      if (!active || !status?.missing?.length) return;
      labels = status.runtimes
        .filter((runtime) => status.missing.includes(runtime.id))
        .map((runtime) => runtime.label);
      prompt = modal.confirm({
        title: '需要安装 AI 命令行工具',
        content: `未检测到${labels.join('、')}。确认后将自动下载安装，安装过程可能需要几分钟。`,
        okText: '立即安装',
        cancelText: '暂不安装',
        centered: true,
        onOk: async () => {
          prompt?.update({
            content: <RuntimeInstallProgress labels={labels} progress={{ percent: 0, step: '准备安装…' }} />,
            okButtonProps: { loading: true, disabled: true },
            cancelButtonProps: { disabled: true },
          });
          try {
            const result = await window.agent.installRuntimes(status.missing);
            if (!result?.ok) {
              modal.error({ title: '安装失败', content: result?.error || '安装失败，请稍后重试。', centered: true });
              return;
            }
            const latest = await window.agent.runtimeStatus(status.missing);
            if (latest?.missing?.length) {
              modal.error({ title: '安装未完成', content: '部分 AI 运行时仍不可用，请检查网络与本机运行环境后重试。', centered: true });
              return;
            }
            message.success(`${labels.join('、')}已准备就绪`);
          } catch (error) {
            modal.error({ title: '安装失败', content: error?.message || '安装失败，请稍后重试。', centered: true });
          }
        },
      });
    }).catch(() => {});
    return () => {
      active = false;
      removeProgress?.();
      prompt?.destroy();
    };
  }, [message, modal]);

  return null;
}

function UpdateNotice() {
  const { modal, message } = AntApp.useApp();

  useEffect(() => {
    let prompt = null;
    let updateInfo = null;
    let progress = { step: '等待下载…', percent: 0 };
    const renderContent = () => (
      <div>
        <div style={{ marginBottom: 12 }}>发现新版本{updateInfo?.latestVersion ? ` ${updateInfo.latestVersion}` : ''}，是否立即更新？</div>
        {prompt?.updating ? <>
          {updateInfo?.channel === 'release' ? <Progress percent={progress.percent || 0} size="small" status="active" /> : null}
          <Text type="secondary">{progress.step}</Text>
        </> : null}
      </div>
    );
    const removeProgress = window.agent?.onUpdateProgress?.((nextProgress) => {
      progress = nextProgress || progress;
      if (prompt?.updating) prompt.update({ content: renderContent() });
    });
    const removeAvailable = window.agent?.onUpdateAvailable?.((info) => {
      if (!info?.hasUpdate || prompt) return;
      updateInfo = info;
      prompt = modal.confirm({
        title: '发现新版本',
        content: renderContent(),
        okText: '立即更新',
        cancelText: '稍后',
        centered: true,
        onOk: async () => {
          prompt.updating = true;
          prompt.update({ content: renderContent(), okButtonProps: { loading: true, disabled: true }, cancelButtonProps: { disabled: true } });
          const result = await window.agent.performUpdate();
          if (result?.canceled) return;
          if (!result?.ok) {
            prompt.updating = false;
            prompt.update({ content: renderContent(), okButtonProps: { loading: false, disabled: false }, cancelButtonProps: { disabled: false } });
            message.error(`更新失败：${result?.reason || result?.error || '未知错误'}`);
            throw new Error(result?.reason || '更新失败');
          }
          message.success('更新已准备完成，应用即将重启');
        },
        afterClose: () => { prompt = null; },
      });
    });
    return () => {
      removeProgress?.();
      removeAvailable?.();
      prompt?.destroy();
    };
  }, [message, modal]);

  return null;
}

export default function App() {
  const setCfg = useStore((s) => s.setCfg);
  const browserEnabled = useStore((s) => s.cfg?.builtInBrowserEnabled !== false);
  const currentConvId = useStore((s) => s.currentConvId);
  const [themeMode, setThemeMode] = useState(DEFAULT_THEME_MODE);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const settingsRef = useRef(null);
  const shortcutTrackerRef = useRef(createShortcutEventTracker());
  const conversationInteractionRef = useRef(false);
  const previousBrowserDisplayModeRef = useRef(BROWSER_DISPLAY_MODE.HIDDEN);
  const [codeMode, setCodeMode] = useState(false);
  const [browserDisplayMode, setBrowserDisplayMode] = useState(BROWSER_DISPLAY_MODE.HIDDEN);
  const [conversationSide, setConversationSide] = useState(() => localStorage.getItem('codeConversationSide') === 'right' ? 'right' : 'left');
  const [projectsRevision, setProjectsRevision] = useState(0);

  const handleProjectsChange = useCallback(() => {
    setProjectsRevision((revision) => revision + 1);
  }, []);

  useTaskEvents();
  useScrollbarAutoHide();

  useEffect(() => {
    if (!currentConvId) setCodeMode(false);
  }, [currentConvId]);

  useEffect(() => {
    if (!browserEnabled) {
      setBrowserDisplayMode(BROWSER_DISPLAY_MODE.HIDDEN);
      window.agent?.browser?.closeWindow();
    }
  }, [browserEnabled]);

  useEffect(() => {
    if (!window.agent?.browser) return undefined;
    const updateDisplayMode = (state) => setBrowserDisplayMode(state.displayMode || BROWSER_DISPLAY_MODE.HIDDEN);
    const unsubscribe = window.agent.browser.onStateChange(updateDisplayMode);
    window.agent.browser.getState().then((result) => updateDisplayMode(result?.state || {}));
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    const previousDisplayMode = previousBrowserDisplayModeRef.current;
    previousBrowserDisplayModeRef.current = browserDisplayMode;
    if (browserDisplayMode !== BROWSER_DISPLAY_MODE.HIDDEN) {
      conversationInteractionRef.current = false;
      if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) setCodeMode(false);
      return;
    }
    if (previousDisplayMode !== BROWSER_DISPLAY_MODE.HIDDEN && !codeMode) {
      conversationInteractionRef.current = true;
      requestAnimationFrame(() => useStore.getState().requestFocus('composer'));
    }
  }, [browserDisplayMode, codeMode]);

  const closeBuiltInEditor = useCallback(() => {
    conversationInteractionRef.current = true;
    setCodeMode(false);
    requestAnimationFrame(() => useStore.getState().requestFocus('composer'));
  }, []);

  const toggleBuiltInEditor = useCallback(() => {
    if (!useStore.getState().currentConvId) return;
    if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
    if (codeMode) {
      closeBuiltInEditor();
      return;
    }
    conversationInteractionRef.current = false;
    setCodeMode(true);
  }, [browserDisplayMode, closeBuiltInEditor, codeMode]);

  const openBuiltInBrowser = useCallback(() => {
    if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) {
      window.agent.browser.close();
      return;
    }
    window.agent?.browser?.openWindow();
  }, [browserDisplayMode]);

  const toggleConversationSide = useCallback(() => {
    setConversationSide((side) => {
      const next = side === 'left' ? 'right' : 'left';
      localStorage.setItem('codeConversationSide', next);
      return next;
    });
  }, []);

  const closeSettings = useCallback(() => {
    if (settingsRef.current?.requestClose) {
      settingsRef.current.requestClose();
      return;
    }
    setSettingsOpen(false);
  }, []);

  const toggleSettings = useCallback(() => {
    if (settingsOpen) {
      closeSettings();
      return;
    }
    if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
    setSettingsSection('general');
    setSettingsOpen(true);
  }, [browserDisplayMode, closeSettings, settingsOpen]);

  const openMetrics = useCallback(() => {
    if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
    setSettingsSection('metrics');
    setSettingsOpen(true);
  }, [browserDisplayMode]);

  useEffect(() => {
    window.addEventListener('code-workspace:open', toggleBuiltInEditor);
    return () => window.removeEventListener('code-workspace:open', toggleBuiltInEditor);
  }, [toggleBuiltInEditor]);

  useEffect(() => {
    const revealTerminal = () => {
      if (!useStore.getState().currentConvId) return;
      if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
      conversationInteractionRef.current = false;
      setCodeMode(true);
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('code-workspace:open-terminal')));
    };
    window.addEventListener('code-workspace:reveal-terminal', revealTerminal);
    return () => window.removeEventListener('code-workspace:reveal-terminal', revealTerminal);
  }, [browserDisplayMode]);

  useEffect(() => {
    const updateInteractionArea = (event) => {
      conversationInteractionRef.current = !!event.target?.closest?.('.code-conversation-pane');
    };
    document.addEventListener('pointerdown', updateInteractionArea, true);
    document.addEventListener('focusin', updateInteractionArea, true);
    return () => {
      document.removeEventListener('pointerdown', updateInteractionArea, true);
      document.removeEventListener('focusin', updateInteractionArea, true);
    };
  }, []);

  // 会话区域 Esc:停掉当前会话正在跑的任务(像 Claude Code 终端按 esc)
  useEffect(() => {
    const onKey = async (e) => {
      const trackedShortcut = shortcutTrackerRef.current.handle(e);
      if (e.type === 'keyup' && !trackedShortcut) return;
      if (e.key === 'Escape' && settingsOpen) {
        e.preventDefault();
        closeSettings();
        return;
      }

      const st = useStore.getState();
      const shortcuts = { ...DEFAULT_SHORTCUTS, ...(st.cfg?.shortcuts || {}) };
      if (matchesShortcut(e, shortcuts.openBuiltInEditor, trackedShortcut)) {
        e.preventDefault();
        toggleBuiltInEditor();
        return;
      }
      if (matchesShortcut(e, shortcuts.openTerminal, trackedShortcut)) {
        e.preventDefault();
        if (!st.currentConvId) return;
        if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
        setCodeMode(true);
        window.dispatchEvent(new CustomEvent('code-workspace:open-terminal'));
        return;
      }
      if (codeMode && matchesShortcut(e, shortcuts.searchWorkspaceText, trackedShortcut)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('code-workspace:focus-text-search'));
        return;
      }
      if (codeMode && matchesShortcut(e, shortcuts.searchWorkspaceFile, trackedShortcut)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('code-workspace:open-file-search'));
        return;
      }
      if (matchesShortcut(e, shortcuts.search, trackedShortcut)) {
        e.preventDefault();
        st.requestFocus('search');
        return;
      }
      if (matchesShortcut(e, shortcuts.focusComposer, trackedShortcut)) {
        e.preventDefault();
        st.requestFocus('composer');
        return;
      }

      if (matchesShortcut(e, shortcuts.newConversation, trackedShortcut)) {
        e.preventDefault();
        st.backToInbox();
        st.requestFocus('composer');
        return;
      }
      if (matchesShortcut(e, shortcuts.switchRunningConversation, trackedShortcut)) {
        e.preventDefault();
        const orderedIds = st.convs.map((conv) => conv.id);
        const runningIds = orderedIds.filter((id) => st.runningByConv[id]);
        Object.keys(st.runningByConv).forEach((id) => {
          if (st.runningByConv[id] && !runningIds.includes(id)) runningIds.push(id);
        });
        if (runningIds.length) {
          const currentIndex = runningIds.indexOf(st.currentConvId);
          const nextId = runningIds[(currentIndex + 1) % runningIds.length];
          await st.openConv(nextId);
        }
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleNotch, trackedShortcut)) {
        e.preventDefault();
        const showNotch = st.cfg?.showNotch === false;
        const cfg = await window.agent.setConfig({ showNotch });
        st.setCfg(cfg);
        return;
      }
      if (e.key === 'Escape' && conversationInteractionRef.current) {
        const tid = st.currentConvId && st.runningByConv[st.currentConvId];
        if (tid && window.agent) window.agent.abort(tid);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKey);
    };
  }, [browserDisplayMode, closeSettings, codeMode, settingsOpen, toggleBuiltInEditor]);

  useEffect(() => {
    (async () => {
      if (!window.agent) return;
      const c = await window.agent.getConfig();
      setCfg(c);
      setThemeMode(normalizeThemeMode(c && c.theme));
      // 预加载 ~/.codex/config.toml 的 model 当前值，避免首次打开设置/会话下拉空白
      useStore.getState().refreshCodexCurrentModel();
    })();
  }, [setCfg]);

  useEffect(() => {
    if (themeMode !== THEME_MODE.AUTO) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event) => setSystemDark(event.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themeMode]);

  const isDarkTheme = themeMode === THEME_MODE.DARK || (themeMode === THEME_MODE.AUTO && systemDark);

  async function handleThemeChange(mode) {
    const nextMode = normalizeThemeMode(mode);
    setThemeMode(nextMode);
    const nextCfg = await window.agent.setConfig({ theme: nextMode });
    if (nextCfg) setCfg(nextCfg);
  }

  useEffect(() => {
    document.documentElement.style.colorScheme = isDarkTheme ? 'dark' : 'light';
  }, [isDarkTheme]);

  const sb = useResizable({ storageKey: 'sidebarW', defaultWidth: 260, min: 255, max: 480, dir: 1 });
  const codeConversation = useResizable({ storageKey: 'codeConversationW', defaultWidth: 520, min: 360, maxRatio: 0.9, lockWidth: false, dir: conversationSide === 'left' ? 1 : -1 });
  const browserMode = browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED;
  const browserOpen = browserDisplayMode !== BROWSER_DISPLAY_MODE.HIDDEN;
  const splitMode = codeMode || browserMode;

  return (
    <ConfigProvider locale={zhCN} theme={{ ...resolveTheme(isDarkTheme ? THEME_MODE.DARK : THEME_MODE.LIGHT), cssVar: true, hashed: false }}>
      <AntApp>
        <RuntimeSetup />
        <UpdateNotice />
        <style>{`
          @keyframes msgPulse{0%,100%{opacity:1}50%{opacity:.3}}
          .conv-row-running::before{content:'';position:absolute;left:-1px;top:10px;bottom:10px;width:3px;border-radius:0 3px 3px 0;background:linear-gradient(180deg,var(--ant-color-primary),color-mix(in srgb,var(--ant-color-primary) 58%,white));box-shadow:0 0 10px color-mix(in srgb,var(--ant-color-primary) 36%,transparent);opacity:.82;pointer-events:none;animation:msgPulse 1.8s ease-in-out infinite}
        `}</style>
        <Layout className="app-shell" style={{ height: '100vh' }}>
          <AntHeader className="app-header" style={{ display: 'flex', alignItems: 'center', padding: '0 18px', height: 58, lineHeight: 'normal', background: 'var(--ant-color-bg-container)', borderBottom: '1px solid var(--ant-color-border)' }}>
            <Header
              browserEnabled={browserEnabled}
              browserOpen={browserOpen}
              onToggleBrowser={openBuiltInBrowser}
              onToggleSettings={toggleSettings}
              onOpenMetrics={openMetrics}
              settingsOpen={settingsOpen}
            />
          </AntHeader>
          <Layout className="app-body" style={{ position: 'relative' }}>
            <Sider className="app-sidebar" width={sb.width} ref={(node) => { sb.panelRef.current = node || null; }} style={{ display: splitMode ? 'none' : undefined, position: 'relative', background: 'var(--ant-color-bg-container)', borderInlineEnd: '1px solid var(--ant-color-border)' }}>
              <Sidebar />
              <ResizeHandle side="right" dragging={sb.dragging} {...sb.handleProps} />
            </Sider>
            <Content className={`app-content${splitMode ? ' code-mode' : ''}`} style={{ display: 'flex', overflow: 'hidden', background: 'var(--ant-color-bg-layout)', minWidth: 360 }}>
              <section
                className="code-conversation-pane"
                ref={(node) => { codeConversation.panelRef.current = node || null; }}
                style={splitMode ? {
                  order: conversationSide === 'left' ? 0 : 2,
                  width: codeConversation.width,
                  minWidth: 360,
                  maxWidth: '90%',
                  flex: `0 0 ${codeConversation.width}px`,
                } : undefined}
              >
                <Chat projectsRevision={projectsRevision} onProjectsChange={handleProjectsChange} />
                {splitMode && <ResizeHandle side={conversationSide === 'left' ? 'right' : 'left'} dragging={codeConversation.dragging} {...codeConversation.handleProps} />}
              </section>
              <section className="code-editor-pane" style={codeMode ? { order: 1 } : browserMode ? { display: 'none' } : undefined}>
                <CodeWorkspace
                  active={codeMode}
                  convId={currentConvId}
                  conversationSide={conversationSide}
                  onToggleConversationSide={toggleConversationSide}
                  onClose={closeBuiltInEditor}
                />
              </section>
              <section className={`browser-pane${browserMode ? ' is-active' : ''}`} style={browserMode ? { order: 1 } : undefined}>
                <BrowserWorkspace
                  active={browserMode}
                  conversationSide={conversationSide}
                  onToggleConversationSide={toggleConversationSide}
                  onChangeDisplayMode={() => window.agent.browser.openWindow()}
                  onClose={() => window.agent.browser.close()}
                />
              </section>
            </Content>
          </Layout>
        </Layout>
        <Modal
          open={settingsOpen}
          onCancel={closeSettings}
          footer={null}
          closable={false}
          width={960}
          centered
          destroyOnHidden
          rootClassName="settings-modal-root"
          className="settings-modal"
        >
          <Settings
            ref={settingsRef}
            initialSection={settingsSection}
            themeMode={themeMode}
            onThemeChange={handleThemeChange}
            onProjectsChange={handleProjectsChange}
            onClose={() => setSettingsOpen(false)}
          />
        </Modal>
      </AntApp>
    </ConfigProvider>
  );
}
