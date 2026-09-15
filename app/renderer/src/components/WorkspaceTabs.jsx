import React, { useRef } from 'react';
import { App, Button, Tooltip } from 'antd';
import {
  CloseOutlined,
  GlobalOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusOutlined,
  ProjectOutlined,
  PushpinFilled,
} from '@ant-design/icons';
import { WORKSPACE } from '../constants/workspace.js';

export default function WorkspaceTabs({
  workspace,
  user,
  state,
  enabled,
  onSelect,
  onWebTab,
  onNewTab,
  onCloseTab,
  onReorderTab,
  onDetachTab,
  onHistory,
}) {
  const { message } = App.useApp();
  const draggedTabRef = useRef(null);
  const droppedRef = useRef(false);
  const invoke = async (callback, ...args) => {
    try {
      const result = await callback(...args);
      if (result && !result.ok) message.error(result.error || '页签操作失败');
    } catch (error) {
      message.error(error.message);
    }
  };
  const showTabMenu = (event, tabId) => {
    event.preventDefault();
    invoke(window.agent.browser.showTabMenu, {
      tabId,
      x: event.clientX,
      y: event.clientY,
    });
  };
  const startTabDrag = (event, tabId) => {
    draggedTabRef.current = tabId;
    droppedRef.current = false;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', tabId);
  };
  const dropTab = (event, targetTabId) => {
    const tabId = draggedTabRef.current;
    if (!tabId || tabId === targetTabId) return;
    event.preventDefault();
    droppedRef.current = true;
    const bounds = event.currentTarget.getBoundingClientRect();
    invoke(onReorderTab, tabId, targetTabId, event.clientX >= bounds.left + bounds.width / 2 ? 'after' : 'before');
  };
  const finishTabDrag = (event, tabId) => {
    const hasScreenPoint = event.screenX !== 0 || event.screenY !== 0;
    const outsideWindow = hasScreenPoint && (event.screenX < window.screenX || event.screenX > window.screenX + window.outerWidth
      || event.screenY < window.screenY || event.screenY > window.screenY + window.outerHeight);
    if (!droppedRef.current && outsideWindow) invoke(onDetachTab, tabId, { x: event.screenX, y: event.screenY });
    draggedTabRef.current = null;
    droppedRef.current = false;
  };

  return (
    <nav className="workspace-tabs" aria-label="工作台页签">
      <div className="workspace-fixed-tabs" role="tablist" aria-label="固定页签">
        {user && (
          <button role="tab" aria-selected={workspace === WORKSPACE.BOARD} className={`workspace-tab fixed ${workspace === WORKSPACE.BOARD ? 'selected' : ''}`} onClick={() => onSelect(WORKSPACE.BOARD)}>
            <ProjectOutlined />
            <span>个人任务看板</span>
          </button>
        )}
      </div>
      <div className="workspace-tab-list" role="tablist" aria-label="网页页签">
        {enabled && state.tabs?.filter((tab) => !tab.appPreview).map((tab) => (
          <div
            key={tab.id}
            className={`workspace-tab ${tab.incognito ? 'private' : ''} ${workspace === WORKSPACE.BROWSER && state.activeTabId === tab.id ? 'selected' : ''}`}
            draggable
            onDragStart={(event) => startTabDrag(event, tab.id)}
            onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }}
            onDrop={(event) => dropTab(event, tab.id)}
            onDragEnd={(event) => finishTabDrag(event, tab.id)}
            onContextMenu={(event) => showTabMenu(event, tab.id)}
          >
            <button role="tab" aria-selected={workspace === WORKSPACE.BROWSER && state.activeTabId === tab.id} title={tab.url || tab.title} onClick={() => onWebTab(tab.id)}>
              {tab.incognito ? <LockOutlined /> : <GlobalOutlined />}
              <span>{tab.loading && !tab.title ? '加载中…' : (tab.title || (tab.incognito ? '无痕页签' : '新标签页'))}</span>
            </button>
            {!tab.pinned && <button className="workspace-tab-close" aria-label={`关闭 ${tab.title || '标签页'}`} onClick={() => onCloseTab(tab.id)}><CloseOutlined /></button>}
            {tab.pinned && <span className="workspace-tab-pin"><PushpinFilled /></span>}
          </div>
        ))}
      </div>
      {enabled && <Tooltip title="新建标签页 · ⌘N"><Button type="text" aria-label="新建标签页" icon={<PlusOutlined />} onClick={() => invoke(onNewTab, false)} /></Tooltip>}
      {enabled && <Tooltip title="新建无痕页签 · ⌘⇧N"><Button type="text" aria-label="新建无痕页签" icon={<LockOutlined />} onClick={() => invoke(onNewTab, true)} /></Tooltip>}
      {enabled && <Tooltip title="历史记录与最近关闭"><Button type="text" aria-label="历史记录" icon={<HistoryOutlined />} onClick={onHistory} /></Tooltip>}
    </nav>
  );
}
