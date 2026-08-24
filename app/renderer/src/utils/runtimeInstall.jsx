import React from 'react';
import { Progress, Typography } from 'antd';
import { downloadDetail, installPercent } from './installProgress.js';

const { Text } = Typography;
const readyRuntimeIds = new Set();

function RuntimeInstallProgress({ label, progress }) {
  const percent = installPercent(progress);
  const detail = downloadDetail(progress);
  return (
    <div>
      <div style={{ marginBottom: 14 }}>正在准备：{label}</div>
      <Progress percent={percent} status={progress?.status === 'failed' ? 'exception' : 'active'} />
      <Text type="secondary">{progress?.step || '准备安装…'}</Text>
      {detail ? <div><Text type="secondary">{detail}</Text></div> : null}
    </div>
  );
}

export async function ensureRuntime(runtimeId, { modal, message }) {
  if (readyRuntimeIds.has(runtimeId)) return true;
  let status;
  try {
    status = await window.agent.runtimeStatus([runtimeId]);
  } catch (error) {
    message.error(`运行时检测失败：${error?.message || '未知错误'}`);
    return false;
  }
  if (!status?.missing?.includes(runtimeId)) {
    readyRuntimeIds.add(runtimeId);
    return true;
  }

  const label = status.runtimes?.find((runtime) => runtime.id === runtimeId)?.label || runtimeId;
  return new Promise((resolve) => {
    let settled = false;
    let prompt;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    prompt = modal.confirm({
      title: `需要安装 ${label}`,
      content: `未检测到 ${label}。确认后将自动下载安装，安装过程可能需要几分钟。`,
      okText: '立即安装',
      cancelText: '暂不安装',
      centered: true,
      onCancel: () => finish(false),
      onOk: async () => {
        prompt.update({
          content: <RuntimeInstallProgress label={label} progress={{ percent: 0, step: '准备安装…' }} />,
          okButtonProps: { loading: true, disabled: true },
          cancelButtonProps: { disabled: true },
        });
        const removeProgress = window.agent.onRuntimeInstallProgress?.((progress) => {
          if (progress?.id !== runtimeId) return;
          prompt.update({ content: <RuntimeInstallProgress label={label} progress={progress} /> });
        });
        try {
          const result = await window.agent.installRuntimes([runtimeId]);
          const latest = result?.ok ? await window.agent.runtimeStatus([runtimeId]) : null;
          if (!result?.ok || latest?.missing?.includes(runtimeId)) {
            modal.error({ title: '安装失败', content: result?.error || `${label} 仍不可用，请检查网络与本机运行环境后重试。`, centered: true });
            finish(false);
            return;
          }
          readyRuntimeIds.add(runtimeId);
          message.success(`${label} 已准备就绪`);
          finish(true);
        } catch (error) {
          modal.error({ title: '安装失败', content: error?.message || '安装失败，请稍后重试。', centered: true });
          finish(false);
        } finally {
          removeProgress?.();
        }
      },
    });
  });
}
