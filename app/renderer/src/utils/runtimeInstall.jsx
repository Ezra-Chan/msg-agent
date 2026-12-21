import React from 'react';
import { Progress, Typography } from 'antd';
import { downloadDetail, installPercent } from './installProgress.js';

const { Text } = Typography;
const RUNTIME_IDS = Object.freeze(['claude', 'codex', 'deepseek', 'joycode', 'codebuddy']);
const runtimeState = new Map();
const runningUpdates = new Map();
const updateListeners = new Set();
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

export async function checkRuntimeUpdate(runtimeId) {
  const status = await window.agent.checkRuntimeUpdates([runtimeId]);
  if (status?.ok === false) throw new Error(status.error || '检查最新版本失败');
  cacheRuntimeStatus(status);
  return runtimeState.get(runtimeId) || null;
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

function publishRuntimeUpdate(runtimeId, patch) {
  const current = runningUpdates.get(runtimeId);
  if (!current) return;
  const next = patch === null ? null : { ...current, ...patch };
  if (next) runningUpdates.set(runtimeId, next);
  else runningUpdates.delete(runtimeId);
  for (const listener of updateListeners) listener(runtimeId, next);
}

// 引擎更新在后台执行：设置页只订阅进度，不再用确认弹窗占住界面，用户可以继续使用其他功能。
export function getRuntimeUpdate(runtimeId) {
  return runningUpdates.get(runtimeId) || null;
}

export function subscribeRuntimeUpdate(listener) {
  updateListeners.add(listener);
  return () => { updateListeners.delete(listener); };
}

export function updateRuntime(runtimeId, { message }) {
  const running = runningUpdates.get(runtimeId);
  if (running) return running.promise;
  const cached = runtimeState.get(runtimeId);
  const label = cached?.label || runtimeId;
  if (cached?.supported === false) {
    message.error(cached.error || `${label} 当前平台暂不支持`);
    return Promise.resolve(null);
  }
  if (cached?.supportsInstall === false) {
    message.error(cached.installed
      ? `${label} 暂不支持应用内更新，请在终端使用 codebuddy install <版本> 安装指定版本`
      : `${label} 暂不支持应用内安装，请先在终端安装 codebuddy`);
    return Promise.resolve(null);
  }
  const operationId = crypto.randomUUID();
  const action = cached?.installed ? '更新' : '安装';
  let removeProgress = null;
  const promise = (async () => {
    removeProgress = window.agent.onRuntimeInstallProgress?.((progress) => {
      if (progress?.id !== runtimeId || progress.operationId !== operationId) return;
      publishRuntimeUpdate(runtimeId, { progress });
    });
    try {
      const result = await window.agent.updateRuntimes([runtimeId], operationId);
      await refreshRuntimeStatus([runtimeId]);
      const status = runtimeState.get(runtimeId);
      const updated = result?.runtimes?.find((runtime) => runtime.id === runtimeId);
      if (result?.cancelled) {
        message.info(`已取消${action} ${label}`);
        return status || null;
      }
      if (!result?.ok || !status?.installed) {
        message.error(`${action}${label}失败：${result?.error || '请检查网络与本机运行环境后重试。'}`);
        return status || null;
      }
      if (updated?.upToDate) message.info(`${label} 当前版本 ${status.version}，暂无更新`);
      else message.success(`${label} 已${action}至 ${status.version || '最新版本'}`);
      return status;
    } catch (error) {
      message.error(`${action}${label}失败：${error?.message || '请稍后重试。'}`);
      return null;
    } finally {
      removeProgress?.();
      publishRuntimeUpdate(runtimeId, null);
    }
  })();
  runningUpdates.set(runtimeId, {
    operationId,
    action,
    label,
    progress: { percent: 0, step: '检测最新版本…' },
    promise,
  });
  publishRuntimeUpdate(runtimeId, {});
  return promise;
}

export async function cancelRuntimeUpdate(runtimeId) {
  const running = runningUpdates.get(runtimeId);
  if (!running) return false;
  await window.agent.cancelRuntimeUpdate(running.operationId);
  return true;
}

export async function ensureRuntime(runtimeId, { modal, message }) {
  await initializeRuntimeStatus();
  let cached = runtimeState.get(runtimeId);
  if (cached?.installed) return true;
  if (cached?.supported === false) {
    message.error(cached.error || `${cached.label || runtimeId} 当前平台暂不支持`);
    return false;
  }
  if (cached?.supportsInstall === false) {
    message.error(`${cached.label || runtimeId} 未安装，请先在本机安装后再使用`);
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
    if (cached?.supportsInstall === false) {
      message.error(`${cached.label || runtimeId} 未安装，请先在本机安装后再使用`);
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
