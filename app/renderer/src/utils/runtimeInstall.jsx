import React from 'react';
import { Progress, Typography } from 'antd';
import { downloadDetail, installPercent } from './installProgress.js';

const { Text } = Typography;
const RUNTIME_IDS = Object.freeze(['claude', 'codex', 'deepseek', 'joycode']);
const runtimeState = new Map();
let initializationPromise = null;
let initializationError = null;

function cacheRuntimeStatus(status) {
  for (const runtime of status?.runtimes || []) {
    runtimeState.set(runtime.id, runtime);
  }
}

export async function refreshRuntimeStatus(runtimeIds) {
  const status = await window.agent.runtimeStatus(runtimeIds);
  cacheRuntimeStatus(status);
  return status;
}

export function initializeRuntimeStatus() {
  if (initializationPromise) return initializationPromise;
  initializationPromise = window.agent.runtimeStatus(RUNTIME_IDS)
    .then((status) => {
      cacheRuntimeStatus(status);
      initializationError = null;
      return status;
    })
    .catch((error) => {
      initializationError = error;
      return null;
    });
  return initializationPromise;
}

function RuntimeInstallProgress({ label, progress, action = '准备' }) {
  const percent = installPercent(progress);
  const detail = downloadDetail(progress);
  return (
    <div>
      <div style={{ marginBottom: 14 }}>正在{action}：{label}</div>
      <Progress percent={percent} status={progress?.status === 'failed' ? 'exception' : 'active'} />
      <Text type="secondary">{progress?.step || '准备安装…'}</Text>
      {detail ? <div><Text type="secondary">{detail}</Text></div> : null}
    </div>
  );
}

// 设置页按引擎展示版本：优先用缓存，refresh 时重新执行 --version 检测。
export async function readRuntimeStatus(runtimeId, { refresh = false } = {}) {
  if (refresh) await refreshRuntimeStatus([runtimeId]);
  else await initializeRuntimeStatus();
  return runtimeState.get(runtimeId) || null;
}

// 更新引擎：无论是否已安装都重新执行安装命令拉取最新版本。
export function updateRuntime(runtimeId, { modal, message }) {
  const cached = runtimeState.get(runtimeId);
  const label = cached?.label || runtimeId;
  if (cached?.supported === false) {
    message.error(cached.error || `${label} 当前平台暂不支持`);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      resolve(status);
    };
    const prompt = modal.confirm({
      title: `更新 ${label}`,
      content: cached?.installed
        ? `当前版本 ${cached.version || '未知'}，确认后将重新安装并升级到最新版本。`
        : `未检测到 ${label}，确认后将安装最新版本。`,
      okText: '立即更新',
      cancelText: '取消',
      centered: true,
      onCancel: () => finish(null),
      onOk: async () => {
        prompt.update({
          content: <RuntimeInstallProgress action="更新" label={label} progress={{ percent: 0, step: '准备更新…' }} />,
          okButtonProps: { loading: true, disabled: true },
          cancelButtonProps: { disabled: true },
        });
        const removeProgress = window.agent.onRuntimeInstallProgress?.((progress) => {
          if (progress?.id !== runtimeId) return;
          prompt.update({ content: <RuntimeInstallProgress action="更新" label={label} progress={progress} /> });
        });
        try {
          const result = await window.agent.updateRuntimes([runtimeId]);
          await refreshRuntimeStatus([runtimeId]);
          const status = runtimeState.get(runtimeId);
          if (!status?.installed) {
            modal.error({
              title: '更新失败',
              content: result?.error || `${label} 更新失败，请检查网络与本机运行环境后重试。`,
              centered: true,
            });
            finish(status || null);
            return;
          }
          message.success(`${label} 已更新至 ${status.version || '最新版本'}`);
          finish(status);
        } catch (error) {
          modal.error({
            title: '更新失败',
            content: error?.message || `${label} 更新失败，请稍后重试。`,
            centered: true,
          });
          finish(null);
        } finally {
          removeProgress?.();
        }
      },
    });
  });
}

export async function ensureRuntime(runtimeId, { modal, message }) {
  await initializeRuntimeStatus();
  let cached = runtimeState.get(runtimeId);
  if (cached?.installed) return true;
  if (cached?.supported === false) {
    message.error(cached.error || `${cached.label || runtimeId} 当前平台暂不支持`);
    return false;
  }
  try {
    await refreshRuntimeStatus([runtimeId]);
    cached = runtimeState.get(runtimeId);
    if (cached?.installed) return true;
    if (cached?.supported === false) {
      message.error(cached.error || `${cached.label || runtimeId} 当前平台暂不支持`);
      return false;
    }
  } catch (error) {
    initializationError = error;
  }
  if (!cached) {
    message.error(`运行时检测失败：${initializationError?.message || '未知错误'}`);
    return false;
  }

  const label = cached.label || runtimeId;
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
        const latest = await refreshRuntimeStatus([runtimeId]);
        if (latest?.missing?.includes(runtimeId)) {
          modal.error({
            title: '安装失败',
              content: result?.error || `${label} 仍不可用，请检查网络与本机运行环境后重试。`,
              centered: true,
            });
            finish(false);
            return;
          }
          cacheRuntimeStatus(latest);
          message.success(`${label} 已安装`);
          finish(true);
        } catch (error) {
          modal.error({
            title: '安装失败',
            content: error?.message || `${label} 安装失败，请稍后重试。`,
            centered: true,
          });
          finish(false);
        } finally {
          removeProgress?.();
        }
      },
    });
  });
}
