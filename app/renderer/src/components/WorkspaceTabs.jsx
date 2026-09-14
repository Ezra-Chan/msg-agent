import React from 'react';
import { App, Button, Dropdown, Tooltip } from 'antd';
import {
  CloseOutlined,
  GlobalOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusOutlined,
  ProjectOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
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
  onTabAction,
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
          <Dropdown
            key={tab.id}
            trigger={['contextMenu']}
            menu={{
              items: [
                { key: 'reload', icon: <ReloadOutlined />, label: '重新加载' },
                { key: 'duplicate', icon: <GlobalOutlined />, label: '复制' },
                { key: 'pin', icon: tab.pinned ? <PushpinFilled /> : <PushpinOutlined />, label: tab.pinned ? '取消固定' : '固定' },
                { type: 'divider' },
                { key: 'close', icon: <CloseOutlined />, label: '关闭', danger: true },
                { key: 'closeOther', label: '关闭其他页签', danger: true },
                { key: 'closeRight', label: '关闭右侧页签', danger: true },
              ],
              onClick: ({ key }) => invoke(onTabAction, key, tab.id),
            }}
          >
            <div className={`workspace-tab ${tab.incognito ? 'private' : ''} ${workspace === WORKSPACE.BROWSER && state.activeTabId === tab.id ? 'selected' : ''}`}>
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
          </Dropdown>
        ))}
      </div>
      <>
        <Tooltip title="新建标签页 · ⌘T"><Button type="text" aria-label="新建标签页" icon={<PlusOutlined />} onClick={() => invoke(onNewTab, false)} /></Tooltip>
        <Tooltip title="新建无痕页签"><Button type="text" aria-label="新建无痕页签" icon={<LockOutlined />} onClick={() => invoke(onNewTab, true)} /></Tooltip>
        <Tooltip title="历史记录与最近关闭"><Button type="text" aria-label="历史记录" icon={<HistoryOutlined />} onClick={onHistory} /></Tooltip>
      </>
    </nav>
  );
}
