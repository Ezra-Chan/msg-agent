import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App, AutoComplete, Badge, Button, Input, InputNumber, Modal, Segmented, Tooltip } from 'antd';
import {
  BugOutlined,
  CameraOutlined,
  CloseOutlined,
  CodeOutlined,
  DeleteOutlined,
  FileTextOutlined,
  LeftOutlined,
  MinusOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  StopOutlined,
  StarFilled,
  StarOutlined,
  GlobalOutlined,
  HistoryOutlined,
  LockOutlined,
  MobileOutlined,
} from '@ant-design/icons';
import deviceProfiles from '../../../browser/device-profiles.json';
import BookmarkBar from './BookmarkBar.jsx';
import { useStore } from '../store.js';
import { createShortcutEventTracker, DEFAULT_SHORTCUTS, matchesShortcut } from '../utils/shortcuts.js';
import { LIBRARY_ACTION } from '../constants/workspace.js';
import { hasVisibleBrowserOverlay } from '../utils/browserOverlay.mjs';
import { BROWSER_SUGGESTION_SOURCE, browserSuggestions } from '../utils/browserSuggestions.mjs';
import { BROWSER_TAB_DRAG_MIME, browserTabDragPayload, browserTabDropTarget, readBrowserTabDrag, reorderBrowserTabs } from '../utils/browserTabDrag.mjs';

const EMPTY_BROWSER_STATE = Object.freeze({
  activeTabId: null,
  tabs: [],
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  zoomFactor: 1,
  deviceProfile: deviceProfiles.defaultProfile,
  agentAllowed: false,
  consoleCount: 0,
  requestCount: 0,
  error: '',
});

