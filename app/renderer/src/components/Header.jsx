import React, { useEffect, useState } from 'react';
import { Flex, Badge, Button, Tooltip } from 'antd';
import { SettingOutlined, ThunderboltFilled } from '@ant-design/icons';
import { useStore } from '../store.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';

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
    <Flex className="product-header" align="center" gap={12} style={{ width: '100%' }}>
      <Tooltip title="双击进入「开发 msg-agent」">
        <span
          className={`product-brand${selfDevActive ? ' is-active' : ''}`}
          onDoubleClick={openSelfDev}
          style={{ cursor: 'pointer', userSelect: 'none' }}
        >
          <span className="product-mark"><ThunderboltFilled /></span>
          <span className="product-name-wrap">
            <span className="product-name">msg-agent</span>
            <span className="product-tagline">Agent Command Center</span>
          </span>
          {selfDevState ? <StatusBadge state={selfDevState} showDot={false} /> : null}
        </span>
      </Tooltip>
      <span className="environment-pill" title={env ? (env.fallback ? 'PATH 兜底' : 'PATH 已就绪') : '正在检查运行环境'}>
        <Badge status={env ? (env.fallback ? 'warning' : 'success') : 'default'} />
        {env ? (env.fallback ? '兼容环境' : '系统就绪') : '检查中'}
      </span>
      <div style={{ flex: 1 }} />
      <Button className="header-settings-button" type={settingsOpen ? 'primary' : 'default'} icon={<SettingOutlined />} onClick={onToggleSettings}>设置</Button>
    </Flex>
  );
}
