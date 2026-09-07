import React, { useEffect, useState } from 'react';
import { App as AntApp, Flex, Button, Progress, Tooltip, Typography } from 'antd';
import { BarChartOutlined, GlobalOutlined, SettingOutlined, ThunderboltFilled } from '@ant-design/icons';
import { useStore } from '../store.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';
import { fmtTokens } from '../utils/format.js';
import BackgroundTerminals from './BackgroundTerminals.jsx';

const { Text } = Typography;
const DAILY_UPDATE_CHECK_KEY = 'lastDailyUpdateCheck';

function localDateKey(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

export default function Header({ browserEnabled, browserOpen, onToggleBrowser, onToggleSettings, onOpenMetrics, settingsOpen }) {
  const { modal, message } = AntApp.useApp();
  const openSelfDev = useStore((state) => state.openSelfDev);
  const currentConv = useStore((state) => state.currentConv);
  const convs = useStore((state) => state.convs);
  const runningByConv = useStore((state) => state.runningByConv);
  const taskStageById = useStore((state) => state.taskStageById);
  const [selfDevEnabled, setSelfDevEnabled] = useState(false);
  const [todayTokens, setTodayTokens] = useState(0);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    window.agent.getCapabilities()
      .then((value) => setSelfDevEnabled(value?.edition === 'owner' && value?.selfDev === true))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    let checking = false;
    let midnightTimer;
    const checkDailyUpdate = async () => {
      if (document.visibilityState === 'hidden' || checking) return;
      const today = localDateKey();
      try {
        const cached = JSON.parse(localStorage.getItem(DAILY_UPDATE_CHECK_KEY) || 'null');
        if (cached?.date === today) {
          if (active) setUpdateInfo(cached.info?.hasUpdate ? cached.info : null);
          return;
        }
      } catch (_) {
      }
      checking = true;
      try {
        const info = await window.agent.checkUpdate();
        const available = info?.hasUpdate ? info : null;
        localStorage.setItem(DAILY_UPDATE_CHECK_KEY, JSON.stringify({ date: today, info: available }));
        if (active) setUpdateInfo(available);
      } catch (_) {
        localStorage.setItem(DAILY_UPDATE_CHECK_KEY, JSON.stringify({ date: today, info: null }));
      } finally {
        checking = false;
      }
    };
    const scheduleMidnightCheck = () => {
      window.clearTimeout(midnightTimer);
      const now = new Date();
      const nextMidnight = new Date(now);
      nextMidnight.setHours(24, 0, 0, 0);
      midnightTimer = window.setTimeout(() => {
        checkDailyUpdate();
        scheduleMidnightCheck();
      }, nextMidnight.getTime() - now.getTime());
    };
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') checkDailyUpdate();
    };

    checkDailyUpdate();
    scheduleMidnightCheck();
    document.addEventListener('visibilitychange', checkWhenVisible);
    return () => {
      active = false;
      window.clearTimeout(midnightTimer);
      document.removeEventListener('visibilitychange', checkWhenVisible);
    };
  }, []);

  const performUpdate = async () => {
    if (updating || !updateInfo?.hasUpdate) return;
    let progress = { step: '等待下载…', percent: 0 };
    let prompt;
    const renderContent = () => (
      <div>
        <div style={{ marginBottom: 12 }}>正在更新到{updateInfo.latestVersion ? ` ${updateInfo.latestVersion}` : '最新版本'}…</div>
        {updateInfo.channel === 'release' ? <Progress percent={progress.percent || 0} size="small" status="active" /> : null}
        <Text type="secondary">{progress.step}</Text>
      </div>
    );

    setUpdating(true);
    prompt = modal.info({
      title: '正在更新',
      content: renderContent(),
      footer: null,
      centered: true,
      closable: false,
      maskClosable: false,
    });
    const removeProgress = window.agent?.onUpdateProgress?.((nextProgress) => {
      progress = nextProgress || progress;
      prompt?.update({ content: renderContent() });
    });
    try {
      const result = await window.agent.performUpdate();
      if (result?.canceled) {
        prompt.destroy();
        return;
      }
      if (!result?.ok) {
        prompt.destroy();
        message.error(`更新失败：${result?.reason || result?.error || '未知错误'}`);
        return;
      }
      localStorage.removeItem(DAILY_UPDATE_CHECK_KEY);
      message.success('更新已准备完成，应用即将重启');
    } catch (error) {
      prompt.destroy();
      message.error(`更新失败：${error.message || '未知错误'}`);
    } finally {
      removeProgress?.();
      setUpdating(false);
    }
  };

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
      <Flex align="center" gap={6}>
        {selfDevEnabled ? <Tooltip title="双击进入「开发 msg-agent」">{brand}</Tooltip> : brand}
        {updateInfo?.hasUpdate ? (
          <Tooltip title={`发现新版本 ${updateInfo.latestVersion || ''}，点击更新`}>
            <Button className="header-update-button" type="primary" ghost size="small" loading={updating} onClick={performUpdate}>有更新</Button>
          </Tooltip>
        ) : null}
      </Flex>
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
