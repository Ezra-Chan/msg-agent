import React, { useEffect, useState } from 'react';
import { Flex, Badge, Tag, Button, Typography } from 'antd';
import { SettingOutlined } from '@ant-design/icons';

const { Text } = Typography;
const MODE_PILL = { dryRun: '只路由', readonly: '只读执行', full: '含写操作' };

// 顶栏内容(放在 antd Layout.Header 内):logo + 环境状态 + 模式标签 + 设置入口。
export default function Header({ onToggleSettings, settingsOpen }) {
  const [env, setEnv] = useState(null);
  const [cfg, setCfg] = useState(null);

  useEffect(() => {
    (async () => {
      if (!window.agent) return;
      setEnv(await window.agent.envInfo());
      setCfg(await window.agent.getConfig());
    })();
  }, []);

  return (
    <Flex align="center" gap={12} style={{ width: '100%' }}>
      <Text strong style={{ fontSize: 15 }}><span style={{ color: 'var(--ant-color-primary)' }}>msg</span>-agent</Text>
      <Badge status={env ? (env.fallback ? 'warning' : 'success') : 'default'} title={env ? (env.fallback ? 'PATH 兜底' : 'PATH 已就绪') : ''} />
      <div style={{ flex: 1 }} />
      <Tag color="blue">{cfg ? `模式: ${MODE_PILL[cfg.execMode] || cfg.execMode}` : '模式: 加载中…'}</Tag>
      <Button type={settingsOpen ? 'primary' : 'default'} icon={<SettingOutlined />} onClick={onToggleSettings}>设置</Button>
    </Flex>
  );
}
