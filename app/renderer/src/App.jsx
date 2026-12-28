import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ConfigProvider, Layout, App as AntApp, Modal, Progress, Typography } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { resolveTheme } from './theme.js';
import { DEFAULT_THEME_MODE, THEME_MODE, normalizeThemeMode } from './constants/theme.js';
import { useStore } from './store.js';
import { shouldUseBuiltInBrowser } from './utils/openLink.js';
import { useResizable } from './utils/useResizable.js';
import { useTaskEvents } from './utils/useTaskEvents.js';
import { useScrollbarAutoHide } from './utils/useScrollbarAutoHide.js';
import { initializeRuntimeStatus } from './utils/runtimeInstall.jsx';
import { createShortcutEventTracker, DEFAULT_SHORTCUTS, matchesShortcut } from './utils/shortcuts.js';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import Chat from './components/Chat.jsx';
import CodeWorkspace from './components/CodeWorkspace.jsx';
import MarkdownWorkspace from './components/MarkdownWorkspace.jsx';
import BrowserWorkspace from './components/BrowserWorkspace.jsx';
import Settings from './components/Settings.jsx';
import FirstRunSetup from './components/FirstRunSetup.jsx';
import WorkspaceTabs from './components/WorkspaceTabs.jsx';
import TaskBoard from './components/TaskBoard.jsx';
import BrowserLibrary from './components/BrowserLibrary.jsx';
import RequirementDetail from './components/RequirementDetail.jsx';
import { WORKSPACE, LIBRARY_VIEW } from './constants/workspace.js';
import './workspace.css';

const { Header: AntHeader, Sider, Content } = Layout;
const { Text } = Typography;
const BROWSER_DISPLAY_MODE = window.agent.browser.displayModes;

// 拖拽改宽的手柄：贴在 Sider 边缘的竖条，hover/拖拽时高亮
function ResizeHandle({ side, dragging, ...rest }) {
  return (
    <div
      {...rest}
      style={{
        position: 'absolute', top: 0, bottom: 0, [side]: -3, width: 6, cursor: 'col-resize',
        zIndex: 10, background: dragging ? 'var(--ant-color-primary)' : 'var(--ant-color-border-secondary)', transition: 'background .15s',
      }}
      onMouseEnter={(e) => { if (!dragging) e.currentTarget.style.background = 'var(--ant-color-primary-border)'; }}
      onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = 'var(--ant-color-border-secondary)'; }}
    />
  );
}

