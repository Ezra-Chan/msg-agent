import React, { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Empty, Popconfirm, Popover, Tag, Tooltip } from 'antd';
import { CodeOutlined, DeleteOutlined, LoginOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';

export default function BackgroundTerminals() {
  const convs = useStore((state) => state.convs);
  const currentConvId = useStore((state) => state.currentConvId);
  const openConv = useStore((state) => state.openConv);
  const [terminals, setTerminals] = useState([]);
  const [open, setOpen] = useState(false);

  const refresh = useCallback(async () => {
    if (!window.agent?.workspaceTerminalList) return;
    const list = await window.agent.workspaceTerminalList().catch(() => []);
    setTerminals(Array.isArray(list) ? list : []);
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 4000);
    window.addEventListener('workspace-terminals-changed', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('workspace-terminals-changed', refresh);
    };
  }, [refresh]);

  if (!terminals.length) return null;

  const convTitle = (id) => {
    const conv = (convs || []).find((item) => item.id === id);
    const title = conv?.alias || conv?.title || '';
    return title.replace(/^[\p{Emoji}️\s]+/u, '').trim() || '未命名会话';
  };

  const jumpTo = async (terminal) => {
    setOpen(false);
    await openConv(terminal.conversationId || terminal.id);
    window.dispatchEvent(new CustomEvent('code-workspace:reveal-terminal', { detail: { terminalId: terminal.id } }));
  };

  const closeTerminal = async (id) => {
    await window.agent.workspaceTerminalStop(id);
    await refresh();
    window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
  };

  const content = (
    <div className="bg-terminals-popover" style={{ width: 320, maxHeight: 360, overflow: 'auto' }}>
      {terminals.length ? terminals.map((terminal) => (
        <div key={terminal.id} className="bg-terminal-item" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 6px', borderBottom: '1px solid var(--ant-color-split)' }}>
          <CodeOutlined style={{ color: 'var(--ant-color-primary)' }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{convTitle(terminal.conversationId || terminal.id)}</div>
            <div title={terminal.cwd} style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {terminal.cwd?.split('/').pop() || terminal.cwd}
            </div>
          </div>
          {(terminal.conversationId || terminal.id) === currentConvId ? <Tag color="blue">当前</Tag> : <Tag>后台</Tag>}
          <Tooltip title="跳转到该会话并展开终端">
            <Button type="text" size="small" icon={<LoginOutlined />} onClick={() => jumpTo(terminal)} />
          </Tooltip>
          <Popconfirm title="结束这个终端？" description="终端中的运行进程也会一起停止。" onConfirm={() => closeTerminal(terminal.id)}>
            <Tooltip title="结束终端进程">
              <Button type="text" size="small" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>
        </div>
      )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有后台终端" />}
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomRight"
      title="运行中的终端"
      content={content}
    >
      <Tooltip title={`有 ${terminals.length} 个终端仍在运行`}>
        <Badge count={terminals.length} size="small">
          <Button className="header-bg-terminals-button" icon={<CodeOutlined />}>终端</Button>
        </Badge>
      </Tooltip>
    </Popover>
  );
}
