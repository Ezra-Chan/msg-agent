import React, { useEffect, useState } from 'react';
import { App, Button, Flex, Progress, Switch, Tag, Typography } from 'antd';
import { installPercent } from '../utils/installProgress.js';

const { Text } = Typography;

const STATUS_META = {
  disabled: { color: 'default', label: '未启用' },
  missing_runtime: { color: 'orange', label: '缺少桥接组件' },
  missing_config: { color: 'orange', label: '尚未配置' },
  connecting: { color: 'processing', label: '连接中' },
  connected: { color: 'green', label: '已连接' },
  offline: { color: 'red', label: '已离线' },
  error: { color: 'red', label: '连接失败' },
};

function PackageStatus({ title, component, bridge }) {
  const ready = component?.installed && (!bridge || component.publicEntryAvailable);
  return (
    <Flex justify="space-between" align="center" gap={12}>
      <Flex vertical gap={2} style={{ minWidth: 0 }}>
        <Text style={{ fontSize: 13 }}>{title}</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {bridge ? '提供产品双向 Bridge 公共 API' : '用于识别 Codex 组件与会话类型'}
        </Text>
      </Flex>
      {ready ? (
        <Tag color="green">已安装{component.version ? ` · ${component.version}` : ''}</Tag>
      ) : component?.installed ? (
        <Tag color="orange">组件不完整</Tag>
      ) : (
        <Tag color="orange">未检测到</Tag>
      )}
    </Flex>
  );
}

export default function JoyAnywhereSettings({ config = {}, onChange }) {
  const { message, modal } = App.useApp();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [installProgress, setInstallProgress] = useState(null);

  useEffect(() => {
    window.agent?.joyAnywhereStatus?.().then(setStatus).catch(() => {});
    const removeStatus = window.agent?.onJoyAnywhereStatus?.(setStatus);
    const removeProgress = window.agent?.onJoyAnywhereInstallProgress?.(setInstallProgress);
    return () => {
      removeStatus?.();
      removeProgress?.();
    };
  }, []);

  async function patchConfig(patch) {
    setBusy(true);
    try {
      await onChange({ joyAnywhere: { ...config, ...patch } });
    } catch (error) {
      message.error(error?.message || 'JoyAnywhere 配置保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function refreshStatus() {
    setBusy(true);
    try {
      setStatus(await window.agent.refreshJoyAnywhere());
    } catch (error) {
      message.error(error?.message || 'JoyAnywhere 检测失败');
    } finally {
      setBusy(false);
    }
  }

  async function runInstall() {
    setBusy(true);
    setInstallProgress({ percent: 0, step: '准备安装 JoyAnywhere 组件…' });
    try {
      const nextStatus = await window.agent.installJoyAnywhere();
      setStatus(nextStatus);
      message.success('JoyAnywhere 组件安装完成');
    } catch (error) {
      modal.error({
        title: '安装失败',
        content: error?.message || 'JoyAnywhere 组件安装失败，请检查 npm 网络和全局目录权限后重试。',
        centered: true,
      });
    } finally {
      setBusy(false);
      setInstallProgress(null);
    }
  }

  function installComponents() {
    modal.confirm({
      title: '安装 JoyAnywhere 组件',
      content: '将通过 npm 全局安装已验证版本的 @jd/joyanywhere-hook、@jd/joyanywhere-hook-codex 和 @jd/joyanywhere-hook-joycode。安装完成后仍需完成 JoyAnywhere 账号配置。',
      okText: '开始安装',
      cancelText: '取消',
      centered: true,
      onOk: () => { void runInstall(); },
    });
  }

  const statusMeta = STATUS_META[status?.state] || STATUS_META.disabled;
  const componentsReady = !!status?.components?.claude?.publicEntryAvailable
    && !!status?.components?.codex?.installed
    && !!status?.components?.joycode?.installed;

  return (
    <Flex vertical gap={14}>
      <Flex justify="space-between" align="center" gap={16}>
        <Flex vertical gap={4} style={{ minWidth: 0 }}>
          <Flex align="center" gap={8} wrap>
            <Text strong>移动端双向桥接</Text>
            <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
            {status?.sessionCount ? <Tag>{status.sessionCount} 个会话</Tag> : null}
          </Flex>
          <Text type="secondary" style={{ fontSize: 12 }}>
            移动端消息进入当前产品会话，任务进度和最终结果同步回 JoyAnywhere。
          </Text>
        </Flex>
        <Switch
          checked={!!config.enabled}
          loading={busy}
          onChange={(enabled) => patchConfig({ enabled })}
        />
      </Flex>

      <PackageStatus title="@jd/joyanywhere-hook" component={status?.components?.claude} bridge />
      <PackageStatus title="@jd/joyanywhere-hook-codex" component={status?.components?.codex} />
      <PackageStatus title="@jd/joyanywhere-hook-joycode" component={status?.components?.joycode} />

      {installProgress ? (
        <Flex vertical gap={4}>
          <Progress percent={installPercent(installProgress)} size="small" status={installProgress.status === 'failed' ? 'exception' : 'active'} />
          <Text type="secondary" style={{ fontSize: 12 }}>{installProgress.step}</Text>
        </Flex>
      ) : null}

      <Flex align="center" gap={8} wrap>
        {!componentsReady ? (
          <Button size="small" type="primary" loading={busy} onClick={installComponents}>安装组件</Button>
        ) : null}
        <Button size="small" loading={busy} onClick={refreshStatus}>重新检测</Button>
      </Flex>

      <Flex justify="space-between" align="center" gap={12}>
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Text style={{ fontSize: 13 }}>同步实时进度</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>关闭后只同步任务开始和最终结果。</Text>
        </Flex>
        <Switch
          checked={config.reportProgress !== false}
          disabled={busy}
          onChange={(reportProgress) => patchConfig({ reportProgress })}
        />
      </Flex>

      {status?.config?.server ? (
        <Text type="secondary" style={{ fontSize: 12 }}>服务地址：{status.config.server}</Text>
      ) : null}
      {status?.recoveryRequiredCount ? (
        <Text type="warning" style={{ fontSize: 12 }}>
          有 {status.recoveryRequiredCount} 条中断消息缺少安全续接依据，已停止自动重放。请先在桌面端确认原任务结果，再从移动端重新发送。
        </Text>
      ) : null}
      {status?.error ? <Text type="danger" style={{ fontSize: 12 }}>{status.error}</Text> : null}

      <Text type="secondary" style={{ fontSize: 12 }}>
        组件不会静默安装。安装后请在终端执行 <Text code>joyanywhere config</Text> 完成账号配置；Codex 组件可使用 <Text code>joyanywhere-cd config</Text>，JoyCode 组件可使用 <Text code>joyanywhere-jc config</Text>（三者共用 ~/.joyanywhere/config.json）。
      </Text>
      <Text type="secondary" style={{ fontSize: 12 }}>
        产品使用 Hook 上行 API 与 daemon WebSocket 协议建立 Bridge，不启动 npm 包自带守护进程；Codex 与 JoyCode 会话会以各自引擎类型同步，权限始终继承桌面端当前会话。
      </Text>
    </Flex>
  );
}
