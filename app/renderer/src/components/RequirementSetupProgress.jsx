import React from 'react';
import { Flex, Progress, Typography } from 'antd';

const SETUP_STATUS = Object.freeze({ SUCCESS: 'success', ERROR: 'error' });

export default function RequirementSetupProgress({ progress }) {
  if (!progress) return null;
  const status = progress.status === SETUP_STATUS.ERROR ? 'exception'
    : progress.status === SETUP_STATUS.SUCCESS && progress.progress === 100 ? 'success' : 'active';
  return <Flex vertical gap={6} aria-label="工作区初始化进度" style={{ width: '100%' }}>
    <Progress percent={progress.progress} status={status} size="small" />
    <Typography.Text>{progress.repositoryName ? `${progress.repositoryName} · ` : ''}{progress.message}</Typography.Text>
    {progress.detail && <Typography.Text type="secondary" ellipsis={{ tooltip: progress.detail }}>{progress.detail}</Typography.Text>}
  </Flex>;
}