// 应用外壳：全 antd Layout —— Header(顶栏) + Sider(会话列表) + Content(对话)。
function RuntimeStatusInitializer() {
  useEffect(() => {
    initializeRuntimeStatus();
  }, []);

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
  const requirementId = useStore((s) => s.currentConv?.requirementId);
  const requirementViewId = useStore((s) => s.requirementViewId);
  const discussionOnly = useStore((s) => s.currentConv?.discussionOnly);
  const globalEntry = useStore((s) => !!s.currentConv?.globalEntry);
  const [themeMode, setThemeMode] = useState(DEFAULT_THEME_MODE);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const settingsRef = useRef(null);
  const shortcutTrackerRef = useRef(createShortcutEventTracker());
  const conversationInteractionRef = useRef(false);
  const previousBrowserDisplayModeRef = useRef(BROWSER_DISPLAY_MODE.HIDDEN);
  const [codeMode, setCodeMode] = useState(false);
  const [dirtyRequirementEditors, setDirtyRequirementEditors] = useState([]);
  const trackRequirementEditor = useCallback((id, dirty) => {
    setDirtyRequirementEditors((ids) => dirty === ids.includes(id) ? ids : dirty ? [...ids, id] : ids.filter((item) => item !== id));
  }, []);
  const [browserDisplayMode, setBrowserDisplayMode] = useState(BROWSER_DISPLAY_MODE.HIDDEN);
  const [workspace, setWorkspace] = useState(WORKSPACE.CHAT);
  const [browserState, setBrowserState] = useState({ tabs: [] });
  const [user, setUser] = useState(null);
  const [libraryView, setLibraryView] = useState(LIBRARY_VIEW.HISTORY);
  const [conversationSide, setConversationSide] = useState(() => localStorage.getItem('codeConversationSide') === 'right' ? 'right' : 'left');
  const [projectsRevision, setProjectsRevision] = useState(0);
  const markdownRef = useRef(null);
  const [docTabs, setDocTabs] = useState([]);
  const [activeDocPath, setActiveDocPath] = useState('');
  const docTabsRef = useRef(docTabs);
  docTabsRef.current = docTabs;

  const handleProjectsChange = useCallback(() => {
    setProjectsRevision((revision) => revision + 1);
  }, []);

  useTaskEvents();
  useScrollbarAutoHide();

  useEffect(() => {
    if (!currentConvId || globalEntry || discussionOnly) setCodeMode(false);
  }, [currentConvId, globalEntry, discussionOnly]);

  useEffect(() => {
    if (!browserEnabled) {
      setBrowserDisplayMode(BROWSER_DISPLAY_MODE.HIDDEN);
      window.agent?.browser?.closeWindow();
    }
  }, [browserEnabled]);

  useEffect(() => {
    if (!window.agent?.browser) return undefined;
    const updateDisplayMode = (state) => {
      const isPreview = new URLSearchParams(window.location.search).get('window') === 'app-preview';
      if (isPreview && state.tabs?.some((tab) => tab.id === state.activeTabId && tab.appPreview)) state = { ...state, displayMode: BROWSER_DISPLAY_MODE.HIDDEN };
      setBrowserState(state);
      setBrowserDisplayMode(state.displayMode || BROWSER_DISPLAY_MODE.HIDDEN);
      if (state.displayMode === BROWSER_DISPLAY_MODE.EMBEDDED) setWorkspace(WORKSPACE.BROWSER);
      else setWorkspace((current) => current === WORKSPACE.BROWSER ? WORKSPACE.CHAT : current);
    };
    const unsubscribe = window.agent.browser.onStateChange(updateDisplayMode);
    window.agent.browser.getState().then((result) => updateDisplayMode(result?.state || {}));
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    let alive = true;
    let checking = false;
    const check = async ({ interactive = false } = {}) => {
      if (checking) return;
      checking = true;
      try {
        const result = interactive
          ? await window.agent.auth.getUserInfo()
          : await window.agent.auth.getStatus();
        if (alive) setUser(result?.ok && (interactive || result.loggedIn) ? result.userInfo : null);
      } catch (_) { if (alive) setUser(null); }
      finally { checking = false; }
    };
    const changed = (event) => { setUser(event.detail?.userInfo || null); check(); };
    check({ interactive: true });
    const timer = window.setInterval(check, 60000);
    window.addEventListener('focus', check);
    window.addEventListener('msg-agent:auth-changed', changed);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', check); window.removeEventListener('msg-agent:auth-changed', changed); };
  }, []);

  useEffect(() => { if (!user && workspace === WORKSPACE.BOARD) setWorkspace(WORKSPACE.CHAT); }, [user, workspace]);

  const selectWorkspace = useCallback(async (next) => {
    await window.agent.browser.close();
    setCodeMode(false);
    setWorkspace(next);
  }, []);
  useEffect(() => window.agent.onOpenConversations?.(() => {
    selectWorkspace(WORKSPACE.CHAT);
  }), [selectWorkspace]);
  useEffect(() => {
    const openTaskBoard = () => { if (user) selectWorkspace(WORKSPACE.BOARD); };
    window.addEventListener('workspace:open-task-board', openTaskBoard);
    return () => window.removeEventListener('workspace:open-task-board', openTaskBoard);
  }, [selectWorkspace, user]);
  // 从侧栏打开需求详情时，内容区切回会话页签
  useEffect(() => { if (requirementViewId) selectWorkspace(WORKSPACE.CHAT); }, [requirementViewId, selectWorkspace]);
  const createRequirementConversation = useCallback((task) => {
    selectWorkspace(WORKSPACE.CHAT);
    window.dispatchEvent(new CustomEvent('task-board:create-conversation', { detail: { task } }));
  }, [selectWorkspace]);
  const openLibrary = useCallback((view = LIBRARY_VIEW.BOOKMARKS) => { setLibraryView(view); selectWorkspace(WORKSPACE.LIBRARY); }, [selectWorkspace]);
  const newWebTab = useCallback(async (incognito = false, url) => {
    const result = await window.agent.browser.createTab({ incognito, url });
    if (!result.ok) return result;
    return window.agent.browser.embed();
  }, []);
  const selectWebTab = useCallback(async (tabId) => {
    const doc = docTabsRef.current.find((item) => item.tabId === tabId);
    if (doc) {
      markdownRef.current?.select(doc.path);
      const result = await window.agent.browser.selectTab(tabId);
      if (!result.ok) return result;
      await window.agent.browser.close();
      setWorkspace(WORKSPACE.DOC);
      return { ok: true };
    }
    const result = await window.agent.browser.selectTab(tabId);
    if (!result.ok) return result;
    return window.agent.browser.embed();
  }, []);

  // ---- Markdown 文档工作区：新标签页拖入 .md / Finder「打开方式」都走这里 ----
  const openMarkdownFiles = useCallback(async (filePaths, options = {}) => {
    const paths = (Array.isArray(filePaths) ? filePaths : [filePaths]).filter(Boolean);
    if (!paths.length || !markdownRef.current) return null;
    const result = await markdownRef.current.openMany(paths, { tabId: options.tabId });
    if (result?.ok) {
      setWorkspace(WORKSPACE.DOC);
      if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED || options.tabId) await window.agent.browser.close();
    }
    return result;
  }, [browserDisplayMode]);

  const pickMarkdown = useCallback(async (tabId) => {
    const result = await markdownRef.current?.pick({ tabId });
    if (result?.ok) {
      setWorkspace(WORKSPACE.DOC);
      if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED || tabId) await window.agent.browser.close();
    }
    return result;
  }, [browserDisplayMode]);

  const selectDocTab = useCallback((filePath) => {
    markdownRef.current?.select(filePath);
    setWorkspace(WORKSPACE.DOC);
    if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
  }, [browserDisplayMode]);

  const closeDocTab = useCallback((filePath) => {
    markdownRef.current?.close(filePath);
  }, []);

  const closeDocWorkspace = useCallback(() => {
    setWorkspace((current) => (current === WORKSPACE.DOC ? WORKSPACE.CHAT : current));
  }, []);

  const boundDocTabIdsRef = useRef(new Set());
  useEffect(() => {
    const browserTabIds = new Set((browserState.tabs || []).map((tab) => tab.id));
    const boundTabIds = new Set((docTabs || []).map((doc) => doc.tabId).filter(Boolean));
    const previousBoundTabIds = boundDocTabIdsRef.current;
    for (const tabId of previousBoundTabIds) {
      if (!boundTabIds.has(tabId)) window.agent?.browser?.closeTab?.(tabId);
    }
    const orphanedTabIds = [...boundTabIds].filter((tabId) => !browserTabIds.has(tabId));
    if (orphanedTabIds.length) markdownRef.current?.unbindTabs?.(orphanedTabIds);
    boundDocTabIdsRef.current = new Set([...boundTabIds].filter((tabId) => browserTabIds.has(tabId)));
  }, [browserState.tabs, docTabs]);

  const openMarkdownFilesRef = useRef(openMarkdownFiles);
  openMarkdownFilesRef.current = openMarkdownFiles;
  useEffect(() => {
    const unsubscribe = window.agent?.markdown?.onOpenFile?.((filePath) => { openMarkdownFilesRef.current(filePath); });
    window.agent?.markdown?.ready?.();
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    const handle = (event) => {
      if (!browserEnabled || settingsOpen) return;
      const key = event.key.toLowerCase();
      if (event.metaKey && key === 'n') { event.preventDefault(); newWebTab(event.shiftKey); return; }
      if (!(event.metaKey || event.ctrlKey)) return;
      if (key === 'w') { event.preventDefault(); if (workspace === WORKSPACE.BROWSER) window.agent.browser.closeTab(browserState.activeTabId); }
      if (key === 't' && event.shiftKey) { event.preventDefault(); window.agent.browser.library().then((result) => { const recent = result.data?.recentlyClosed?.[0]; if (recent) newWebTab(false, recent.url); }); }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [browserEnabled, browserState.activeTabId, newWebTab, settingsOpen, workspace]);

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
    if (useStore.getState().currentConv?.globalEntry) return;
    setWorkspace(WORKSPACE.CHAT);
    if (!useStore.getState().currentConvId || useStore.getState().currentConv?.discussionOnly) return;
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
    window.agent?.browser?.embed();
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
    const openLink = async (event) => {
      const url = String(event.detail?.url || '').trim();
      if (!url) return;
      if (shouldUseBuiltInBrowser(url, browserEnabled)) {
        try {
          const result = await newWebTab(false, url);
          if (result?.ok) return;
        } catch (_) {}
      }
      await window.agent?.openExternal?.(url);
    };
    window.addEventListener('app:open-link', openLink);
    return () => window.removeEventListener('app:open-link', openLink);
  }, [browserEnabled, newWebTab]);
  useEffect(() => {
    const revealFile = (event) => {
      const { currentConvId: convId, currentConv } = useStore.getState();
      if (!convId || currentConv?.globalEntry) return;
      if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
      conversationInteractionRef.current = false;
      setCodeMode(true);
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('code-workspace:open-file', { detail: event.detail })));
    };
    window.addEventListener('code-workspace:reveal-file', revealFile);
    return () => window.removeEventListener('code-workspace:reveal-file', revealFile);
  }, [browserDisplayMode]);

  useEffect(() => {
    const revealTerminal = (event) => {
      const { currentConvId: convId, currentConv } = useStore.getState();
      if (!convId || currentConv?.globalEntry) return;
      if (browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED) window.agent.browser.close();
      conversationInteractionRef.current = false;
      setCodeMode(true);
      requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('code-workspace:open-terminal', { detail: event.detail })));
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
        if (!st.currentConvId || st.currentConv?.globalEntry) return;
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
        // 会话内搜索条打开时，Cmd+F 保持在本会话的搜索框里，不跳到收件箱搜索。
        if (document.activeElement?.closest?.('.conversation-search-bar')) return;
        st.requestFocus('search');
        return;
      }
      if (matchesShortcut(e, shortcuts.searchConversation, trackedShortcut)) {
        e.preventDefault();
        if (settingsOpen) return;
        if (workspace === WORKSPACE.CHAT && st.currentConvId) {
          window.dispatchEvent(new CustomEvent('conversation:search'));
        } else {
          st.requestFocus('search');
        }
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
      if (e.key === 'Escape' && workspace === WORKSPACE.CHAT && conversationInteractionRef.current) {
        // 会话内搜索条自己的 Esc 用于关闭搜索，不能顺手把正在跑的任务停掉。
        if (document.activeElement?.closest?.('.conversation-search-bar')) return;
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
  }, [browserDisplayMode, closeSettings, codeMode, settingsOpen, toggleBuiltInEditor, workspace]);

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
    document.documentElement.dataset.theme = isDarkTheme ? THEME_MODE.DARK : THEME_MODE.LIGHT;
  }, [isDarkTheme]);

  const sb = useResizable({ storageKey: 'sidebarW', defaultWidth: 260, min: 255, max: 480, dir: 1 });
  const codeConversation = useResizable({ storageKey: 'codeConversationW', defaultWidth: 520, min: 360, maxRatio: 0.9, lockWidth: false, dir: conversationSide === 'left' ? 1 : -1 });
  const browserMode = workspace === WORKSPACE.BROWSER && browserDisplayMode === BROWSER_DISPLAY_MODE.EMBEDDED;
  const browserOpen = browserDisplayMode !== BROWSER_DISPLAY_MODE.HIDDEN;
  const requirementView = !!requirementViewId;
  const splitMode = codeMode && !requirementView && !globalEntry && !discussionOnly;
  const requirementEditorIds = new Set(dirtyRequirementEditors);
  if (requirementId && !discussionOnly && splitMode) requirementEditorIds.add(currentConvId);

  return (
    <ConfigProvider locale={zhCN} theme={{ ...resolveTheme(isDarkTheme ? THEME_MODE.DARK : THEME_MODE.LIGHT), cssVar: true, hashed: false }}>
      <AntApp>
        <RuntimeStatusInitializer />
        <UpdateNotice />
        <FirstRunSetup user={user} />
        <style>{`
          @keyframes msgPulse{0%,100%{opacity:1}50%{opacity:.3}}
          .conv-row-running::before{content:'';position:absolute;left:-1px;top:10px;bottom:10px;width:3px;border-radius:0 3px 3px 0;background:linear-gradient(180deg,var(--ant-color-primary),color-mix(in srgb,var(--ant-color-primary) 58%,white));box-shadow:0 0 10px color-mix(in srgb,var(--ant-color-primary) 36%,transparent);opacity:.82;pointer-events:none;animation:msgPulse 1.8s ease-in-out infinite}
        `}</style>
        <Layout className="app-shell" style={{ height: '100vh' }}>
          <AntHeader className={`app-header${window.agent.platform === 'darwin' && !new URLSearchParams(window.location.search).has('window') ? ' native-mac-titlebar' : ''}`} style={{ display: 'flex', alignItems: 'center', padding: '0 6px', height: 44, lineHeight: 'normal', background: 'var(--ant-color-bg-container)', borderBottom: '1px solid var(--ant-color-border)' }}>
            <Header
              user={user}
        onOpenConversations={() => {
          selectWorkspace(WORKSPACE.CHAT);
        }}
              conversationsActive={workspace === WORKSPACE.CHAT}
              browserEnabled={browserEnabled}
              browserOpen={browserOpen}
              onToggleBrowser={openBuiltInBrowser}
              onToggleSettings={toggleSettings}
              onOpenMetrics={openMetrics}
              settingsOpen={settingsOpen}
            >
              <WorkspaceTabs
                workspace={workspace}
                user={user}
                state={browserState}
                enabled={browserEnabled}
                docTabs={docTabs}
                activeDocPath={activeDocPath}
                onSelect={selectWorkspace}
                onDocTab={selectDocTab}
                onCloseDocTab={closeDocTab}
                onWebTab={selectWebTab}
            onNewTab={newWebTab}
            onCloseTab={(tabId) => window.agent.browser.closeTab(tabId)}
            onReorderTab={(tabId, targetTabId, position) => window.agent.browser.reorderTab(tabId, targetTabId, position)}
            onDetachTab={(tabId, point) => window.agent.browser.detachTab(tabId, point)}
            onTransferTab={(payload, targetTabId, position) => window.agent.browser.transferTab(payload, targetTabId, position)}
            onHistory={() => openLibrary(LIBRARY_VIEW.CLOSED)}
              />
            </Header>
          </AntHeader>
          <Layout className="app-body" style={{ position: 'relative' }}>
            <Sider className="app-sidebar" width={sb.width} ref={(node) => { sb.panelRef.current = node || null; }} style={{ display: splitMode || workspace !== WORKSPACE.CHAT ? 'none' : undefined, position: 'relative', background: 'var(--ant-color-bg-container)', borderInlineEnd: '1px solid var(--ant-color-border)' }}>
              <Sidebar />
              <ResizeHandle side="right" dragging={sb.dragging} {...sb.handleProps} />
            </Sider>
            <Content className={`app-content${splitMode ? ' code-mode' : ''}`} style={{ display: 'flex', overflow: 'hidden', background: 'var(--ant-color-bg-layout)', minWidth: 360 }}>
              <section
                className="code-conversation-pane"
                ref={(node) => { codeConversation.panelRef.current = node || null; }}
                style={workspace !== WORKSPACE.CHAT || requirementView ? { display: 'none' } : splitMode ? {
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
              <section className="code-editor-pane" style={splitMode && workspace === WORKSPACE.CHAT ? { order: 1 } : { display: 'none' }}>
                {!requirementId && <CodeWorkspace
                  active={splitMode && workspace === WORKSPACE.CHAT}
                  convId={currentConvId}
                  conversationSide={conversationSide}
                  onToggleConversationSide={toggleConversationSide}
                  onClose={closeBuiltInEditor}
                />}
                {[...requirementEditorIds].map((id) => (
                  <CodeWorkspace
                    key={id}
                    active={splitMode && workspace === WORKSPACE.CHAT && id === currentConvId}
                    convId={id}
                    onDirtyChange={trackRequirementEditor}
                    conversationSide={conversationSide}
                    onToggleConversationSide={toggleConversationSide}
                    onClose={closeBuiltInEditor}
                  />
                ))}
              </section>
              <section className="native-workspace requirement-detail-pane" style={{ display: requirementView && workspace === WORKSPACE.CHAT ? 'flex' : 'none' }}>
                {requirementViewId ? <RequirementDetail id={requirementViewId} onDeleted={() => useStore.getState().closeRequirementView()} /> : null}
              </section>
              <section className={`browser-pane${browserMode ? ' is-active' : ''}`} style={browserMode ? { order: 1, flex: 1, minWidth: 0 } : { display: 'none' }}>
                <BrowserWorkspace
                  active={browserMode}
                  unified
                  onOpenLibrary={() => openLibrary()}
                  onOpenMarkdownFiles={openMarkdownFiles}
                  onPickMarkdown={pickMarkdown}
                />
              </section>
              <section className="native-workspace markdown-doc-pane" style={{ display: workspace === WORKSPACE.DOC ? 'flex' : 'none' }}>
                <MarkdownWorkspace
                  ref={markdownRef}
                  onDocsChange={setDocTabs}
                  onActiveChange={setActiveDocPath}
                  onAllClosed={closeDocWorkspace}
                />
              </section>
              {user && <section className="native-workspace" style={{ display: workspace === WORKSPACE.BOARD ? 'block' : 'none' }}><TaskBoard key={user.erp || user.name} user={user} active={workspace === WORKSPACE.BOARD} onCreateConversation={createRequirementConversation} /></section>}
              {workspace === WORKSPACE.LIBRARY && <section className="native-workspace"><BrowserLibrary initialView={libraryView} onOpen={(url) => newWebTab(false, url)} /></section>}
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
