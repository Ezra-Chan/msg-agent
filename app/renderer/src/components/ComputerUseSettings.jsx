import React, { useEffect, useState } from 'react';
import { Alert, App, Button, Flex, Select, Switch, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { fmtSize } from '../utils/format.js';

const DEFAULT_CONFIG = { enabled: false, allowedApps: [], screenshotMaxMB: 400 };

function permissionTag(granted) {
  return granted ? <Tag color="green">已授权</Tag> : <Tag color="orange">未授权</Tag>;
}

export default function ComputerUseSettings({ cfg, patchCfg }) {
  const { message } = App.useApp();
  const config = { ...DEFAULT_CONFIG, ...(cfg.computerUse || {}) };
  const [status, setStatus] = useState(null);
  const [apps, setApps] = useState([]);
  const [loading, setLoading] = useState(false);
  const [requesting, setRequesting] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const [nextStatus, nextApps] = await Promise.all([
        window.agent.computerUse.status(),
        window.agent.computerUse.listApps().catch(() => []),
      ]);
      setStatus(nextStatus);
      setApps(Array.isArray(nextApps) ? nextApps : []);
    } catch (error) {
      setStatus({ ok: false, error: error?.message || '读取电脑操作状态失败' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { refresh(); }, []);

  // 从系统设置勾完权限切回来时自动重查，避免“明明勾了这里还显示未授权”的错觉。
  useEffect(() => {
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  async function toggleEnabled(enabled) {
    await patchCfg({ computerUse: { ...config, enabled } });
    await refresh();
  }

  async function openPermissions(kind) {
    try {
      await window.agent.computerUse.openPermissions(kind);
    } catch (error) {
      message.error(error?.message || '打开系统设置失败');
    }
  }

  async function requestPermissions() {
    setRequesting(true);
    try {
      const result = await window.agent.computerUse.requestPermissions();
      await refresh();
      if (!result?.permissions?.accessibility || !result?.permissions?.screenRecording) {
        message.info('已打开系统设置；请勾选 msg-agent（开发版为 Electron 或 computer-use-helper），回到这里点刷新；仍显示未授权时重启应用。');
      } else {
        message.success('权限已就绪');
      }
    } catch (error) {
      message.error(error?.message || '请求权限失败');
    } finally {
      setRequesting(false);
    }
  }

  async function addAllowedApp(bundleId) {
    if (!bundleId || config.allowedApps.includes(bundleId)) return;
    await patchCfg({ computerUse: { ...config, allowedApps: [...config.allowedApps, bundleId] } });
    await refresh();
  }

  async function removeAllowedApp(bundleId) {
    await patchCfg({ computerUse: { ...config, allowedApps: config.allowedApps.filter((id) => id !== bundleId) } });
    await refresh();
  }

  const runningById = new Map(apps.map((app) => [app.bundleId, app]));
  const allowedOptions = config.allowedApps.map((bundleId) => ({
    value: bundleId,
    label: runningById.get(bundleId)?.name || bundleId,
  }));
  const availableOptions = apps
    .filter((app) => !app.blocked && !config.allowedApps.includes(app.bundleId))
    .map((app) => ({ value: app.bundleId, label: `${app.name}（${app.bundleId}）` }));
  const screenshotCache = status?.screenshotCache;

  return (
    <Flex vertical gap={14}>
      <Flex justify="space-between" align="center">
        <div>
          <Typography.Text style={{ fontSize: 13, fontWeight: 500 }}>启用电脑操作</Typography.Text>
          <div><Typography.Text type="secondary" style={{ fontSize: 12 }}>允许 Agent 读取应用界面，并在你确认的应用里点击、输入、滚动。默认在后台执行，不切前台、不移动鼠标。默认关闭。</Typography.Text></div>
        </div>
        <Switch checked={config.enabled} loading={loading} onChange={toggleEnabled} />
      </Flex>

      {status?.error ? <Alert type="warning" showIcon title="电脑操作组件不可用" description={status.error} /> : null}
      {config.enabled && status?.guidance ? <Alert type="warning" showIcon title="权限还没生效" description={status.guidance} /> : null}
      {!config.enabled ? (
        <Alert type="info" showIcon title="开启后仍需授权应用" description="Agent 只能操作你在弹窗中选择“始终允许”的应用；终端、系统设置、密码管理和 msg-agent 自身始终禁止操作。" />
      ) : null}

      <div>
        <Flex align="center" justify="space-between" gap={8} wrap>
          <Typography.Text strong>系统权限</Typography.Text>
          <Flex gap={8}>
            <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={refresh}>刷新</Button>
            <Button size="small" type="primary" loading={requesting} onClick={requestPermissions}>请求权限</Button>
          </Flex>
        </Flex>
        <Flex vertical gap={6} style={{ marginTop: 8 }}>
          <Flex justify="space-between" align="center">
            <Flex gap={8} align="center">
              <Typography.Text>辅助功能</Typography.Text>
              {permissionTag(status?.permissions?.accessibility)}
            </Flex>
            <Button size="small" onClick={() => openPermissions('accessibility')}>打开系统设置</Button>
          </Flex>
          <Flex justify="space-between" align="center">
            <Flex gap={8} align="center">
              <Typography.Text>屏幕录制</Typography.Text>
              {permissionTag(status?.permissions?.screenRecording)}
            </Flex>
            <Button size="small" onClick={() => openPermissions('screenRecording')}>打开系统设置</Button>
          </Flex>
        </Flex>
      </div>

      <div>
        <Typography.Text strong>始终允许的应用</Typography.Text>
        <div><Typography.Text type="secondary" style={{ fontSize: 12 }}>第一次操作应用时会弹窗确认；选择“始终允许”后会记录在这里。</Typography.Text></div>
        <Flex gap={6} wrap style={{ marginTop: 8 }}>
          {allowedOptions.length ? allowedOptions.map((option) => (
            <Tag key={option.value} closable onClose={() => removeAllowedApp(option.value)}>{option.label}</Tag>
          )) : <Typography.Text type="secondary" style={{ fontSize: 12 }}>还没有始终允许的应用</Typography.Text>}
        </Flex>
        <Select
          showSearch
          allowClear
          value={undefined}
          placeholder="添加正在运行的应用"
          style={{ width: '100%', marginTop: 8 }}
          options={availableOptions}
          optionFilterProp="label"
          loading={loading}
          onChange={addAllowedApp}
          notFoundContent="没有可添加的应用，请先打开目标应用"
        />
      </div>

      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        截图会压缩为 JPEG（最大 1280 宽）并只保存在本机缓存：{screenshotCache ? `${fmtSize(screenshotCache.bytes)} / ${screenshotCache.maxMB} MB` : `上限 ${config.screenshotMaxMB} MB`}，不会写入会话文件。超出上限后自动清理最旧的截图。
      </Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        点击优先走无障碍动作，输入直接把键盘事件投递给目标应用，滚动也按进程投递，所以操作时你可以继续用鼠标做别的事。个别没有无障碍动作的控件需要模拟全局鼠标，此时 Agent 会明确要求前台模式，才会短暂把目标应用切到前台。
      </Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        终端、系统设置、密码管理和 msg-agent 自身禁止操作。登录、支付、删除数据等敏感动作需要你再次确认。
      </Typography.Text>
    </Flex>
  );
}