function tabTitle(tab) {
  if (tab.title) return tab.title;
  try { return new URL(tab.url).hostname || '新标签页'; } catch (_) { return '新标签页'; }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export default function BrowserWorkspace({ active, standalone = false, unified = false, onOpenLibrary, onOpenMarkdownFiles, onPickMarkdown }) {
  const { message } = App.useApp();
  const navigationTooltipPlacement = standalone ? 'right' : 'top';
  const viewportRef = useRef(null);
  const addressInputRef = useRef(null);
  const bookmarkShortcutTrackerRef = useRef(createShortcutEventTracker());
  const debugTimerRef = useRef(0);
  const draggedTabRef = useRef(null);
  const droppedTabRef = useRef(false);
  const tabNodesRef = useRef(new Map());
  const previousTabRectsRef = useRef(new Map());
  const [browserState, setBrowserState] = useState(EMPTY_BROWSER_STATE);
  const [deviceSizeInput, setDeviceSizeInput] = useState({ width: '', height: '' });
  const [previewTabs, setPreviewTabs] = useState([]);
  const previewTabsRef = useRef([]);
  const [draggingTabId, setDraggingTabId] = useState(null);
  const [address, setAddress] = useState('');
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugTab, setDebugTab] = useState('console');
  const [consoleLogs, setConsoleLogs] = useState([]);
  const [requests, setRequests] = useState([]);
  const [debugQuery, setDebugQuery] = useState('');
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [responseBody, setResponseBody] = useState('');
  const renderedTabs = draggingTabId ? previewTabs : (browserState.tabs || []);
  const deviceActive = browserState.deviceProfile !== deviceProfiles.defaultProfile;
  const activePreview = browserState.tabs?.find((tab) => tab.id === browserState.activeTabId)?.appPreview;
  useEffect(() => {
    const dimensions = browserState.deviceProfile === deviceProfiles.customProfile
      ? browserState.deviceSize : deviceProfiles.profiles[browserState.deviceProfile];
    setDeviceSizeInput({ width: dimensions?.width ?? '', height: dimensions?.height ?? '' });
  }, [browserState.activeTabId, browserState.deviceProfile, browserState.deviceSize?.width, browserState.deviceSize?.height]);

  useLayoutEffect(() => {
    const nextRects = new Map();
    for (const [tabId, node] of tabNodesRef.current) {
      const nextRect = node.getBoundingClientRect();
      const previousRect = previousTabRectsRef.current.get(tabId);
      if (previousRect && tabId !== draggingTabId) {
        const offset = previousRect.left - nextRect.left;
        if (Math.abs(offset) > 1) node.animate([{ transform: `translateX(${offset}px)` }, { transform: 'translateX(0)' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      nextRects.set(tabId, nextRect);
    }
    previousTabRectsRef.current = nextRects;
  }, [previewTabs, draggingTabId]);
  const [bookmarks, setBookmarks] = useState([]);
  const [bookmarkBarVisible, setBookmarkBarVisible] = useState(() => localStorage.getItem('browserBookmarkBarVisible') !== '0');
  const [history, setHistory] = useState([]);
  const [bookmarkModalOpen, setBookmarkModalOpen] = useState(false);
  const [bookmarkForm, setBookmarkForm] = useState({ id: null, title: '', url: '', folder: '', createFolder: false });
  useEffect(() => { if (browserState.incognito) setDebugOpen(false); }, [browserState.incognito]);
  useEffect(() => {
    if (!active) return undefined;
    return window.agent.browser.onFocusAddress(() => addressInputRef.current?.focus({ cursor: 'all' }));
  }, [active]);
  useEffect(() => {
    if (!active || !window.agent?.browser?.setOverlayOpen) return undefined;
    let frame = 0;
    let previous = false;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = hasVisibleBrowserOverlay();
        if (next === previous) return;
        previous = next;
        window.agent.browser.setOverlayOpen(next);
      });
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      if (previous) window.agent.browser.setOverlayOpen(false);
    };
  }, [active]);
  const refreshLibrary = useCallback(() => window.agent.browser.library().then((result) => {
    if (result.ok) {
      setBookmarks(result.data.bookmarks);
      setHistory(result.data.history);
    }
  }), []);
  useEffect(() => { if (active && unified) refreshLibrary(); }, [active, unified, refreshLibrary]);
  useEffect(() => {
    if (!active || !unified || useStore.getState().cfg) return;
    window.agent.getConfig().then((cfg) => useStore.getState().setCfg(cfg)).catch(() => {});
  }, [active, unified]);

  const toggleBookmarkBar = useCallback(() => {
    setBookmarkBarVisible((current) => {
      const next = !current;
      localStorage.setItem('browserBookmarkBarVisible', next ? '1' : '0');
      return next;
    });
  }, []);

  const applyResult = useCallback((result) => {
    if (result?.state) setBrowserState(result.state);
    if (result && !result.ok) message.error(result.error || '浏览器操作失败');
    return result;
  }, [message]);

  const invoke = useCallback(async (method, ...args) => {
    try { return applyResult(await window.agent.browser[method](...args)); }
    catch (error) {
      message.error(error.message || '浏览器操作失败');
      return null;
    }
  }, [applyResult, message]);

  const applyDeviceSize = () => {
    const { width, height } = deviceSizeInput;
    if (![width, height].every((value) => Number.isInteger(value) && value >= 1 && value <= deviceProfiles.maxDimension)) {
      message.error(`分辨率需为 1–${deviceProfiles.maxDimension} 的整数`);
      return;
    }
    if (browserState.deviceProfile !== deviceProfiles.customProfile || width !== browserState.deviceSize?.width || height !== browserState.deviceSize?.height) {
      invoke('setDeviceProfile', deviceProfiles.customProfile, { width, height });
    }
  };

  useEffect(() => {
    if (!active || !standalone) return undefined;
    const handleShortcut = (event) => {
      if (!event.metaKey || event.key.toLowerCase() !== 'n') return;
      event.preventDefault();
      invoke('createTab', { incognito: event.shiftKey });
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [active, invoke, standalone]);

  useEffect(() => {
    if (!active || !unified) return undefined;
    const handleShortcut = (event) => {
      const trackedShortcut = bookmarkShortcutTrackerRef.current.handle(event);
      if (event.type === 'keyup' && !trackedShortcut) return;
      const shortcuts = { ...DEFAULT_SHORTCUTS, ...(useStore.getState().cfg?.shortcuts || {}) };
      if (!matchesShortcut(event, shortcuts.toggleBookmarkBar, trackedShortcut)) return;
      event.preventDefault();
      toggleBookmarkBar();
    };
    window.addEventListener('keydown', handleShortcut);
    window.addEventListener('keyup', handleShortcut);
    return () => {
      window.removeEventListener('keydown', handleShortcut);
      window.removeEventListener('keyup', handleShortcut);
    };
  }, [active, toggleBookmarkBar, unified]);

  const refreshDebug = useCallback(async () => {
    if (!window.agent?.browser) return;
    const [logsResult, requestsResult] = await Promise.all([
      window.agent.browser.getConsoleLogs({ query: debugQuery }),
      window.agent.browser.getRequests({ query: debugQuery }),
    ]);
    if (logsResult?.ok) setConsoleLogs(logsResult.data || []);
    if (requestsResult?.ok) setRequests(requestsResult.data || []);
  }, [debugQuery]);

  useEffect(() => {
    if (!active || !window.agent?.browser) return undefined;
    let disposed = false;
    const unsubscribeState = window.agent.browser.onStateChange((state) => {
      if (!disposed) setBrowserState(state);
    });
    window.agent.browser.open().then((result) => {
      if (!disposed) applyResult(result);
    });
    return () => {
      disposed = true;
      unsubscribeState?.();
      window.clearTimeout(debugTimerRef.current);
    };
  }, [active, applyResult]);

  useEffect(() => {
    if (!active || !debugOpen || !window.agent?.browser) return undefined;
    const unsubscribe = window.agent.browser.onDebugChange(() => {
      window.clearTimeout(debugTimerRef.current);
      debugTimerRef.current = window.setTimeout(refreshDebug, 120);
    });
    return () => unsubscribe?.();
  }, [active, debugOpen, refreshDebug]);

  useEffect(() => {
    setAddress(browserState.url || '');
    setSuggestionsOpen(false);
    setSelectedSuggestionIndex(-1);
    setSelectedRequest(null);
    setResponseBody('');
  }, [browserState.activeTabId, browserState.url]);

  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setTimeout(() => addressInputRef.current?.focus({ cursor: 'all' }), 0);
    return () => window.clearTimeout(timer);
  }, [active, browserState.visible]);

  useEffect(() => {
    if (debugOpen) refreshDebug();
  }, [debugOpen, debugQuery, browserState.activeTabId, refreshDebug]);

  useEffect(() => {
    if (!active || !window.agent?.browser || !viewportRef.current) return undefined;
    let animationFrame = 0;
    const syncBounds = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(() => {
        const rect = viewportRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        window.agent.browser.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
      });
    };
    const observer = new ResizeObserver(syncBounds);
    observer.observe(viewportRef.current);
    window.addEventListener('resize', syncBounds);
    syncBounds();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
      window.cancelAnimationFrame(animationFrame);
    };
  }, [active]);

  const navigate = useCallback((url = address) => {
    setSuggestionsOpen(false);
    setSelectedSuggestionIndex(-1);
    setAddress(url);
    return invoke('navigate', url);
  }, [address, invoke]);
  const suggestions = useMemo(() => browserSuggestions(address, bookmarks, history, !browserState.incognito), [address, bookmarks, history, browserState.incognito]);
  const visibleSuggestions = suggestionsOpen && suggestions.length > 0;
  const handleAddressKeyDown = (event) => {
    if (event.key === 'Escape' && suggestionsOpen) {
      event.preventDefault();
      setSuggestionsOpen(false);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && visibleSuggestions) {
      event.preventDefault();
      setSelectedSuggestionIndex((index) => event.key === 'ArrowDown'
        ? (index + 1) % suggestions.length
        : (index + suggestions.length) % suggestions.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      navigate(visibleSuggestions && selectedSuggestionIndex >= 0 ? suggestions[selectedSuggestionIndex].url : address);
    }
  };
  const activeTab = browserState.tabs.find((tab) => tab.id === browserState.activeTabId);
  // 新建页签在导航前 url 为空（adapter 把 about:blank 归一成 ''），不能只看 about:blank，
  // 否则「新标签页」永不显示，拖入 .md 的投放区也就不存在。
  const activeBlank = !browserState.activeTabId
    || activeTab?.url === 'about:blank'
    || (!activeTab?.url && !activeTab?.loading);
  const [markdownDropActive, setMarkdownDropActive] = useState(false);

  const markdownFilesFromDrop = (event) => {
    const files = Array.from(event.dataTransfer?.files || []);
    const paths = [];
    for (const file of files) {
      if (!/\.(md|markdown|mdx)$/i.test(file.name || '')) continue;
      const filePath = window.agent.getPathForFile?.(file) || file.path;
      if (filePath) paths.push(filePath);
    }
    return { paths, total: files.length };
  };

  const handleMarkdownDragOver = (event) => {
    if (!unified || !activeBlank) return;
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setMarkdownDropActive(true);
  };

  const handleMarkdownDragLeave = (event) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setMarkdownDropActive(false);
  };

  const handleMarkdownDrop = async (event) => {
    if (!unified || !activeBlank) return;
    event.preventDefault();
    setMarkdownDropActive(false);
    const { paths, total } = markdownFilesFromDrop(event);
    if (!paths.length) {
      if (total > 0) message.warning('只支持拖入 Markdown 文件（.md / .markdown / .mdx）');
      return;
    }
    await onOpenMarkdownFiles?.(paths, { tabId: browserState.activeTabId });
  };
  const bookmarkFolders = useMemo(() => [...new Set(bookmarks.map((bookmark) => bookmark.folder).filter(Boolean))], [bookmarks]);
  const currentBookmark = useMemo(() => bookmarks.find((bookmark) => bookmark.url === browserState.url), [bookmarks, browserState.url]);

  const openBookmarkModal = useCallback(() => {
    setBookmarkForm({
      id: currentBookmark?.id || null,
      title: browserState.title || browserState.url,
      url: browserState.url,
      folder: currentBookmark?.folder || '',
      createFolder: false,
    });
    setBookmarkModalOpen(true);
  }, [browserState.title, browserState.url, currentBookmark]);

  const saveBookmark = useCallback(async () => {
    const result = await window.agent.browser.updateLibrary({
      action: LIBRARY_ACTION.ADD,
      id: bookmarkForm.id,
      item: { title: bookmarkForm.title || bookmarkForm.url, url: bookmarkForm.url, folder: bookmarkForm.folder },
    });
    if (result.ok) {
      setBookmarks(result.data.bookmarks);
      setBookmarkModalOpen(false);
      message.success('书签已保存');
    } else {
      message.error(result.error);
    }
  }, [bookmarkForm, message]);

  const openBookmarkEditor = useCallback((bookmark) => {
    setBookmarkForm({ id: bookmark.id, title: bookmark.title, url: bookmark.url, folder: bookmark.folder || '' });
    setBookmarkModalOpen(true);
  }, []);

  const removeBookmark = useCallback(async (bookmarkId) => {
    const result = await window.agent.browser.updateLibrary({ action: LIBRARY_ACTION.REMOVE, id: bookmarkId });
    if (result.ok) {
      setBookmarks(result.data.bookmarks);
      message.success('书签已删除');
    } else {
      message.error(result.error);
    }
  }, [message]);

  const showResponse = useCallback(async (request) => {
    setSelectedRequest(request);
    setResponseBody('正在读取响应正文…');
    const result = await invoke('getResponseBody', request.id);
    if (!result?.ok) {
      setResponseBody(result?.error || '响应正文读取失败');
      return;
    }
    setResponseBody(result.data.base64Encoded ? '[Base64 响应，未直接展示]' : result.data.body);
  }, [invoke]);

  const clearDebug = useCallback(async () => {
    await invoke('clearDebugData');
    setConsoleLogs([]);
    setRequests([]);
    setSelectedRequest(null);
    setResponseBody('');
  }, [invoke]);

  const browserTabPosition = (event) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientX >= bounds.left + bounds.width / 2 ? 'after' : 'before';
  };

  const startBrowserTabDrag = (event, tabId) => {
    const payload = browserTabDragPayload(browserState, tabId);
    draggedTabRef.current = tabId;
    droppedTabRef.current = false;
    setDraggingTabId(tabId);
    previewTabsRef.current = browserState.tabs || [];
    setPreviewTabs(browserState.tabs || []);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(BROWSER_TAB_DRAG_MIME, payload);
    event.dataTransfer.setData('text/plain', payload);
  };

  const previewBrowserTab = (event, targetTabId) => {
    const payload = readBrowserTabDrag(event.dataTransfer);
    const tabId = draggedTabRef.current || payload?.tabId;
    if (!tabId || (!draggedTabRef.current && payload?.windowId !== browserState.windowId) || tabId === targetTabId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const current = previewTabsRef.current;
    const next = reorderBrowserTabs(current, tabId, targetTabId, browserTabPosition(event));
    if (next === current || next.every((tab, index) => tab.id === current[index]?.id)) return;
    previousTabRectsRef.current = new Map([...tabNodesRef.current].map(([id, node]) => [id, node.getBoundingClientRect()]));
    previewTabsRef.current = next;
    setPreviewTabs(next);
  };

  const dropBrowserTab = async (event, targetTabId, position = browserTabPosition(event)) => {
    const payload = readBrowserTabDrag(event.dataTransfer);
    if (!payload || payload.scope !== browserState.dragScope) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (payload.windowId === browserState.windowId) {
      droppedTabRef.current = true;
      const destination = browserTabDropTarget(browserState.tabs || [], previewTabsRef.current, payload.tabId, targetTabId, position);
      if (payload.tabId !== destination.targetTabId) await invoke('reorderTab', payload.tabId, destination.targetTabId, destination.position);
    } else {
      await invoke('transferTab', payload, targetTabId, position);
    }
    setDraggingTabId(null);
  };

  const finishBrowserTabDrag = (event, tabId) => {
    const droppedHere = droppedTabRef.current;
    const accepted = droppedHere || event.dataTransfer.dropEffect === 'move';
    const hasScreenPoint = event.screenX !== 0 || event.screenY !== 0;
    const outsideWindow = hasScreenPoint && (event.screenX < window.screenX || event.screenX > window.screenX + window.outerWidth
      || event.screenY < window.screenY || event.screenY > window.screenY + window.outerHeight);
    if (!accepted && outsideWindow) invoke('detachTab', tabId, { x: event.screenX, y: event.screenY });
    draggedTabRef.current = null;
    droppedTabRef.current = false;
    if (!droppedHere) {
      previewTabsRef.current = browserState.tabs || [];
      setDraggingTabId(null);
      setPreviewTabs(browserState.tabs || []);
    }
  };

  const dropBrowserTabOnList = (event) => {
    const lastTab = renderedTabs.at(-1);
    dropBrowserTab(event, lastTab?.id || '', 'after');
  };

  return (
    <div className="browser-workspace">
      {!unified && <div className="browser-tabs" onDragOver={(event) => { if (event.dataTransfer.types.includes(BROWSER_TAB_DRAG_MIME)) event.preventDefault(); }} onDrop={dropBrowserTabOnList}>
        {renderedTabs.map((tab) => (
          <button
          type="button"
          key={tab.id}
          ref={(node) => { if (node) tabNodesRef.current.set(tab.id, node); else tabNodesRef.current.delete(tab.id); }}
          draggable
          className={`browser-tab${tab.id === browserState.activeTabId ? ' is-active' : ''}${draggingTabId === tab.id ? ' is-dragging' : ''}`}
            title={tab.url || tab.title}
            onClick={() => invoke('selectTab', tab.id)}
          onDragStart={(event) => startBrowserTabDrag(event, tab.id)}
          onDragOver={(event) => previewBrowserTab(event, tab.id)}
          onDrop={(event) => dropBrowserTab(event, tab.id)}
          onDragEnd={(event) => finishBrowserTabDrag(event, tab.id)}
          >
            <span className="browser-tab-content">
              <span className="browser-tab-icon">
                {tab.incognito ? <LockOutlined /> : <GlobalOutlined />}
                {tab.faviconUrl && <img key={tab.faviconUrl} src={tab.faviconUrl} alt="" onError={(event) => { event.currentTarget.style.display = 'none'; }} />}
              </span>
              <span className="browser-tab-title">{tab.loading && !tab.title ? '加载中…' : tabTitle(tab)}</span>
            </span>
              <span className="browser-tab-close" onClick={(event) => { event.stopPropagation(); invoke('closeTab', tab.id); }}><CloseOutlined /></span>
          </button>
        ))}
        <button type="button" className="browser-new-tab" title="新建标签页" aria-label="新建标签页" onClick={() => invoke('createTab')}>
          <PlusOutlined />
        </button>
      </div>}
      <div className="browser-toolbar">
        <Tooltip title="后退" placement={navigationTooltipPlacement}><Button type="text" icon={<LeftOutlined />} disabled={!browserState.canGoBack} onClick={() => invoke('back')} /></Tooltip>
        <Tooltip title="前进" placement={navigationTooltipPlacement}><Button type="text" icon={<RightOutlined />} disabled={!browserState.canGoForward} onClick={() => invoke('forward')} /></Tooltip>
        <Tooltip title={browserState.loading ? '停止加载' : '刷新'}>
          <Button type="text" icon={browserState.loading ? <StopOutlined /> : <ReloadOutlined />} onClick={() => invoke(browserState.loading ? 'stop' : 'reload')} />
        </Tooltip>
        <Input
          ref={addressInputRef}
          className="browser-address"
          value={address}
          placeholder="搜索或输入网址"
          status={browserState.error ? 'error' : undefined}
          autoComplete="off"
          aria-expanded={visibleSuggestions}
          aria-controls={visibleSuggestions ? 'browser-address-suggestions' : undefined}
          onFocus={refreshLibrary}
          onBlur={() => setSuggestionsOpen(false)}
          onChange={(event) => { setAddress(event.target.value); setSuggestionsOpen(true); setSelectedSuggestionIndex(-1); }}
          onKeyDown={handleAddressKeyDown}
          suffix={unified && !browserState.incognito && (
            <Button
              type="text"
              size="small"
              aria-label="编辑收藏"
              icon={currentBookmark ? <StarFilled /> : <StarOutlined />}
              disabled={!browserState.url}
              onClick={openBookmarkModal}
            />
          )}
        />
        <Tooltip title="缩小"><Button type="text" icon={<MinusOutlined />} onClick={() => invoke('setZoomFactor', browserState.zoomFactor - 0.1)} /></Tooltip>
        <span className="browser-zoom">{Math.round(browserState.zoomFactor * 100)}%</span>
        <Tooltip title="放大"><Button type="text" icon={<PlusOutlined />} onClick={() => invoke('setZoomFactor', browserState.zoomFactor + 0.1)} /></Tooltip>
        <Tooltip title="切换设备模拟"><Button type={deviceActive ? 'primary' : 'text'} icon={<MobileOutlined />} disabled={activePreview} aria-label="切换设备模拟" onClick={() => invoke('setDeviceProfile', deviceActive ? deviceProfiles.defaultProfile : deviceProfiles.initialProfile)} /></Tooltip>
        <Tooltip title="保存完整页面截图"><Button type="text" disabled={browserState.incognito} icon={<CameraOutlined />} onClick={() => invoke('takeScreenshot', { fullPage: true, save: true })} /></Tooltip>
        <Tooltip title="打开原生 DevTools（F12）"><Button type="text" icon={<CodeOutlined />} onClick={() => invoke('openDevTools')} /></Tooltip>
        <Tooltip title="Console 与 Network">
          <Badge dot={browserState.consoleCount > 0 || browserState.requestCount > 0}>
            <Button type={debugOpen ? 'primary' : 'text'} disabled={browserState.incognito} icon={<BugOutlined />} onClick={() => setDebugOpen((value) => !value)} />
          </Badge>
        </Tooltip>
      </div>
      {deviceActive && <div className="browser-device-toolbar">
        <span>设备模拟</span>
        <Segmented size="small" value={browserState.deviceProfile} options={Object.entries(deviceProfiles.profiles).map(([value, profile]) => ({ label: profile.label, value }))} onChange={(profile) => invoke('setDeviceProfile', profile)} />
        <InputNumber size="small" min={1} max={deviceProfiles.maxDimension} precision={0} value={deviceSizeInput.width} aria-label="模拟宽度" onChange={(width) => setDeviceSizeInput((current) => ({ ...current, width }))} onBlur={applyDeviceSize} onPressEnter={(event) => event.currentTarget.blur()} />
        <span>×</span>
        <InputNumber size="small" min={1} max={deviceProfiles.maxDimension} precision={0} value={deviceSizeInput.height} aria-label="模拟高度" onChange={(height) => setDeviceSizeInput((current) => ({ ...current, height }))} onBlur={applyDeviceSize} onPressEnter={(event) => event.currentTarget.blur()} />
      </div>}
      {visibleSuggestions && (
        <div id="browser-address-suggestions" className="browser-address-suggestions" role="listbox" aria-label="匹配的书签和历史记录">
          {suggestions.map((item, index) => (
            <button
              key={item.url}
              type="button"
              role="option"
              aria-selected={index === selectedSuggestionIndex}
              className={`browser-address-suggestion${index === selectedSuggestionIndex ? ' is-selected' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => navigate(item.url)}
            >
              {item.source === BROWSER_SUGGESTION_SOURCE.BOOKMARK ? <StarFilled /> : <HistoryOutlined />}
              <span className="browser-suggestion-text"><span>{item.title}</span><small>{item.url}</small></span>
            </button>
          ))}
        </div>
      )}
      {unified && bookmarkBarVisible && <BookmarkBar bookmarks={bookmarks} onNavigate={(url) => invoke('navigate', url)} onEdit={openBookmarkEditor} onDelete={removeBookmark} />}
      {browserState.incognito && <div className="private-notice"><LockOutlined /> 无痕浏览 · 不保存访问历史，不同步产品登录态，不向 Agent 开放；下载和主动收藏仍会保留。</div>}
      <div
        ref={viewportRef}
        className={`browser-viewport${deviceActive ? ' is-device-emulation' : ''}${markdownDropActive ? ' is-markdown-drop' : ''}`}
        onDragOver={handleMarkdownDragOver}
        onDragLeave={handleMarkdownDragLeave}
        onDrop={handleMarkdownDrop}
      >
        {unified && activeBlank && (
          <div className="workspace-new-page">
            <div className="workspace-new-page-icon">{browserState.incognito ? <LockOutlined /> : <StarOutlined />}</div>
            <h1>{browserState.incognito ? '开启一段私密浏览' : '你的下一个工作入口'}</h1>
            <p>在顶部地址栏搜索或输入网址，也可以从常用书签开始。</p>
            <div className="workspace-new-page-hint">
              <FileTextOutlined />
              <span>把 .md 文件拖到这里，即可编辑并实时预览</span>
              <Button size="small" onClick={() => onPickMarkdown?.(browserState.activeTabId)}>打开 Markdown 文件</Button>
            </div>
            <div className="new-page-bookmarks">{bookmarks.slice(0, 8).map((item) => <Button key={item.id} size="large" onClick={() => invoke('navigate', item.url)}>{item.title}</Button>)}</div>
            <Button type="link" onClick={onOpenLibrary}>导入 Chrome 书签 / 管理书签</Button>
          </div>
        )}
        {markdownDropActive && <div className="workspace-drop-overlay">松开以编辑 Markdown，并实时预览</div>}
      </div>
      {debugOpen && (
        <div className="browser-debug-panel">
          <div className="browser-debug-toolbar">
            <Segmented size="small" value={debugTab} options={[{ label: `Console (${consoleLogs.length})`, value: 'console' }, { label: `Network (${requests.length})`, value: 'network' }]} onChange={setDebugTab} />
            <Input size="small" allowClear placeholder="筛选日志或请求" value={debugQuery} onChange={(event) => setDebugQuery(event.target.value)} />
            <Button size="small" type="text" icon={<ReloadOutlined />} onClick={refreshDebug} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={clearDebug} />
          </div>
          {debugTab === 'console' ? (
            <div className="browser-debug-list">
              {consoleLogs.map((item) => (
                <div key={item.id} className={`browser-console-row level-${item.level}`}>
                  <span>{item.level}</span><code>{item.message}</code><small>{item.source}{item.line ? `:${item.line}` : ''}</small>
                </div>
              ))}
              {!consoleLogs.length && <div className="browser-debug-empty">暂无控制台日志</div>}
            </div>
          ) : (
            <div className="browser-network-layout">
              <div className="browser-debug-list">
                {requests.map((request) => (
                  <button type="button" key={request.id} className={`browser-network-row${selectedRequest?.id === request.id ? ' is-active' : ''}`} onClick={() => showResponse(request)}>
                    <span>{request.method}</span><code title={request.url}>{request.url}</code><b className={request.status >= 400 || request.error ? 'is-error' : ''}>{request.status || request.error || '...'}</b><small>{request.duration == null ? '-' : `${request.duration} ms`} · {formatBytes(request.size)}</small>
                  </button>
                ))}
                {!requests.length && <div className="browser-debug-empty">暂无网络请求</div>}
              </div>
              {selectedRequest && <pre className="browser-response-body">{responseBody}</pre>}
            </div>
          )}
        </div>
      )}
      <Modal
        className="bookmark-edit-modal"
        title={bookmarkForm.id ? '修改书签' : '加入书签'}
        open={bookmarkModalOpen}
        okText="保存"
        cancelText="取消"
        onOk={saveBookmark}
        onCancel={() => setBookmarkModalOpen(false)}
      >
        <div className="bookmark-edit-form">
          <label>
            标题
            <Input value={bookmarkForm.title} onChange={(event) => setBookmarkForm((value) => ({ ...value, title: event.target.value }))} />
          </label>
          <label>
            网址
            <Input value={bookmarkForm.url} onChange={(event) => setBookmarkForm((value) => ({ ...value, url: event.target.value }))} />
          </label>
          <label>
            文件夹
            <AutoComplete
              value={bookmarkForm.folder}
              options={bookmarkFolders.map((folder) => ({ value: folder, label: folder }))}
              placeholder="选择或输入文件夹"
              onChange={(folder) => setBookmarkForm((value) => ({ ...value, folder }))}
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
