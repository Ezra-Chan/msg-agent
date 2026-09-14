import React from 'react';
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
  onHistory,
}) {
  const { message } = App.useApp();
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
  return (
    <nav className="workspace-tabs" aria-label="工作台页签">
      <div className="workspace-fixed-tabs" role="tablist" aria-label="固定页签">
        {user && (
          <button role="tab" aria-selected={workspace === WORKSPACE.BOARD} className={`workspace-tab fixed ${workspace === WORKSPACE.BOARD ? 'selected' : ''}`} onClick={() => onSelect(WORKSPACE.BOARD)}>
            <ProjectOutlined />
            个人任务看板
          </button>
        )}
      </div>
      <div className="workspace-tab-list" role="tablist" aria-label="网页页签">
        {enabled && state.tabs?.filter((tab) => !tab.appPreview).map((tab) => (
          <div
            key={tab.id}
            className={`workspace-tab ${tab.incognito ? 'private' : ''} ${workspace === WORKSPACE.BROWSER && state.activeTabId === tab.id ? 'selected' : ''}`}
            onContextMenu={(event) => showTabMenu(event, tab.id)}
          >
            <button role="tab" aria-selected={workspace === WORKSPACE.BROWSER && state.activeTabId === tab.id} title={tab.url || '新标签页'} onClick={() => invoke(onWebTab, tab.id)}>
              {tab.incognito ? <LockOutlined /> : <GlobalOutlined />}
              <span>{tab.loading ? '加载中…' : tab.title || (tab.incognito ? '无痕标签页' : '新标签页')}</span>
            </button>
            {!tab.pinned && (
              <button className="workspace-tab-close" aria-label={`关闭 ${tab.title || '标签页'}`} onClick={() => invoke(onCloseTab, tab.id)}>
                <CloseOutlined />
              </button>
            )}
            {tab.pinned && <span className="workspace-tab-pin"><PushpinFilled /></span>}
          </div>
        ))}
      </div>
      <>
        <Tooltip title="新建标签页 · ⌘N"><Button type="text" aria-label="新建标签页" icon={<PlusOutlined />} onClick={() => invoke(onNewTab, false)} /></Tooltip>
        <Tooltip title="新建无痕页签 · ⌘⇧N"><Button type="text" aria-label="新建无痕页签" icon={<LockOutlined />} onClick={() => invoke(onNewTab, true)} /></Tooltip>
        <Tooltip title="历史记录与最近关闭"><Button type="text" aria-label="历史记录" icon={<HistoryOutlined />} onClick={onHistory} /></Tooltip>
      </>
    </nav>
  );
}
