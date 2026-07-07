import React, { useEffect } from 'react';
import { Flex, Button, Dropdown } from 'antd';
import { PlusOutlined, ToolOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import ConvList from './ConvList.jsx';

// 左侧栏:新对话/开发入口 + 会话列表。
export default function Sidebar() {
  const newConv = useStore((s) => s.newConv);
  const openSelfDev = useStore((s) => s.openSelfDev);
  const clearSelfDev = useStore((s) => s.clearSelfDev);
  const refreshConvs = useStore((s) => s.refreshConvs);
  const currentConv = useStore((s) => s.currentConv);

  useEffect(() => { refreshConvs(); }, [refreshConvs]);

  const selfDevActive = !!(currentConv && currentConv.selfDev);

  // 顶部「开发 msg-agent」按钮右键菜单：清空会话
  const selfDevMenu = {
    items: [{ key: 'clear', label: '清空会话', danger: true }],
    onClick: ({ key, domEvent }) => { domEvent.stopPropagation(); if (key === 'clear') clearSelfDev(); },
  };

  return (
    <Flex vertical style={{ height: '100%', padding: 12, boxSizing: 'border-box' }} gap={8}>
      <Button type="primary" icon={<PlusOutlined />} block onClick={newConv}>新对话</Button>
      <Dropdown menu={selfDevMenu} trigger={['contextMenu']}>
        <Button
          icon={<ToolOutlined />}
          block
          color={selfDevActive ? 'primary' : undefined}
          variant={selfDevActive ? 'filled' : undefined}
          style={selfDevActive ? { borderColor: 'var(--ant-color-primary)', color: 'var(--ant-color-primary)', fontWeight: 600 } : undefined}
          title="直接在这里跟 Claude 说需求，改 msg-agent 自身的功能（右键可清空会话）"
          onClick={openSelfDev}
        >开发 msg-agent</Button>
      </Dropdown>
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <ConvList />
      </div>
    </Flex>
  );
}
