import React from 'react';
import { Flex, Button, Typography } from 'antd';
import { PlusOutlined, ToolOutlined } from '@ant-design/icons';

const { Text } = Typography;

// 左侧栏:新对话/开发入口 + 会话列表(占位,#12 填) + 底栏(上下文占用)。
export default function Sidebar() {
  return (
    <Flex vertical style={{ height: '100%', padding: 12, boxSizing: 'border-box' }} gap={8}>
      <Button type="primary" icon={<PlusOutlined />} block>新对话</Button>
      <Button icon={<ToolOutlined />} block title="直接在这里跟 Claude 说需求，改 msg-agent 自身的功能">开发 msg-agent</Button>
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }} id="convList" />
      <div style={{ borderTop: '1px solid var(--ant-color-border)', paddingTop: 10, minHeight: 44, display: 'flex', alignItems: 'center' }}>
        <Text type="secondary" style={{ fontSize: 11 }}>当前对话占用：—</Text>
      </div>
    </Flex>
  );
}
