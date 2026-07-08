import React, { useEffect, useState } from 'react';
import { Flex, Badge, Tag, Button, Typography, Tooltip } from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';

const { Text } = Typography;
const MODE_PILL = { dryRun: '只路由', readonly: '只读执行', full: '含写操作' };

// 顶栏内容:logo(双击进入开发 msg-agent) + 环境状态 + 模式标签 + 设置入口。
export default function Header({ onToggleSettings, settingsOpen }) {
  const [env, setEnv] = useState(null);
  const [cfg, setCfg] = useState(null);
  const openSelfDev = useStore((s) => s.openSelfDev);
  const currentConv = useStore((s) => s.currentConv);
  const selfDevActive = !!(currentConv && currentConv.selfDev);

  useEffect(() => {
    (async () => {
      if (!window.agent) return;
      setEnv(await window.agent.envInfo());
      setCfg(await window.agent.getConfig());
    })();
  }, []);

  return (
    <Flex align="center" gap={12} style={{ width: '100%' }}>
      <Tooltip title="双击进入「开发 msg-agent」">
        <Text
          strong
          onDoubleClick={openSelfDev}
          style={{
            fontSize: 15, cursor: 'pointer', userSelect: 'none', padding: '2px 8px', borderRadius: 6,
            border: selfDevActive ? '1px solid var(--ant-color-primary)' : '1px solid transparent',
            background: selfDevActive ? 'var(--ant-color-primary-bg)' : 'transparent',
            transition: 'background .15s, border-color .15s',
          }}
        >
          <span style={{ color: 'var(--ant-color-primary)' }}>msg</span>-agent
          {selfDevActive ? <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--ant-color-primary)', marginLeft: 6 }}>🛠 开发中</span> : null}
        </Text>
      </Tooltip>
      <Badge status={env ? (env.fallback ? 'warning' : 'success') : 'default'} title={env ? (env.fallback ? 'PATH 兜底' : 'PATH 已就绪') : ''} />
      <div style={{ flex: 1 }} />
      <Tag color="blue">{cfg ? `模式: ${MODE_PILL[cfg.execMode] || cfg.execMode}` : '模式: 加载中…'}</Tag>
      <Button type={settingsOpen ? 'primary' : 'default'} icon={<SettingOutlined />} onClick={onToggleSettings}>设置</Button>
    </Flex>
  );
}
