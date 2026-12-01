import React, { useCallback, useEffect, useState } from 'react';
import { App, Badge, Button, Flex, Typography } from 'antd';
import { CloudDownloadOutlined, SyncOutlined } from '@ant-design/icons';
import { cancelRuntimeUpdate, getRuntimeUpdate, readRuntimeStatus, subscribeRuntimeUpdate, updateRuntime } from '../utils/runtimeInstall.jsx';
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

  const load = useCallback(async (refresh) => {
    setChecking(true);
    try {
      setStatus(await readRuntimeStatus(runtimeId, { refresh }));
    } catch (_error) {
      setStatus(null);
    } finally {
      setChecking(false);
    }
  }, [runtimeId]);

  useEffect(() => { load(false); }, [load]);

  useEffect(() => subscribeRuntimeUpdate((id, next) => {
    if (id !== runtimeId) return;
    setUpdate(next);
    if (!next) load(false);
  }), [runtimeId, load]);

  const name = label || status?.label || runtimeId;
  const percent = update ? installPercent(update.progress) : 0;
  const version = checking && !status
    ? '检测中…'
    : !status
      ? '检测失败'
      : status.supported === false
        ? '当前平台不支持'
        : status.installed
          ? (status.version || '已安装')
          : '未安装';

  return (
    <Flex className="settings-engine-runtime" align="center" gap={8}>
      <Badge status={statusBadge(status)} />
      <Text>{name}</Text>
      <Text type={status?.installed ? undefined : 'secondary'} className="settings-engine-runtime-version" title={update?.progress?.step || undefined}>
        {version}{update ? ` · ${update.action}中 ${percent}%` : ''}
      </Text>
      <Button
        size="small"
        type="text"
        icon={<SyncOutlined spin={checking} />}
        disabled={checking || Boolean(update)}
        onClick={() => load(true)}
      >
        检测
      </Button>
      <Button
        size="small"
        type="text"
        icon={<CloudDownloadOutlined />}
        disabled={checking || status?.supported === false}
        loading={Boolean(update)}
        onClick={async () => { const updated = await updateRuntime(runtimeId, { message }); if (updated) setStatus(updated); }}
      >
        {status?.installed ? '更新' : '安装'}
      </Button>
      {update ? <Button size="small" type="text" danger onClick={() => cancelRuntimeUpdate(runtimeId)}>取消</Button> : null}
    </Flex>
  );
}
