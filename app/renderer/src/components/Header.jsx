import React, { useEffect, useState } from 'react';
import { App as AntApp, Avatar, Badge, Flex, Button, Progress, Tooltip, Typography } from 'antd';
import { BarChartOutlined, GlobalOutlined, SettingOutlined, ThunderboltFilled } from '@ant-design/icons';
import { useStore } from '../store.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';
import { fmtTokens } from '../utils/format.js';
import {
  UPDATE_CHECK_CACHE_KEY,
  UPDATE_CHECK_INTERVAL_MS,
  updateCheckPeriodKey,
} from '../utils/dailyUpdate.mjs';
import BackgroundTerminals from './BackgroundTerminals.jsx';
import { confirmUpdate } from './UpdateNotes.jsx';

const { Text } = Typography;
const HIDDEN_BRAND_STATES = new Set(['done', 'idle']);
export default function Header({ user, browserEnabled, browserOpen, onToggleBrowser, onToggleSettings, onOpenMetrics, settingsOpen, children, onOpenConversations, conversationsActive }) {
  const { modal, message } = AntApp.useApp();
  const openSelfDev = useStore((state) => state.openSelfDev);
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
    let periodicTimer;
    let announcedVersion = null;
    const checkDailyUpdate = async () => {
      if (document.visibilityState === 'hidden' || checking) return;
      checking = true;
      try {
        const env = await window.agent.envInfo().catch(() => null);
        const buildIdentity = [env?.version, env?.commit].filter(Boolean).join('@');
        const today = updateCheckPeriodKey(new Date(), buildIdentity);
        const cached = JSON.parse(localStorage.getItem(UPDATE_CHECK_CACHE_KEY) || 'null');
        if (cached?.date === today) {
          if (active) {
            const available = cached.info?.hasUpdate ? cached.info : null;
            setUpdateInfo(available);
            if (available && announcedVersion !== (available.latestVersion || available.remoteCommit)) {
              announcedVersion = available.latestVersion || available.remoteCommit;
              const versionLabel = available.latestVersion || `main@${String(available.remoteCommit || '').slice(0, 7)}`;
              message.info(`发现新版本 ${versionLabel}，可点击顶部“有更新”立即安装`, 8);
            }
          }
          return;
        }
        const info = await window.agent.checkUpdate();
        const available = info?.hasUpdate ? info : null;
        if (info?.sourceOk === false) localStorage.removeItem(UPDATE_CHECK_CACHE_KEY);
        else localStorage.setItem(UPDATE_CHECK_CACHE_KEY, JSON.stringify({ date: today, info: available }));
        if (active) {
          setUpdateInfo(available);
        if (available && announcedVersion !== (available.latestVersion || available.remoteCommit)) {
          announcedVersion = available.latestVersion || available.remoteCommit;
          const versionLabel = available.latestVersion || `main@${String(available.remoteCommit || '').slice(0, 7)}`;
          message.info(`发现新版本 ${versionLabel}，可点击顶部“有更新”立即安装`, 8);
          }
        }
      } catch (_) {
        localStorage.removeItem(UPDATE_CHECK_CACHE_KEY);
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
    periodicTimer = window.setInterval(checkDailyUpdate, UPDATE_CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', checkWhenVisible);
    return () => {
      active = false;
      window.clearTimeout(midnightTimer);
      window.clearInterval(periodicTimer);
      document.removeEventListener('visibilitychange', checkWhenVisible);
    };
  }, []);

  // 先弹窗展示本次更新内容，确认后才开始装。
  const promptUpdate = () => {
    if (updating || !updateInfo?.hasUpdate) return;
    confirmUpdate(modal, updateInfo, performUpdate);
  };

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
      localStorage.removeItem(UPDATE_CHECK_CACHE_KEY);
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

  const selfDevConv = selfDevEnabled ? (convs || []).find((conversation) => conversation.selfDev) : null;
  const selfDevState = selfDevConv
    ? deriveState(!!runningByConv[selfDevConv.id], selfDevConv.lastStatus, true, taskStageById[runningByConv[selfDevConv.id]])
    : null;

  const brand = (
    <button
      type="button"
      role="tab"
      aria-selected={conversationsActive}
      aria-label="切换到会话页签"
      className={`product-brand${conversationsActive ? ' is-active' : ''}`}
      onClick={onOpenConversations}
      onDoubleClick={selfDevEnabled ? openSelfDev : undefined}
      style={{ cursor: 'pointer', userSelect: 'none' }}
    >
      <span className="product-mark"><ThunderboltFilled /></span>
      <span className="product-name-wrap">
        <span className="product-name">msg-agent</span>
      </span>
      {selfDevState && !HIDDEN_BRAND_STATES.has(selfDevState) ? <StatusBadge state={selfDevState} showDot={false} /> : null}
      {Object.values(runningByConv).filter(Boolean).length > 0 && <Badge count={Object.values(runningByConv).filter(Boolean).length} color="blue" title="正在运行的会话" />}
    </button>
  );

  return (
    <Flex className="product-header" align="center" gap={6} style={{ width: '100%' }}>
      <Flex align="center" gap={6}>
        <Tooltip title={selfDevEnabled ? '点击切换到会话页签 · 双击开发 msg-agent' : '切换到会话页签'}>{brand}</Tooltip>
        {updateInfo?.hasUpdate ? (
          <Tooltip title={`发现新版本 ${updateInfo.latestVersion || ''}，点击更新`}>
            <Button className="header-update-button" type="primary" ghost size="small" loading={updating} onClick={promptUpdate}>有更新</Button>
          </Tooltip>
        ) : null}
      </Flex>
      {children}
      <div className="header-drag-space" title="拖动窗口 · 双击最大化或还原" onDoubleClick={() => window.agent.toggleMaximize()} />
      <BackgroundTerminals />
      {!children && browserEnabled && <Button className="header-browser-button" type={browserOpen ? 'primary' : 'default'} icon={<GlobalOutlined />} onClick={onToggleBrowser}>浏览器</Button>}
      <Tooltip title="查看今日 Token 明细">
        <Button className="header-token-button" icon={<BarChartOutlined />} onClick={onOpenMetrics}>
          {fmtTokens(todayTokens)}
        </Button>
      </Tooltip>
      <Tooltip title={[user?.name, user?.department].filter(Boolean).join(' · ')} >{user && <Avatar className="header-user-avatar" size={26} src={user.avatarUrl || undefined}>{(user.name || user.erp || '').slice(0, 1)}</Avatar>}</Tooltip>
      <Tooltip title="设置"><Button aria-label="设置" className="header-settings-button" type={settingsOpen ? 'primary' : 'default'} icon={<SettingOutlined />} onClick={onToggleSettings} /></Tooltip>
    </Flex>
  );
}
