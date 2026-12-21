import React, { useCallback, useEffect, useState } from 'react';
import { App, Badge, Button, Flex, Typography } from 'antd';
import { CloudDownloadOutlined, SyncOutlined } from '@ant-design/icons';
import { cancelRuntimeUpdate, checkRuntimeUpdate, getRuntimeUpdate, readRuntimeStatus, subscribeRuntimeUpdate, updateRuntime } from '../utils/runtimeInstall.jsx';
import { installPercent } from '../utils/installProgress.js';

const { Text } = Typography;

function statusBadge(status) {
  if (!status) return 'default';
  if (status.supported === false) return 'warning';
  return status.installed ? 'success' : 'default';
}

// 设置-执行：每个引擎一行版本状态，可重新检测，也可更新到最新版本。
export default function EngineRuntimeStatus({ runtimeId, label }) {
  const { message } = App.useApp();
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(true);
  const [update, setUpdate] = useState(() => getRuntimeUpdate(runtimeId));

  const load = useCallback(async () => {
    setChecking(true);
    try {
      setStatus(await readRuntimeStatus(runtimeId));
    } catch (_error) {
      setStatus(null);
    } finally {
      setChecking(false);
    }
  }, [runtimeId]);

  const detectUpdate = useCallback(async () => {
    setChecking(true);
    try {
      const next = await checkRuntimeUpdate(runtimeId);
      const name = label || next?.label || runtimeId;
      setStatus(next);
      if (!next) message.error(`${name} 检测失败：未返回运行时信息`);
      else if (next.supported === false) message.warning(next.error || `${name} 当前平台不支持`);
      else if (!next.installed) message.warning(`未检测到 ${name}`);
      else if (next.updateCheckError) message.error(`${name} 检查最新版本失败：${next.updateCheckError}`);
      else if (next.hasUpdate) message.info(`${name} 发现新版本 ${next.latestVersion}（当前 ${next.version || '未知'}）`);
      else message.success(`${name} 当前版本 ${next.version || '未知'}，已是最新版本`);
    } catch (error) {
      setStatus(null);
      message.error(`${label || runtimeId} 检测更新失败：${error?.message || '未知错误'}`);
    } finally {
      setChecking(false);
    }
  }, [runtimeId, label, message]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => subscribeRuntimeUpdate((id, next) => {
    if (id !== runtimeId) return;
    setUpdate(next);
    if (!next) load();
  }), [runtimeId, load]);

  const name = label || status?.label || runtimeId;
  const percent = update ? installPercent(update.progress) : 0;
  const canUpdate = status?.installed && status?.hasUpdate === true;
  const canCheckUpdates = status?.supportsUpdateCheck !== false;
  const canInstall = status && status.supported !== false && status.supportsInstall !== false && !status.installed;
  const version = checking && !status
    ? '检测中…'
    : !status
      ? '检测失败'
      : status.supported === false
        ? '当前平台不支持'
        : status.installed
          ? `${status.version || '已安装'}${status.latestVersion ? (status.hasUpdate ? ` → ${status.latestVersion}` : ' · 已是最新') : ''}`
          : '未安装';

  return (
    <Flex className="settings-engine-runtime" align="center" gap={8}>
      <Badge status={statusBadge(status)} />
      <Text>{name}</Text>
      <Text type={status?.installed ? undefined : 'secondary'} className="settings-engine-runtime-version" title={update?.progress?.step || undefined}>
        {version}{update ? ` · ${update.action}中 ${percent}%` : ''}
      </Text>
      {canCheckUpdates ? (
        <Button
          size="small"
          type="text"
          icon={<SyncOutlined spin={checking} />}
          disabled={checking || Boolean(update)}
          onClick={detectUpdate}
        >
          检测更新
        </Button>
      ) : null}
      {canUpdate || canInstall ? (
        <Button
          size="small"
          type="text"
          icon={<CloudDownloadOutlined />}
          disabled={checking || Boolean(update)}
          loading={Boolean(update)}
          onClick={async () => {
            const previous = status;
            const updated = await updateRuntime(runtimeId, { message });
            if (!updated) return;
            setStatus(previous?.hasUpdate && updated.version === previous.version
              ? { ...updated, latestVersion: previous.latestVersion, hasUpdate: true, upToDate: false }
              : updated);
          }}
        >
          {canUpdate ? '更新' : '安装'}
        </Button>
      ) : null}
      {update ? <Button size="small" type="text" danger onClick={() => cancelRuntimeUpdate(runtimeId)}>取消</Button> : null}
    </Flex>
  );
}
