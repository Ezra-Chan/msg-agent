import React, { useEffect, useState } from 'react';
import { Flex, Badge, Tag, Button, Tooltip } from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';

const MODE_PILL = { dryRun: '只路由', readonly: '只读执行', full: '含写操作' };

// 顶栏内容:logo(双击进入开发 msg-agent) + selfDev 会话状态 + 环境状态 + 模式标签 + 设置入口。
export default function Header({ onToggleSettings, settingsOpen }) {
  const [env, setEnv] = useState(null);
  const [cfg, setCfg] = useState(null);
  const openSelfDev = useStore((s) => s.openSelfDev);
  const currentConv = useStore((s) => s.currentConv);
  const convs = useStore((s) => s.convs);
  const runningByConv = useStore((s) => s.runningByConv);
  const selfDevActive = !!(currentConv && currentConv.selfDev);

  // selfDev 会话状态:从收件箱摘要里找 selfDev 那条(全局唯一)，叠加内存 running 派生状态。
  // 从没进过开发会话(摘要里没有)则不显示状态点。空会话(无 lastStatus)显示“未执行”。
  const selfDevConv = (convs || []).find((c) => c.selfDev);
  const selfDevState = selfDevConv
    ? deriveState(!!runningByConv[selfDevConv.id], selfDevConv.lastStatus, true)
    : null;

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
        <span
          onDoubleClick={openSelfDev}
          style={{
            fontSize: 15, fontWeight: 600, cursor: 'pointer', userSelect: 'none', padding: '3px 8px', borderRadius: 6,
            display: 'inline-flex', alignItems: 'center', gap: 8, lineHeight: 1,
            border: selfDevActive ? '1px solid var(--ant-color-primary)' : '1px solid transparent',
            background: selfDevActive ? 'var(--ant-color-primary-bg)' : 'transparent',
            transition: 'background .15s, border-color .15s',
          }}
        >
          <span style={{ lineHeight: 1 }}><span style={{ color: 'var(--ant-color-primary)' }}>msg</span>-agent</span>
          {selfDevState ? <StatusBadge state={selfDevState} showDot={false} /> : null}
        </span>
      </Tooltip>
      <Badge status={env ? (env.fallback ? 'warning' : 'success') : 'default'} title={env ? (env.fallback ? 'PATH 兜底' : 'PATH 已就绪') : ''} />
      <div style={{ flex: 1 }} />
      <Tag color="blue">{cfg ? `模式: ${MODE_PILL[cfg.execMode] || cfg.execMode}` : '模式: 加载中…'}</Tag>
      <Button type={settingsOpen ? 'primary' : 'default'} icon={<SettingOutlined />} onClick={onToggleSettings}>设置</Button>
    </Flex>
  );
}
