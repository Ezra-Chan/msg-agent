import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Badge, Button, Input, Segmented, Switch, Tooltip } from 'antd';
import {
  BugOutlined,
  CameraOutlined,
  CloseOutlined,
  CodeOutlined,
  DeleteOutlined,
  ExportOutlined,
  ImportOutlined,
  LeftOutlined,
  MinusOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  StopOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useStore } from '../store.js';

const EMPTY_BROWSER_STATE = Object.freeze({
  activeTabId: null,
  tabs: [],
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  zoomFactor: 1,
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

export default function BrowserWorkspace({ active, conversationSide, onToggleConversationSide, onChangeDisplayMode, onClose, standalone = false }) {
  const { message } = App.useApp();
  const currentConvId = useStore((state) => state.currentConvId);
  const viewportRef = useRef(null);
  const debugTimerRef = useRef(0);
  const [browserState, setBrowserState] = useState(EMPTY_BROWSER_STATE);
  const [address, setAddress] = useState('');
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugTab, setDebugTab] = useState('console');
  const [consoleLogs, setConsoleLogs] = useState([]);
  const [requests, setRequests] = useState([]);
  const [debugQuery, setDebugQuery] = useState('');
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [responseBody, setResponseBody] = useState('');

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
    setSelectedRequest(null);
    setResponseBody('');
  }, [browserState.activeTabId, browserState.url]);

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
  }, [active, conversationSide, debugOpen]);

  const navigate = useCallback(() => invoke('navigate', address), [address, invoke]);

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

  const askAgentToVerify = useCallback(() => {
    if (!currentConvId) {
      message.warning('请先选择一个会话');
      return;
    }
    if (!browserState.agentAllowed) {
      message.warning('请先允许 Agent 操作当前标签页');
      return;
    }
    const target = browserState.url || '当前页面';
    useStore.getState().submitMessage(
      currentConvId,
      `请使用内置浏览器验证当前页面（${target}）：检查主要交互、控制台错误和失败网络请求，必要时读取响应并截图，最后给出验证结论和证据。`,
      [],
      false,
    );
    message.success('已交给 Agent 验证');
  }, [browserState.agentAllowed, browserState.url, currentConvId, message]);

  return (
    <div className="browser-workspace">
      <div className="browser-tabs">
        {(browserState.tabs || []).map((tab) => (
          <button
            type="button"
            key={tab.id}
            className={`browser-tab${tab.id === browserState.activeTabId ? ' is-active' : ''}`}
            title={tab.url || tab.title}
            onClick={() => invoke('selectTab', tab.id)}
          >
            <span>{tab.loading ? '加载中…' : tabTitle(tab)}</span>
            <CloseOutlined onClick={(event) => { event.stopPropagation(); invoke('closeTab', tab.id); }} />
          </button>
        ))}
        <button type="button" className="browser-new-tab" title="新建标签页" aria-label="新建标签页" onClick={() => invoke('createTab')}>
          <PlusOutlined />
        </button>
      </div>
      <div className="browser-toolbar">
        <Tooltip title="后退"><Button type="text" icon={<LeftOutlined />} disabled={!browserState.canGoBack} onClick={() => invoke('back')} /></Tooltip>
        <Tooltip title="前进"><Button type="text" icon={<RightOutlined />} disabled={!browserState.canGoForward} onClick={() => invoke('forward')} /></Tooltip>
        <Tooltip title={browserState.loading ? '停止加载' : '刷新'}>
          <Button type="text" icon={browserState.loading ? <StopOutlined /> : <ReloadOutlined />} onClick={() => invoke(browserState.loading ? 'stop' : 'reload')} />
        </Tooltip>
        <Input
          className="browser-address"
          value={address}
          placeholder="输入网址，例如 http://localhost:3000"
          status={browserState.error ? 'error' : undefined}
          onChange={(event) => setAddress(event.target.value)}
          onPressEnter={navigate}
        />
        <Tooltip title="缩小"><Button type="text" icon={<MinusOutlined />} onClick={() => invoke('setZoomFactor', browserState.zoomFactor - 0.1)} /></Tooltip>
        <span className="browser-zoom">{Math.round(browserState.zoomFactor * 100)}%</span>
        <Tooltip title="放大"><Button type="text" icon={<PlusOutlined />} onClick={() => invoke('setZoomFactor', browserState.zoomFactor + 0.1)} /></Tooltip>
        <Tooltip title="保存完整页面截图"><Button type="text" icon={<CameraOutlined />} onClick={() => invoke('takeScreenshot', { fullPage: true, save: true })} /></Tooltip>
        <Tooltip title="打开原生 DevTools"><Button type="text" icon={<CodeOutlined />} onClick={() => invoke('openDevTools')} /></Tooltip>
        <Tooltip title="Console 与 Network">
          <Badge dot={browserState.consoleCount > 0 || browserState.requestCount > 0}>
            <Button type={debugOpen ? 'primary' : 'text'} icon={<BugOutlined />} onClick={() => setDebugOpen((value) => !value)} />
          </Badge>
        </Tooltip>
        {!standalone && <Tooltip title="让当前会话中的 Agent 验证页面"><Button type="text" icon={<RobotOutlined />} onClick={askAgentToVerify} /></Tooltip>}
        {!standalone && <Tooltip title="切换会话位置"><Button type="text" icon={<SwapOutlined />} onClick={onToggleConversationSide} /></Tooltip>}
        <Tooltip title={standalone ? '移入主窗口' : '弹出独立窗口'}>
          <Button type="text" icon={standalone ? <ImportOutlined /> : <ExportOutlined />} onClick={onChangeDisplayMode} />
        </Tooltip>
        <Tooltip title="关闭浏览器"><Button type="text" icon={<CloseOutlined />} onClick={onClose} /></Tooltip>
      </div>
      <div className="browser-security-bar">
        <span className={browserState.error ? 'is-error' : ''}>{browserState.error || browserState.title || '内置浏览器'}</span>
        <label>
          <Switch size="small" checked={browserState.agentAllowed} onChange={(checked) => invoke('setAgentAllowed', checked)} />
          <span>允许 Agent 操作当前标签页</span>
        </label>
      </div>
      <div ref={viewportRef} className="browser-viewport" />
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
    </div>
  );
}
