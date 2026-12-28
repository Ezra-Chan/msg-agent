import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Tooltip } from 'antd';
import {
  CloseOutlined,
  FileTextOutlined,
  GlobalOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusOutlined,
  ProjectOutlined,
  PushpinFilled,
} from '@ant-design/icons';
import { WORKSPACE } from '../constants/workspace.js';
import { BROWSER_TAB_DRAG_MIME, browserTabDragPayload, browserTabDropTarget, readBrowserTabDrag, reorderBrowserTabs } from '../utils/browserTabDrag.mjs';

const tabPosition = (event) => {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientX >= bounds.left + bounds.width / 2 ? 'after' : 'before';
};

export default function WorkspaceTabs({
  workspace,
  user,
  state,
  enabled,
  docTabs,
  activeDocPath,
  onSelect,
  onDocTab,
  onCloseDocTab,
  onWebTab,
  onNewTab,
  onCloseTab,
  onReorderTab,
  onDetachTab,
  onTransferTab,
  onHistory,
}) {
  const { message } = App.useApp();
  const draggedTabRef = useRef(null);
  const droppedRef = useRef(false);
  const previewTabsRef = useRef([]);
  const tabNodesRef = useRef(new Map());
  const previousRectsRef = useRef(new Map());
  const visibleTabs = useMemo(() => (state.tabs || []).filter((tab) => !tab.appPreview), [state.tabs]);
  const docsByTabId = useMemo(() => new Map((docTabs || []).filter((doc) => doc.tabId).map((doc) => [doc.tabId, doc])), [docTabs]);
  const standaloneDocs = useMemo(() => (docTabs || []).filter((doc) => !doc.tabId), [docTabs]);
  const [previewTabs, setPreviewTabs] = useState(visibleTabs);
  const [draggingTabId, setDraggingTabId] = useState(null);
  const renderedTabs = draggingTabId ? previewTabs : visibleTabs;

  useLayoutEffect(() => {
    const nextRects = new Map();
    for (const [tabId, node] of tabNodesRef.current) {
      const nextRect = node.getBoundingClientRect();
      const previousRect = previousRectsRef.current.get(tabId);
      if (previousRect && tabId !== draggingTabId) {
        const offset = previousRect.left - nextRect.left;
        if (Math.abs(offset) > 1) node.animate([{ transform: `translateX(${offset}px)` }, { transform: 'translateX(0)' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      nextRects.set(tabId, nextRect);
    }
    previousRectsRef.current = nextRects;
  }, [previewTabs, draggingTabId]);

  const invoke = async (callback, ...args) => {
    try {
      const result = await callback(...args);
      if (result && !result.ok) message.error(result.error || '页签操作失败');
      return result;
    } catch (error) {
      message.error(error.message);
      return null;
    }
  };

  const showTabMenu = (event, tabId) => {
    event.preventDefault();
    invoke(window.agent.browser.showTabMenu, { tabId, x: event.clientX, y: event.clientY });
  };

  const startTabDrag = (event, tabId) => {
    const payload = browserTabDragPayload(state, tabId);
    draggedTabRef.current = tabId;
    droppedRef.current = false;
    setDraggingTabId(tabId);
    previewTabsRef.current = visibleTabs;
    setPreviewTabs(visibleTabs);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(BROWSER_TAB_DRAG_MIME, payload);
    event.dataTransfer.setData('text/plain', payload);
  };

  const previewTab = (event, targetTabId) => {
    const payload = readBrowserTabDrag(event.dataTransfer);
    const tabId = draggedTabRef.current || payload?.tabId;
    if (!tabId || (!draggedTabRef.current && payload?.windowId !== state.windowId) || tabId === targetTabId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const current = previewTabsRef.current;
    const next = reorderBrowserTabs(current, tabId, targetTabId, tabPosition(event));
    if (next === current || next.every((tab, index) => tab.id === current[index]?.id)) return;
    previousRectsRef.current = new Map([...tabNodesRef.current].map(([id, node]) => [id, node.getBoundingClientRect()]));
    previewTabsRef.current = next;
    setPreviewTabs(next);
  };

  const dropTab = async (event, targetTabId, position = tabPosition(event)) => {
    const payload = readBrowserTabDrag(event.dataTransfer);
    if (!payload || payload.scope !== state.dragScope) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (payload.windowId === state.windowId) {
      droppedRef.current = true;
      const destination = browserTabDropTarget(visibleTabs, previewTabsRef.current, payload.tabId, targetTabId, position);
      if (payload.tabId !== destination.targetTabId) await invoke(onReorderTab, payload.tabId, destination.targetTabId, destination.position);
    } else {
      const result = await invoke(onTransferTab, payload, targetTabId, position);
      if (result?.ok && result.state?.activeTabId) onWebTab(result.state.activeTabId);
    }
    setDraggingTabId(null);
  };

  const finishTabDrag = (event, tabId) => {
    const droppedHere = droppedRef.current;
    const accepted = droppedHere || event.dataTransfer.dropEffect === 'move';
    const hasScreenPoint = event.screenX !== 0 || event.screenY !== 0;
    const outsideWindow = hasScreenPoint && (event.screenX < window.screenX || event.screenX > window.screenX + window.outerWidth
      || event.screenY < window.screenY || event.screenY > window.screenY + window.outerHeight);
    if (!accepted && outsideWindow) invoke(onDetachTab, tabId, { x: event.screenX, y: event.screenY });
    draggedTabRef.current = null;
    droppedRef.current = false;
    if (!droppedHere) {
      previewTabsRef.current = visibleTabs;
      setDraggingTabId(null);
      setPreviewTabs(visibleTabs);
    }
  };

  const dropOnList = (event) => {
    const lastTab = renderedTabs.at(-1);
    dropTab(event, lastTab?.id || '', 'after');
  };

  return (
    <nav className="workspace-tabs" aria-label="工作台页签" onDragOver={(event) => { if (event.dataTransfer.types.includes(BROWSER_TAB_DRAG_MIME)) event.preventDefault(); }} onDrop={dropOnList}>
      <div className="workspace-fixed-tabs" role="tablist" aria-label="固定页签">
        {user && (
          <button role="tab" aria-selected={workspace === WORKSPACE.BOARD} className={`workspace-tab fixed ${workspace === WORKSPACE.BOARD ? 'selected' : ''}`} onClick={() => onSelect(WORKSPACE.BOARD)}>
            <ProjectOutlined />
            <span>任务</span>
          </button>
        )}
      </div>
      <div className="workspace-tab-list" role="tablist" aria-label="工作台页签">
        {renderedTabs.map((tab) => {
          const doc = docsByTabId.get(tab.id);
          if (!enabled && !doc) return null;
          const selected = doc ? workspace === WORKSPACE.DOC && activeDocPath === doc.path : workspace === WORKSPACE.BROWSER && state.activeTabId === tab.id;
          return (
            <div
              key={tab.id}
              ref={(node) => { if (node) tabNodesRef.current.set(tab.id, node); else tabNodesRef.current.delete(tab.id); }}
              className={`workspace-tab${doc ? ' doc' : ''} ${tab.incognito && !doc ? 'private' : ''} ${selected ? 'selected' : ''} ${draggingTabId === tab.id ? 'is-dragging' : ''}`}
              draggable
              onClick={() => onWebTab(tab.id)}
              onDragStart={(event) => startTabDrag(event, tab.id)}
              onDragOver={(event) => previewTab(event, tab.id)}
              onDrop={(event) => dropTab(event, tab.id)}
              onDragEnd={(event) => finishTabDrag(event, tab.id)}
              onContextMenu={doc ? undefined : (event) => showTabMenu(event, tab.id)}
            >
              <button type="button" role="tab" aria-selected={selected} title={doc ? doc.path : (tab.url || tab.title)}>
                <span className="workspace-tab-icon">
                  {doc ? <FileTextOutlined /> : (tab.incognito ? <LockOutlined /> : <GlobalOutlined />)}
                  {doc?.dirty && <span className="workspace-tab-dirty" aria-label="有未保存修改" />}
                  {!doc && tab.faviconUrl && <img key={tab.faviconUrl} src={tab.faviconUrl} alt="" onError={(event) => { event.currentTarget.style.display = 'none'; }} />}
                </span>
                <span className="workspace-tab-title">{doc ? doc.name : (tab.loading && !tab.title ? '加载中…' : (tab.title || (tab.incognito ? '无痕页签' : '新标签页')))}</span>
              </button>
              {doc ? (
                <button type="button" className="workspace-tab-close" aria-label={`关闭 ${doc.name}`} onClick={(event) => { event.stopPropagation(); onCloseDocTab(doc.path); }}><CloseOutlined /></button>
              ) : !tab.pinned && (
                <button type="button" className="workspace-tab-close" aria-label={`关闭 ${tab.title || '标签页'}`} onClick={(event) => { event.stopPropagation(); onCloseTab(tab.id); }}><CloseOutlined /></button>
              )}
              {!doc && tab.pinned && <span className="workspace-tab-pin"><PushpinFilled /></span>}
            </div>
          );
        })}
        {standaloneDocs.map((doc) => (
          <div
            key={`doc:${doc.path}`}
            className={`workspace-tab doc${workspace === WORKSPACE.DOC && activeDocPath === doc.path ? ' selected' : ''}`}
            title={doc.path}
          >
            <button type="button" role="tab" aria-selected={workspace === WORKSPACE.DOC && activeDocPath === doc.path} onClick={() => onDocTab(doc.path)}>
              <span className="workspace-tab-icon">
                <FileTextOutlined />
                {doc.dirty && <span className="workspace-tab-dirty" aria-label="有未保存修改" />}
              </span>
              <span className="workspace-tab-title">{doc.name}</span>
            </button>
            <button type="button" className="workspace-tab-close" aria-label={`关闭 ${doc.name}`} onClick={(event) => { event.stopPropagation(); onCloseDocTab(doc.path); }}><CloseOutlined /></button>
          </div>
        ))}
      </div>
      {enabled && <Tooltip title="新建标签页 · ⌘N"><Button type="text" aria-label="新建标签页" icon={<PlusOutlined />} onClick={() => invoke(onNewTab, false)} /></Tooltip>}
      {enabled && <Tooltip title="新建无痕页签 · ⌘⇧N"><Button type="text" aria-label="新建无痕页签" icon={<LockOutlined />} onClick={() => invoke(onNewTab, true)} /></Tooltip>}
      {enabled && <Tooltip title="历史记录与最近关闭"><Button type="text" aria-label="历史记录" icon={<HistoryOutlined />} onClick={onHistory} /></Tooltip>}
    </nav>
  );
}
