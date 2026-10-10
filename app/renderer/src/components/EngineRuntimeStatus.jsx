import React, { useCallback, useEffect, useState } from 'react';
import { App, Badge, Button, Flex, Typography } from 'antd';
import { CloudDownloadOutlined, SyncOutlined } from '@ant-design/icons';
import { readRuntimeStatus, updateRuntime } from '../utils/runtimeInstall.jsx';

const { Text } = Typography;

function statusBadge(status) {
  if (!status) return 'default';
  if (status.supported === false) return 'warning';
  return status.installed ? 'success' : 'default';
}

// 设置-执行：每个引擎一行版本状态，可重新检测，也可更新到最新版本。
export default function EngineRuntimeStatus({ runtimeId, label }) {
  const { modal, message } = App.useApp();
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(true);
  const [updating, setUpdating] = useState(false);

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

  const name = label || status?.label || runtimeId;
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
      <Text type={status?.installed ? undefined : 'secondary'} className="settings-engine-runtime-version">{version}</Text>
      <Button
        size="small"
        type="text"
        icon={<SyncOutlined spin={checking} />}
        disabled={checking || updating}
        onClick={() => load(true)}
      >
        检测
      </Button>
      <Button
        size="small"
        type="text"
        icon={<CloudDownloadOutlined />}
        disabled={checking || updating || status?.supported === false}
        loading={updating}
        onClick={async () => {
          setUpdating(true);
          try {
            const updated = await updateRuntime(runtimeId, { modal, message });
            if (updated) setStatus(updated);
          } finally {
            setUpdating(false);
          }
        }}
      >
        {status?.installed ? '更新' : '安装'}
      </Button>
    </Flex>
  );
}
