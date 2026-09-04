import React, { useEffect, useState } from 'react';
import { Flex, Button, Tooltip } from 'antd';
import { BarChartOutlined, GlobalOutlined, SettingOutlined, ThunderboltFilled } from '@ant-design/icons';
import { useStore } from '../store.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';
import { fmtTokens } from '../utils/format.js';
import BackgroundTerminals from './BackgroundTerminals.jsx';

export default function Header({ browserEnabled, browserOpen, onToggleBrowser, onToggleSettings, onOpenMetrics, settingsOpen }) {
  const openSelfDev = useStore((state) => state.openSelfDev);
  const currentConv = useStore((state) => state.currentConv);
  const convs = useStore((state) => state.convs);
  const runningByConv = useStore((state) => state.runningByConv);
  const taskStageById = useStore((state) => state.taskStageById);
  const [selfDevEnabled, setSelfDevEnabled] = useState(false);
  const [todayTokens, setTodayTokens] = useState(0);

  useEffect(() => {
    window.agent.getCapabilities()
      .then((value) => setSelfDevEnabled(value?.edition === 'owner' && value?.selfDev === true))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    let midnightTimer;
    const loadTodayTokens = () => {
      window.agent.getMetrics(1)
        .then((metrics) => {
          const usage = metrics?.todayTokenUsage;
          if (active) setTodayTokens((usage?.input || 0) + (usage?.output || 0));
        })
        .catch(() => {});
    };
    const scheduleMidnightRefresh = () => {
      window.clearTimeout(midnightTimer);
      const now = new Date();
      const nextMidnight = new Date(now);
      nextMidnight.setHours(24, 0, 0, 0);
      midnightTimer = window.setTimeout(() => {
        loadTodayTokens();
        scheduleMidnightRefresh();
      }, nextMidnight.getTime() - now.getTime());
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      loadTodayTokens();
      scheduleMidnightRefresh();
    };
    loadTodayTokens();
    scheduleMidnightRefresh();
    window.addEventListener('metrics:updated', loadTodayTokens);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active = false;
      window.clearTimeout(midnightTimer);
      window.removeEventListener('metrics:updated', loadTodayTokens);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, []);

  const selfDevActive = selfDevEnabled && !!currentConv?.selfDev;
  const selfDevConv = selfDevEnabled ? (convs || []).find((conversation) => conversation.selfDev) : null;
  const selfDevState = selfDevConv
    ? deriveState(!!runningByConv[selfDevConv.id], selfDevConv.lastStatus, true, taskStageById[runningByConv[selfDevConv.id]])
    : null;

  const brand = (
    <span
      className={`product-brand${selfDevActive ? ' is-active' : ''}`}
      onDoubleClick={selfDevEnabled ? openSelfDev : undefined}
      style={{ cursor: selfDevEnabled ? 'pointer' : 'default', userSelect: 'none' }}
    >
      <span className="product-mark"><ThunderboltFilled /></span>
      <span className="product-name-wrap">
        <span className="product-name">msg-agent</span>
        <span className="product-tagline">Agent Command Center</span>
      </span>
      {selfDevState && selfDevState !== 'done' ? <StatusBadge state={selfDevState} showDot={false} /> : null}
    </span>
  );

  return (
    <Flex className="product-header" align="center" gap={12} style={{ width: '100%' }}>
      {selfDevEnabled ? <Tooltip title="双击进入「开发 msg-agent」">{brand}</Tooltip> : brand}
      <div style={{ flex: 1 }} />
      <BackgroundTerminals />
      {browserEnabled && <Button className="header-browser-button" type={browserOpen ? 'primary' : 'default'} icon={<GlobalOutlined />} onClick={onToggleBrowser}>浏览器</Button>}
      <Tooltip title="查看今日 Token 明细">
        <Button className="header-token-button" icon={<BarChartOutlined />} onClick={onOpenMetrics}>
          今日 {fmtTokens(todayTokens)} Token
        </Button>
      </Tooltip>
      <Button className="header-settings-button" type={settingsOpen ? 'primary' : 'default'} icon={<SettingOutlined />} onClick={onToggleSettings}>设置</Button>
    </Flex>
  );
}
