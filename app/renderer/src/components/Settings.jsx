import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Alert, Segmented, Typography, Flex, Switch, Button, InputNumber, Tag, App, Input, Tooltip, Select, Progress, Modal, Tabs } from 'antd';
import { BarChartOutlined, BulbOutlined, CloseOutlined, FolderOpenOutlined, HolderOutlined, InfoCircleOutlined, SettingOutlined, SyncOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { openLink } from '../utils/openLink.js';
import ProjectSettings from './ProjectSettings.jsx';
import MemorySettings from './MemorySettings.jsx';
import MetricsPanel from './MetricsPanel.jsx';
import JoyAnywhereSettings from './JoyAnywhereSettings.jsx';
import EngineRuntimeStatus from './EngineRuntimeStatus.jsx';
import CacheSettings from './CacheSettings.jsx';
import ComputerUseSettings from './ComputerUseSettings.jsx';
import { ENGINE_CAPABILITIES_PENDING, ENGINE_LABEL, REASONING_EFFORT_LABEL, effortForEngine, effortsForEngine, engineModelCatalog, isEngineAvailable, modelForEngine } from '../constants/engines.js';
import { THEME_OPTIONS } from '../constants/theme.js';
import { createShortcutEventTracker, DEFAULT_SHORTCUTS, MODIFIER_TAP_INTERVAL_MS, shortcutLabel, shortcutsConflict } from '../utils/shortcuts.js';
import { ensureRuntime } from '../utils/runtimeInstall.jsx';
import { downloadDetail, installPercent } from '../utils/installProgress.js';
import { UPDATE_CHECK_CACHE_KEY } from '../utils/dailyUpdate.mjs';
import { moveItem } from '../utils/listReorder.mjs';
import { confirmUpdate } from './UpdateNotes.jsx';

const { Text } = Typography;
const HEADROOM_STATUS_POLL_INTERVAL_MS = 1000;
const JOYCODE_TERMINAL_ACTION = window.agent.joycodeTerminalActions;

// 分组小标题：把设置按类别分区，减少平铺杂乱
function Section({ title, info, children, hidden = false }) {
  if (hidden) return null;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', fontSize: 11, fontWeight: 600, color: 'var(--ant-color-text-tertiary)', letterSpacing: 1, marginBottom: 10, textTransform: 'uppercase' }}>{title}<InfoTip text={info} /></div>
      <Flex vertical gap={14}>{children}</Flex>
    </div>
  );
}

// info 图标 + tooltip:说明文字收进来，不再占一整行
function InfoTip({ text, risk }) {
  if (!text) return null;
  return (
    <Tooltip title={text} styles={{ root: { maxWidth: 280 } }}>
      <InfoCircleOutlined style={{ fontSize: 12, color: risk ? 'var(--ant-color-error)' : 'var(--ant-color-text-quaternary)', cursor: 'help', marginLeft: 5 }} />
    </Tooltip>
  );
}

// 一个设置区块：标题(带 info tooltip) + 内容。说明默认收进 info 图标,不再平铺占行。
function Field({ className = '', label, hint, hintRisk, info, children }) {
  const tip = info || hint;   // info 优先；兼容旧 hint
  return (
    <div className={className}>
      {label ? (
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <Text style={{ fontSize: 13, fontWeight: 500 }}>{label}</Text>
          <InfoTip text={tip} risk={hintRisk} />
        </div>
      ) : null}
      <div style={{ marginTop: 6 }}>{children}</div>
    </div>
  );
}

// 开关行:左侧标题(带 info tooltip),右侧开关。说明收进 info。
function SwitchRow({ label, info, risk, checked, loading = false, disabled = false, onChange }) {
  return (
    <Flex justify="space-between" align="center">
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <Text style={{ fontSize: 13, color: risk ? 'var(--ant-color-error)' : undefined }}>{label}</Text>
        <InfoTip text={info} risk={risk} />
      </div>
      <Switch checked={checked} loading={loading} disabled={disabled} onChange={onChange} />
    </Flex>
  );
}

function ShortcutInput({ value, onChange }) {
  const trackerRef = useRef(createShortcutEventTracker());
  const pendingTimerRef = useRef(null);
  const pendingShortcutRef = useRef('');

  function clearPendingShortcut() {
    if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = null;
    pendingShortcutRef.current = '';
  }

  useEffect(() => clearPendingShortcut, []);

  function commitTrackedShortcut(shortcut) {
    if (!shortcut) return;
    if (shortcut.startsWith('Double')) {
      clearPendingShortcut();
      onChange(shortcut);
      return;
    }
    if (['Command', 'Control', 'Option'].includes(shortcut)) {
      clearPendingShortcut();
      pendingShortcutRef.current = shortcut;
      pendingTimerRef.current = setTimeout(() => {
        onChange(pendingShortcutRef.current);
        clearPendingShortcut();
      }, MODIFIER_TAP_INTERVAL_MS);
      return;
    }
    clearPendingShortcut();
    onChange(shortcut);
  }

  function handleKeyEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'keydown'
      && (event.key === 'Backspace' || event.key === 'Delete')
      && !event.metaKey && !event.ctrlKey && !event.altKey) {
      clearPendingShortcut();
      onChange('');
      return;
    }
    commitTrackedShortcut(trackerRef.current.handle(event));
  }

  return (
    <Input
      readOnly
      value={shortcutLabel(value)}
      placeholder="点击后按下快捷键；修饰键可单按或连按两次"
      onKeyDown={handleKeyEvent}
      onKeyUp={handleKeyEvent}
      onBlur={() => {
        if (pendingShortcutRef.current) onChange(pendingShortcutRef.current);
        clearPendingShortcut();
      }}
    />
  );
}

const PROVIDER_PROTOCOL_OPTIONS = [
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'openai-chat', label: 'OpenAI Chat Completions（内置转换）' },
  { value: 'anthropic', label: 'Anthropic Messages' },
];

const JD_GATEWAY_SOURCE = 'jd-model-gateway';
const JOYCODE_GATEWAY_SOURCE = 'joycode-gateway';
const JD_GATEWAY_LOGICAL_URL = 'http://llm-gw.jd.local';
const DATA_CROSS_DOMAIN_TYPE = Object.freeze({ OUTSIDE: 1 });
const PROVIDER_PROTOCOL_LABEL = {
  anthropic: 'Anthropic Messages',
  'openai-responses': 'OpenAI Responses',
  'openai-chat': 'OpenAI Chat Completions',
};

function modelReference(model) {
  return model?.id || model?.value || '';
}

function configuredModelReferences(cfg, engine) {
  const configured = cfg.engineModelConfig?.[engine];
  const references = engine === 'claude'
    ? Object.values(configured || {})
    : (Array.isArray(configured) ? configured : []);
  return [...new Set(references.filter(Boolean))];
}

function createModelOptions(models) {
  return models.map((model) => ({
    value: modelReference(model),
    label: model.label || model.target || modelReference(model),
    searchText: `${model.label || ''} ${model.target || ''} ${model.manufacturer || ''} ${model.gatewayProvider || ''}`,
    model,
  }));
}

function groupedModelOptions(authorizedModels, customModels, providers) {
  const jdGateway = authorizedModels.filter((m) => m.source !== JOYCODE_GATEWAY_SOURCE);
  const joycodeGateway = authorizedModels.filter((m) => m.source === JOYCODE_GATEWAY_SOURCE);
  return [
    ...(jdGateway.length ? [{
      label: `京东已授权模型（${jdGateway.length}）`,
      options: createModelOptions(jdGateway),
    }] : []),
    ...(joycodeGateway.length ? [{
      label: `JoyCode 网关模型（${joycodeGateway.length}）`,
      options: createModelOptions(joycodeGateway),
    }] : []),
    ...(customModels.length ? [{
      label: `自定义模型（${customModels.length}）`,
      options: createModelOptions(customModels),
    }] : []),
  ];
}

function renderModelOption(option, providers) {
  const model = option.data.model;
  if (!model) return option.label;
  const providerLabels = new Map((providers || []).map((provider) => [provider.id, provider.label]));
  const modelName = model.label || model.target || modelReference(model);
  const modelId = model.target || model.value || modelReference(model);
  const providerLabel = model.source === JD_GATEWAY_SOURCE
    ? (model.gatewayProvider || '京东模型网关')
    : model.source === JOYCODE_GATEWAY_SOURCE
      ? 'JoyCode 网关'
      : (providerLabels.get(model.provider) || model.provider || '未配置 Provider');
  return (
    <Flex justify="space-between" align="center" gap={8} style={{ minWidth: 0 }}>
      <Flex vertical gap={1} style={{ minWidth: 0, flex: 1 }}>
        <Text ellipsis>{modelName}</Text>
        <Text type="secondary" ellipsis style={{ fontSize: 11 }}>{modelId}</Text>
      </Flex>
      <Flex gap={4} wrap justify="flex-end">
        <Tag color={model.source === JD_GATEWAY_SOURCE ? (model.charged ? 'orange' : 'green') : 'default'}>
          {model.source === JD_GATEWAY_SOURCE ? (model.charged ? '收费' : '免费') : '计费未知'}
        </Tag>
        <Tag color={model.source === JD_GATEWAY_SOURCE && model.dataCrossDomainType === DATA_CROSS_DOMAIN_TYPE.OUTSIDE ? 'red' : 'blue'}>
          {model.source === JD_GATEWAY_SOURCE
            ? (model.dataCrossDomainType === DATA_CROSS_DOMAIN_TYPE.OUTSIDE ? '数据出域' : '数据不出域')
            : '出域未知'}
        </Tag>
        <Tag color="purple">{providerLabel}</Tag>
        <Tag color="cyan">{PROVIDER_PROTOCOL_LABEL[model.protocol] || model.protocol}</Tag>
      </Flex>
    </Flex>
  );
}

function JoycodeSourceSection({ cfg }) {
  const setCfg = useStore((state) => state.setCfg);
  const [syncing, setSyncing] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [error, setError] = useState('');
  const gw = cfg.joycodeGateway || {};
  const gatewayModels = (cfg.jdGateway?.authorizedModels || []).filter((model) => model.source === JOYCODE_GATEWAY_SOURCE);
  const models = cfg.joycodeConfig?.official_models?.length
    ? cfg.joycodeConfig.official_models
    : gatewayModels.map((model) => ({ model: model.target, label: model.target }));

  async function refresh() {
    setSyncing(true);
    setError('');
    try {
      const result = await window.agent.syncJoycodeGatewayModels();
      if (!result?.ok) throw new Error(result?.error || 'JoyCode 模型同步失败');
      setCfg(result.config);
      if (result.terminalCatalogError) setError(result.terminalCatalogError);
    } catch (err) {
      setError(err.message);
    } finally {
      setSyncing(false);
    }
  }

  async function login() {
    setLoggingIn(true);
    try {
      const result = await window.agent.loginJoycodeGateway();
      if (!result?.ok) throw new Error(result?.error || '打开 JoyCode 登录页失败');
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoggingIn(false);
    }
  }

  return (
    <Field label="JoyCode 模型来源" info="统一读取 JoyCode 官方模型，一次同步更新 JoyCode 引擎目录、网关模型目录及已配置的终端 GPT 列表。网关模型名带 -joycode 后缀，可供支持的引擎使用。">
      <Flex vertical gap={8} style={{ width: '100%' }}>
        <Flex gap={8} align="center" wrap>
          <Button icon={<SyncOutlined />} loading={syncing} disabled={loggingIn} onClick={refresh}>同步 JoyCode 模型</Button>
          {!error ? <Button loading={loggingIn} disabled={syncing} onClick={login}>打开 JoyCode 登录页</Button> : null}
          <Text type="secondary">{models.length} 个模型</Text>
          {gw.available ? (
            <Tag color="green">网关模型已同步</Tag>
          ) : (
            <Tag color="default">网关模型待同步</Tag>
          )}
          {gw.lastSyncedAt ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              上次同步：{new Date(gw.lastSyncedAt).toLocaleString('zh-CN')}
            </Text>
          ) : null}
        </Flex>
        {models.length > 0 ? (
          <Flex gap={4} wrap>
            {models.map((model) => {
              const gatewayModel = gatewayModels.find((entry) => entry.target === model.model);
              return <Tag key={model.model} title={gatewayModel ? `网关协议：${PROVIDER_PROTOCOL_LABEL[gatewayModel.protocol]}` : model.model}>{model.label}</Tag>;
            })}
          </Flex>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            暂无 JoyCode 模型，请点击同步；尚未登录时可按提示打开登录页。
          </Text>
        )}
        {error ? (
          <Alert
            type="warning"
            showIcon
            title={error}
            description={loggingIn ? '请在浏览器中完成 JoyCode 登录，完成后将自动重新同步模型。' : '如尚未登录或登录已失效，可点击按钮打开登录页。同步失败不会清除已缓存的模型。'}
            action={<Button size="small" loading={loggingIn} onClick={login}>{loggingIn ? '等待登录完成' : '打开 JoyCode 登录页'}</Button>}
          />
        ) : null}
        <Text type="secondary" style={{ fontSize: 12 }}>
          JoyCode 引擎：由 joycode-cli 执行任务，直接使用官方模型。
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          JoyCode 网关模型：Codex、Claude Code 等引擎可通过本地代理调用，复用 joycode-cli 登录态，无需 JoyCode 桌面端。
        </Text>
        <JoycodeTerminalControls disabled={syncing || loggingIn} />
        {cfg.joycodeConfig?.model ? <Text type="secondary">CLI 当前模型：{cfg.joycodeConfig.model}</Text> : null}
        <Flex gap={8} align="center" wrap>
          <Button size="small" onClick={() => window.agent.openExternal('http://127.0.0.1:19876')}>打开兼容 Web 服务</Button>
          <Text type="secondary" style={{ fontSize: 12 }}>旧版 CLI 不支持读取模型时，可先运行 joycode-cli web，再同步。</Text>
        </Flex>
      </Flex>
    </Field>
  );
}

function JoycodeTerminalControls({ disabled }) {
  const [status, setStatus] = useState(null);
  const [busyAction, setBusyAction] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const { modal } = App.useApp();

  async function refreshStatus() {
    try {
      const result = await window.agent.joycodeTerminalStatus();
      if (!result?.ok) throw new Error(result?.error || '读取终端代理状态失败');
      setStatus(result.status);
    } catch (error) {
      setFeedback({ type: 'error', message: error.message });
    }
  }

  useEffect(() => { refreshStatus(); }, []);

  async function runAction(action) {
    setBusyAction(action);
    setFeedback(null);
    try {
      const result = await window.agent.joycodeTerminalAction(action);
      if (!result?.ok) throw new Error(result?.error || '终端接入操作失败');
      setStatus(result.status);
      setFeedback({ type: 'success', message: result.message });
    } catch (error) {
      setFeedback({ type: 'error', message: error.message });
      await refreshStatus();
    } finally {
      setBusyAction(null);
    }
  }

  function confirmRestore() {
    modal.confirm({
      title: '还原终端接入配置？',
      content: status?.backedUp
        ? '将停止终端代理、恢复接入前的专用配置，并移除 Shell 包装函数。其他共享配置改动、JoyCode 登录态和 msg-agent 内模型配置保留。请在完成后重开终端。'
        : '旧版接入没有备份：仅清理可识别的接入配置并停止代理，无法找回此前被覆盖的同名文件。不影响 JoyCode 登录态和应用内模型配置。请在完成后重开终端。',
      okText: '还原配置',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => runAction(JOYCODE_TERMINAL_ACTION.RESTORE),
    });
  }

  return (
    <Field label="终端接入" info="仅配置终端 jcodex / jclaude，不改变普通 codex / claude 的默认入口。首次配置自动备份；停止代理不会删除配置，也不影响 msg-agent 内独立代理。">
      <Flex vertical gap={8}>
        <Flex gap={8} align="center" wrap>
          <Button disabled={disabled || !!busyAction} loading={busyAction === JOYCODE_TERMINAL_ACTION.SETUP} onClick={() => runAction(JOYCODE_TERMINAL_ACTION.SETUP)}>一键配置</Button>
          <Button disabled={disabled || !!busyAction || status?.running} loading={busyAction === JOYCODE_TERMINAL_ACTION.START} onClick={() => runAction(JOYCODE_TERMINAL_ACTION.START)}>启动</Button>
          <Button disabled={disabled || !!busyAction || !status?.running} loading={busyAction === JOYCODE_TERMINAL_ACTION.STOP} onClick={() => runAction(JOYCODE_TERMINAL_ACTION.STOP)}>停止</Button>
          <Button danger disabled={disabled || !!busyAction || (!status?.configured && !status?.backedUp)} loading={busyAction === JOYCODE_TERMINAL_ACTION.RESTORE} onClick={confirmRestore}>还原配置</Button>
          {status ? <Text type="secondary">{status.configured ? '已配置' : '未配置'} · {status.running ? `运行中（${status.port}）` : '已停止'}</Text> : null}
        </Flex>
        <Text type="secondary" style={{ fontSize: 12 }}>配置后重开终端使用 jcodex / jclaude；jclaude 默认跳过权限确认。终端 GPT 模型列表随「同步 JoyCode 模型」一起刷新。</Text>
        {feedback ? <Alert showIcon type={feedback.type} title={feedback.message} /> : null}
      </Flex>
    </Field>
  );
}

function JoycodeModelPicker({ cfg, onChange, onManageSources }) {
  const models = cfg.joycodeConfig?.official_models || [];

  return (
    <Flex vertical gap={8} style={{ width: '100%' }}>
      <Select
        showSearch
        value={cfg.defaultModel || ''}
        optionFilterProp="label"
        options={[
          { value: '', label: '跟随 JoyCode 配置' },
          ...models.map((model) => ({ value: model.model, label: model.label })),
        ]}
        onChange={(defaultModel) => onChange({ defaultModel })}
      />
      <Button size="small" type="link" onClick={onManageSources}>管理 JoyCode 模型来源</Button>
    </Flex>
  );
}

function ExecutionModelPicker({ cfg, onChange, onManageModels }) {
  const { message } = App.useApp();
  const setCfg = useStore((state) => state.setCfg);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const gatewayModels = cfg.jdGateway?.authorizedModels || [];
  const customModels = cfg.customModels || [];
  const allModels = [...gatewayModels, ...customModels];
  const selectedEngine = cfg.defaultEngine || 'claude';
  const configuredReferences = configuredModelReferences(cfg, selectedEngine);
  const configuredModels = configuredReferences
    .map((reference) => allModels.find((model) => modelReference(model) === reference))
    .filter(Boolean);
  const selectedProfile = cfg.modelCatalog?.[selectedEngine]?.models?.find((model) => (
    model.value === (cfg.defaultModel || '')
  ));
  const selectedReference = selectedProfile?.modelRef || selectedProfile?.id || '';
  const selectedModel = allModels.find((model) => modelReference(model) === selectedReference);
  const configuredGatewayModels = configuredModels.filter((model) => model.source === JD_GATEWAY_SOURCE);
  const configuredCustomModels = configuredModels.filter((model) => model.source !== JD_GATEWAY_SOURCE);
  const options = groupedModelOptions(configuredGatewayModels, configuredCustomModels, cfg.modelProviders);

  async function syncModels() {
    if (!window.agent?.syncJdGatewayModels || syncing) return;
    setSyncing(true);
    setSyncError('');
    try {
      const result = await window.agent.syncJdGatewayModels();
      if (!result?.ok) throw new Error(result?.error || '授权模型同步失败');
      setCfg(result.config);
      message.success(`已同步 ${result.summary?.modelCount || 0} 个授权模型`);
    } catch (error) {
      setSyncError(error.message || '授权模型同步失败');
      message.error(error.message || '授权模型同步失败');
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Field label="默认模型" info="仅展示上一步已分配给当前引擎的模型。模型协议与引擎协议不一致时，由应用自动转换。">
      <Flex vertical gap={8} style={{ width: '100%' }}>
        <Flex gap={8} align="center">
          <Select
            showSearch
            style={{ flex: 1 }}
            value={selectedReference || undefined}
            placeholder="请选择实际模型"
            optionFilterProp="searchText"
            popupMatchSelectWidth={720}
            options={options}
            onChange={(reference) => {
              const profile = cfg.modelCatalog?.[selectedEngine]?.models?.find((model) => (
                model.modelRef === reference || model.id === reference || model.value === reference
              ));
              onChange({
                defaultModel: profile?.value ?? reference,
              });
            }}
            optionRender={(option) => renderModelOption(option, cfg.modelProviders)}
          />
          <Button icon={<SyncOutlined />} loading={syncing} onClick={() => syncModels()}>刷新授权</Button>
        </Flex>
        {(selectedModel?.source === JD_GATEWAY_SOURCE || selectedModel?.source === JOYCODE_GATEWAY_SOURCE) ? (
          <Flex gap={6} align="center" wrap>
            <Tag color="cyan">{PROVIDER_PROTOCOL_LABEL[selectedModel.protocol] || selectedModel.protocol}</Tag>
            {selectedModel.source === JD_GATEWAY_SOURCE
              ? <Tag>{selectedModel.providerIds?.length || 1} 个可用 API Key</Tag>
              : <Tag color="green">JoyCode 网关</Tag>}
            {selectedModel.capacities ? <Text type="secondary" style={{ fontSize: 12 }}>{selectedModel.capacities}</Text> : null}
          </Flex>
        ) : selectedModel || cfg.defaultModel ? <Text type="secondary" style={{ fontSize: 12 }}>当前使用自定义或 CLI 模型。</Text> : null}
        {!options.length ? (
          <div className="settings-execution-notice">
            <Text type="secondary">当前没有可选模型，请先为引擎分配模型。</Text>
            <Button size="small" type="link" onClick={onManageModels}>配置引擎模型</Button>
          </div>
        ) : null}
        {syncError ? <Text type="danger" style={{ fontSize: 12 }}>{syncError}</Text> : null}
        {cfg.jdGateway?.unsupportedCount ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            另有 {cfg.jdGateway.unsupportedCount} 个模型使用暂未支持的网关协议，未加入模型列表。
          </Text>
        ) : null}
        <SwitchRow
          label="额度耗尽时自动切换 API Key"
          info="同一模型存在多个已授权 Key 时，遇到“API Key请求当前模型配额已用尽”会在请求层切换下一个 Key，不重复启动任务。"
          checked={cfg.jdGateway?.autoFailover !== false}
          onChange={(autoFailover) => onChange({ jdGateway: { ...(cfg.jdGateway || {}), autoFailover } })}
        />
      </Flex>
    </Field>
  );
}

function ProviderConfiguration({ cfg, onChange }) {
  const { message } = App.useApp();
  const providers = cfg.modelProviders || [];
  const customProviders = providers.filter((provider) => provider.source !== JD_GATEWAY_SOURCE);
  const [secretStatus, setSecretStatus] = useState({});

  async function refreshSecretStatus() {
    if (!window.agent?.getProviderSecretStatus) return;
    setSecretStatus(await window.agent.getProviderSecretStatus(customProviders.map((provider) => provider.id)));
  }

  useEffect(() => { refreshSecretStatus(); }, [customProviders.map((provider) => provider.id).join(',')]);

  function updateProvider(id, patch) {
    onChange({
      modelProviders: providers.map((provider) => (
        provider.id === id ? { ...provider, ...patch } : provider
      )),
      ...(patch.protocol ? {
        customModels: (cfg.customModels || []).map((model) => (
          model.provider === id ? { ...model, protocol: patch.protocol } : model
        )),
      } : {}),
    });
  }

  async function removeProvider(id) {
    await window.agent.setProviderSecret(id, '');
    await onChange({
      modelProviders: providers.filter((provider) => provider.id !== id),
      customModels: (cfg.customModels || []).map((model) => model.provider === id
        ? { ...model, provider: '', providerIds: [] }
        : model),
    });
  }

  async function saveSecret(id, input) {
    const apiKey = input.value.trim();
    if (!apiKey) return;
    try {
      await window.agent.setProviderSecret(id, apiKey);
      input.value = '';
      await refreshSecretStatus();
      message.success('API Key 已保存到系统安全存储');
    } catch (error) {
      message.error(error.message || 'API Key 保存失败');
    }
  }

  function addProvider() {
    const id = `provider_${Date.now().toString(36)}`;
    onChange({
      modelProviders: [...providers, {
        id,
        label: '新 Provider',
        baseUrl: '',
        protocol: 'openai-responses',
      }],
    });
  }

  return (
    <Field label="Provider" info="京东模型网关为内置 Provider；还可以添加自定义 Provider。自定义密钥使用系统安全存储加密，不写入 config.json。">
      <Flex vertical gap={10} style={{ width: '100%' }}>
        <Flex vertical gap={6} style={{ padding: 10, border: '1px solid var(--ant-color-primary-border)', borderRadius: 8, background: 'var(--ant-color-primary-bg)' }}>
          <Flex justify="space-between" align="center" gap={8}>
            <Flex align="center" gap={8} wrap>
              <Text strong>京东模型网关</Text>
              <Tag color="blue">默认</Tag>
              <Tag>自动协议</Tag>
              <Tag>自动 API Key</Tag>
            </Flex>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {cfg.jdGateway?.keyCount || 0} 个 Key · {cfg.jdGateway?.modelCount || 0} 个模型
            </Text>
          </Flex>
          <Input size="small" value={JD_GATEWAY_LOGICAL_URL} readOnly />
        </Flex>
        {customProviders.map((provider) => (
          <Flex key={provider.id} vertical gap={6} style={{ padding: 10, border: '1px solid var(--ant-color-border-secondary)', borderRadius: 8 }}>
            <Flex gap={8} align="center">
              <Input size="small" defaultValue={provider.label} placeholder="Provider 名称" onBlur={(event) => updateProvider(provider.id, { label: event.target.value.trim() || provider.id })} />
              <Select size="small" style={{ width: 230 }} value={provider.protocol} options={PROVIDER_PROTOCOL_OPTIONS} onChange={(protocol) => updateProvider(provider.id, { protocol })} />
              <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={() => removeProvider(provider.id)} />
            </Flex>
            <Input size="small" defaultValue={provider.baseUrl} placeholder="Base URL，如 https://api.example.com/v1" onBlur={(event) => updateProvider(provider.id, { baseUrl: event.target.value.trim() })} />
            <Flex gap={8} align="center">
              <Input.Password size="small" placeholder={secretStatus[provider.id] ? 'API Key 已保存，输入新值可替换' : 'API Key'} onPressEnter={(event) => saveSecret(provider.id, event.currentTarget)} onBlur={(event) => saveSecret(provider.id, event.currentTarget)} />
              {secretStatus[provider.id] ? <Tag color="success">已保存密钥</Tag> : <Tag>未保存密钥</Tag>}
              {secretStatus[provider.id] ? <Button size="small" onClick={async () => { await window.agent.setProviderSecret(provider.id, ''); await refreshSecretStatus(); }}>清除</Button> : null}
            </Flex>
          </Flex>
        ))}
        <Button size="small" type="dashed" onClick={addProvider}>添加 Provider</Button>
      </Flex>
    </Field>
  );
}

function EngineModelConfiguration({ cfg, onChange, view }) {
  const { message } = App.useApp();
  const setCfg = useStore((state) => state.setCfg);
  const [syncingModels, setSyncingModels] = useState(false);
  const authorizedModels = cfg.jdGateway?.authorizedModels || [];
  const customModels = cfg.customModels || [];
  const customProviders = (cfg.modelProviders || []).filter((provider) => provider.source !== JD_GATEWAY_SOURCE && provider.source !== JOYCODE_GATEWAY_SOURCE);
  const gatewayProviders = (cfg.modelProviders || []).filter((provider) => provider.source === JD_GATEWAY_SOURCE);
  const engineModelConfig = cfg.engineModelConfig || {};
  const [newModel, setNewModel] = useState({
    label: '',
    target: '',
    provider: JD_GATEWAY_SOURCE,
    protocol: 'openai-responses',
  });

  const joycodeGatewayProviders = (cfg.modelProviders || []).filter((provider) => provider.source === JOYCODE_GATEWAY_SOURCE);
  const providerOptions = [
    { value: JD_GATEWAY_SOURCE, label: '京东模型网关' },
    ...joycodeGatewayProviders.map((provider) => ({ value: provider.id, label: provider.label })),
    ...customProviders.map((provider) => ({ value: provider.id, label: provider.label })),
  ];
  const providerById = new Map(customProviders.map((provider) => [provider.id, provider]));
  const gatewayProviderIds = new Set([
    ...gatewayProviders.map((provider) => provider.id),
    ...joycodeGatewayProviders.map((provider) => provider.id),
  ]);
  const gatewayProviderPatch = (protocol) => {
    const jdIds = gatewayProviders.filter((p) => p.protocol === protocol).map((p) => p.id);
    const jcIds = joycodeGatewayProviders.filter((p) => p.protocol === protocol).map((p) => p.id);
    const providerIds = [...jdIds, ...jcIds];
    return { provider: providerIds[0] || '', providerIds, protocol };
  };
  const providerSelection = (model) => (
    !model.provider || gatewayProviderIds.has(model.provider)
      ? (model.source === JOYCODE_GATEWAY_SOURCE ? (joycodeGatewayProviders[0]?.id || JD_GATEWAY_SOURCE) : JD_GATEWAY_SOURCE)
      : model.provider
  );
  const optionsForEngine = () => groupedModelOptions(authorizedModels, customModels, cfg.modelProviders);

  function updateCustomModel(id, patch) {
    onChange({
      customModels: customModels.map((model) => {
        if (model.id !== id) return model;
        const selection = patch.provider === undefined ? providerSelection(model) : patch.provider;
        const protocol = providerById.get(selection)?.protocol || patch.protocol || model.protocol;
        const providerPatch = (selection === JD_GATEWAY_SOURCE || joycodeGatewayProviders.some((p) => p.id === selection))
          ? gatewayProviderPatch(protocol)
          : { provider: selection, providerIds: selection ? [selection] : [], protocol };
        return { ...model, ...patch, ...providerPatch };
      }),
    });
  }

  function removeCustomModel(id) {
    onChange({ customModels: customModels.filter((model) => model.id !== id) });
  }

  function addCustomModel() {
    const target = newModel.target.trim();
    if (!target) return;
    const id = `custom_${Date.now().toString(36)}`;
    const provider = providerById.get(newModel.provider);
    const providerPatch = (newModel.provider === JD_GATEWAY_SOURCE || joycodeGatewayProviders.some((p) => p.id === newModel.provider))
      ? gatewayProviderPatch(newModel.protocol)
      : {
        provider: newModel.provider,
        providerIds: newModel.provider ? [newModel.provider] : [],
        protocol: provider?.protocol || newModel.protocol,
      };
    onChange({
      customModels: [
        ...customModels,
        {
          id,
          value: id,
          label: newModel.label.trim() || target,
          target,
          ...providerPatch,
          source: 'custom',
        },
      ],
    });
    setNewModel({ label: '', target: '', provider: JD_GATEWAY_SOURCE, protocol: 'openai-responses' });
  }

  function updateEngineConfig(engine, value) {
    onChange({
      engineModelConfig: {
        ...engineModelConfig,
        [engine]: value,
      },
    });
  }

  async function syncAuthorizedModels() {
    if (!window.agent?.syncJdGatewayModels || syncingModels) return;
    setSyncingModels(true);
    try {
      const result = await window.agent.syncJdGatewayModels();
      if (!result?.ok) throw new Error(result?.error || '授权模型同步失败');
      setCfg(result.config);
      message.success(`已同步 ${result.summary?.modelCount || 0} 个授权模型`);
    } catch (error) {
      message.error(error.message || '授权模型同步失败');
    } finally {
      setSyncingModels(false);
    }
  }

  const claudeConfig = engineModelConfig.claude || {};
  const claudeSlots = [
    { key: 'default', label: '默认模型' },
    { key: 'sonnet', label: 'Sonnet 映射模型' },
    { key: 'opus', label: 'Opus 映射模型' },
    { key: 'haiku', label: 'Haiku 映射模型' },
  ];

  return (
    <>
      {view === 'sources' ? (
        <>
      <ProviderConfiguration cfg={cfg} onChange={onChange} />
      <Field className="settings-execution-section" label="授权模型" info="从京东模型网关重新同步当前账号已授权的模型与 API Key。">
        <Button icon={<SyncOutlined />} loading={syncingModels} onClick={syncAuthorizedModels}>刷新授权</Button>
      </Field>
      <Field label="自定义模型" info="这里只管理可增删改的自定义模型；京东授权模型无需重复展示，配置引擎时可直接从下拉框选择。">
        <Flex vertical gap={6} style={{ width: '100%' }}>
            {customModels.map((model) => (
              <div key={model.id} className="settings-custom-model-row">
                <Input
                  size="small"
                  defaultValue={model.label}
                  placeholder="显示名称"
                  onBlur={(event) => updateCustomModel(model.id, { label: event.target.value.trim() || model.target })}
                />
                <Input
                  size="small"
                  defaultValue={model.target}
                  placeholder="模型 ID"
                  onBlur={(event) => updateCustomModel(model.id, { target: event.target.value.trim() })}
                />
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  value={providerSelection(model)}
                  options={providerOptions}
                  onChange={(provider) => updateCustomModel(model.id, { provider, providerIds: provider ? [provider] : [] })}
                />
                <Select
                  size="small"
                  style={{ width: '100%' }}
                  value={model.protocol}
                  disabled={providerSelection(model) !== JD_GATEWAY_SOURCE}
                  options={PROVIDER_PROTOCOL_OPTIONS}
                  onChange={(protocol) => updateCustomModel(model.id, { protocol })}
                />
                <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={() => removeCustomModel(model.id)} />
              </div>
            ))}
            <div className="settings-custom-model-row settings-custom-model-row--new">
              <Input
                size="small"
                value={newModel.label}
                placeholder="显示名称（可选）"
                onChange={(event) => setNewModel((current) => ({ ...current, label: event.target.value }))}
              />
              <Input
                size="small"
                value={newModel.target}
                placeholder="模型 ID"
                onChange={(event) => setNewModel((current) => ({ ...current, target: event.target.value }))}
                onPressEnter={addCustomModel}
              />
              <Select
                size="small"
                style={{ width: '100%' }}
                value={newModel.provider}
                options={providerOptions}
                onChange={(provider) => setNewModel((current) => ({
                  ...current,
                  provider,
                  protocol: providerById.get(provider)?.protocol || current.protocol,
                }))}
              />
              <Select
                size="small"
                style={{ width: '100%' }}
                value={newModel.protocol}
                disabled={newModel.provider !== JD_GATEWAY_SOURCE && !joycodeGatewayProviders.some((p) => p.id === newModel.provider)}
                options={PROVIDER_PROTOCOL_OPTIONS}
                onChange={(protocol) => setNewModel((current) => ({ ...current, protocol }))}
              />
              <Button size="small" type="dashed" disabled={!newModel.target.trim()} onClick={addCustomModel}>添加</Button>
            </div>
        </Flex>
      </Field>

        </>
      ) : (
        <>
      <Field className="settings-execution-section" label="Claude 模型配置" info="配置 Claude 可用的默认模型和三个别名映射。可选择任意协议模型，运行时会自动转换为 Claude Code 使用的 Anthropic Messages。">
        <Flex vertical gap={8} style={{ width: '100%' }}>
          <EngineRuntimeStatus runtimeId="claude" label={ENGINE_LABEL.claude} />
          {claudeSlots.map((slot) => (
            <Flex key={slot.key} align="center" gap={8}>
              <Text style={{ width: 108, flexShrink: 0 }}>{slot.label}</Text>
              <Select
                allowClear
                showSearch
                style={{ flex: 1 }}
                value={claudeConfig[slot.key] || undefined}
                placeholder="沿用 Claude CLI 配置"
                optionFilterProp="searchText"
                popupMatchSelectWidth={720}
                options={optionsForEngine('claude')}
                optionRender={(option) => renderModelOption(option, cfg.modelProviders)}
                onChange={(value) => updateEngineConfig('claude', { ...claudeConfig, [slot.key]: value || '' })}
              />
            </Flex>
          ))}
        </Flex>
      </Field>

      <Field label="Codex 模型配置" info="选择允许在 Codex 中使用的一个或多个模型。Anthropic Messages 与 OpenAI Chat 模型会自动转换为 Responses。">
        <Flex vertical gap={8} style={{ width: '100%' }}>
          <EngineRuntimeStatus runtimeId="codex" label={ENGINE_LABEL.codex} />
          <Select
            mode="multiple"
            allowClear
            showSearch
            style={{ width: '100%' }}
            value={engineModelConfig.codex || []}
            placeholder="选择 Codex 模型"
            optionFilterProp="searchText"
            popupMatchSelectWidth={720}
            options={optionsForEngine('codex')}
            optionRender={(option) => renderModelOption(option, cfg.modelProviders)}
            onChange={(models) => updateEngineConfig('codex', models)}
          />
        </Flex>
      </Field>

      <Field label="DSH 模型配置" info="选择允许在 DSH 中使用的一个或多个模型。Anthropic Messages 与 OpenAI Responses 模型会自动转换为 Chat Completions。">
        <Flex vertical gap={8} style={{ width: '100%' }}>
          <EngineRuntimeStatus runtimeId="deepseek" label={ENGINE_LABEL.deepseek} />
          <Select
            mode="multiple"
            allowClear
            showSearch
            style={{ width: '100%' }}
            value={engineModelConfig.deepseek || []}
            placeholder="选择 DSH 模型"
            optionFilterProp="searchText"
            popupMatchSelectWidth={720}
            options={optionsForEngine('deepseek')}
            optionRender={(option) => renderModelOption(option, cfg.modelProviders)}
            onChange={(models) => updateEngineConfig('deepseek', models)}
          />
        </Flex>
      </Field>

      <Field label="JoyCode 引擎" info="JoyCode 引擎的可用模型在「模型来源」统一同步，这里只检测与更新 joycode-cli 版本。">
        <EngineRuntimeStatus runtimeId="joycode" label={ENGINE_LABEL.joycode} />
      </Field>

        </>
      )}
    </>
  );
}

function QuickProfileSettings({ cfg, onChange, capabilities }) {
  const profiles = cfg.quickProfiles || [];
  const catalog = engineModelCatalog(cfg.modelCatalog);
  const engines = Object.keys(catalog).filter((engine) => isEngineAvailable(capabilities, engine));
  const updateProfile = (index, patch) => onChange({
    quickProfiles: profiles.map((profile, position) => position === index ? { ...profile, ...patch } : profile),
  });

  // 拖拽排序：组合的顺序就是会话右键菜单里的顺序。拖动时只改本地预览(不逐帧写配置)，
  // 松手才落盘；且提交的是预览出来的顺序，不是 drop 命中的那一行——实时预览已经把行换了位置，
  // 按命中行算会错位。
  const [dragPreview, setDragPreview] = useState(null);
  const dragFrom = useRef(null);
  const rows = dragPreview || profiles;

  const startDrag = (event, index) => {
    dragFrom.current = index;
    setDragPreview(profiles);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
  };
  const hoverRow = (event, index) => {
    const from = dragFrom.current;
    if (from === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const next = moveItem(rows, from, index);
    if (next === rows) return;
    dragFrom.current = index;
    setDragPreview(next);
  };
  const endDrag = async () => {
    // onDrop 和 onDragEnd 各会触发一次，靠 dragFrom 判断是否已收尾过。
    if (dragFrom.current === null) return;
    dragFrom.current = null;
    const next = dragPreview;
    // 等配置落盘后再撤预览，否则 cfg 还没回来，列表会先闪回旧顺序。
    if (next && next.some((profile, position) => profile !== profiles[position])) {
      await onChange({ quickProfiles: next });
    }
    setDragPreview(null);
  };

  return (
    <div className="settings-execution-card">
      <span className="settings-execution-step">4 · 常用组合</span>
      <Text type="secondary">右键点击会话的引擎、模型区域，即可快速切换已保存的组合；拖动左侧手柄可调整顺序。</Text>
      <Flex vertical gap={8} style={{ marginTop: 12 }}>
        {rows.map((profile, index) => (
          <Flex
            key={index}
            gap={8}
            align="center"
            wrap
            onDragOver={(event) => hoverRow(event, index)}
            onDrop={(event) => { event.preventDefault(); endDrag(); }}
            style={dragFrom.current === index ? { opacity: 0.5 } : undefined}
          >
            <span
              aria-label={`拖动调整组合 ${index + 1} 的顺序`}
              draggable
              onDragStart={(event) => startDrag(event, index)}
              onDragEnd={endDrag}
              style={{ cursor: 'grab', color: 'var(--ant-color-text-tertiary)', padding: '0 2px', lineHeight: 1 }}
            >
              <HolderOutlined />
            </span>
            <Select
              aria-label={`组合 ${index + 1} 的引擎`}
              style={{ width: 125 }}
              value={profile.engine}
              options={engines.map((engine) => ({ value: engine, label: ENGINE_LABEL[engine] }))}
              onChange={(engine) => updateProfile(index, {
                engine,
                model: modelForEngine(engine, '', cfg.modelCatalog),
                effort: effortForEngine(engine, profile.effort),
              })}
            />
            <Select
              aria-label={`组合 ${index + 1} 的模型`}
              style={{ width: 210 }}
              value={profile.model}
              options={(catalog[profile.engine] || []).map((model) => ({ value: model.value, label: model.label }))}
              onChange={(model) => updateProfile(index, { model })}
            />
            <Select
              aria-label={`组合 ${index + 1} 的推理强度`}
              style={{ width: 135 }}
              value={profile.effort || ''}
              options={[
                { value: '', label: '跟随引擎默认' },
                ...effortsForEngine(profile.engine).map((effort) => ({ value: effort, label: REASONING_EFFORT_LABEL[effort] })),
              ]}
              onChange={(effort) => updateProfile(index, { effort })}
            />
            <Button size="small" onClick={() => onChange({ quickProfiles: profiles.filter((_, position) => position !== index) })}>删除</Button>
          </Flex>
        ))}
        <Button size="small" style={{ alignSelf: 'flex-start' }} disabled={!engines.length} onClick={() => {
          const engine = engines.includes(cfg.defaultEngine) ? cfg.defaultEngine : engines[0];
          onChange({ quickProfiles: [...profiles, {
            engine,
            model: modelForEngine(engine, cfg.defaultModel, cfg.modelCatalog),
            effort: effortForEngine(engine, cfg.defaultEffort),
          }] });
        }}>添加组合</Button>
      </Flex>
    </div>
  );
}

function DefaultExecutionConfiguration({ cfg, onChange, capabilities, onManageModels, onManageSources }) {
  const { message, modal } = App.useApp();
  const defaultEngine = cfg.defaultEngine || 'claude';
  const reasoningEfforts = effortsForEngine(defaultEngine);
  return (
    <div className="settings-execution-page">
      <div className="settings-execution-intro">
        <Text strong>新任务如何执行</Text>
        <Text type="secondary">按引擎、模型、推理强度设置默认值；每个会话仍可单独调整。</Text>
      </div>
      <div className="settings-execution-card">
        <span className="settings-execution-step">1 · 选择引擎</span>
        <Field label="默认引擎" info="新会话默认使用的执行引擎。切换时会选用该引擎已配置的首个模型。">
          <Segmented
            block
            value={defaultEngine}
            onChange={async (engine) => {
              const firstReference = configuredModelReferences(cfg, engine)[0] || '';
              const profile = cfg.modelCatalog?.[engine]?.models?.find((model) => (
                model.modelRef === firstReference || model.id === firstReference || model.value === firstReference
              ));
              await onChange({ defaultEngine: engine, defaultModel: profile?.value ?? firstReference });
              await ensureRuntime(engine, { modal, message });
            }}
            options={['claude', 'codex', 'deepseek', 'joycode'].map((engine) => ({
              label: engine === 'joycode' && !isEngineAvailable(capabilities, engine)
                ? 'JoyCode（Intel Mac 暂不可用）'
                : ENGINE_LABEL[engine],
              value: engine,
              disabled: !isEngineAvailable(capabilities, engine),
            }))}
          />
        </Field>
      </div>
      <div className="settings-execution-card">
        <span className="settings-execution-step">2 · 选择模型</span>
        {defaultEngine === 'joycode' && isEngineAvailable(capabilities, 'joycode') ? (
          <Field label="默认模型" info="使用 JoyCode 官方模型，或跟随 CLI 当前配置。">
            <JoycodeModelPicker cfg={cfg} onChange={onChange} onManageSources={onManageSources} />
          </Field>
        ) : <ExecutionModelPicker cfg={cfg} onChange={onChange} onManageModels={onManageModels} />}
      </div>
      <div className="settings-execution-card">
        <span className="settings-execution-step">3 · 调整推理</span>
        <Field label="默认推理强度" info="新会话默认使用的推理强度；跟随引擎默认时不主动覆盖引擎配置。">
          <Select
            style={{ width: '100%' }}
            value={effortForEngine(defaultEngine, cfg.defaultEffort) || ''}
            disabled={reasoningEfforts.length === 0}
            options={[
              { label: '跟随引擎默认', value: '' },
              ...reasoningEfforts.map((effort) => ({
                label: REASONING_EFFORT_LABEL[effort] || effort,
                value: effort,
              })),
            ]}
            onChange={(effort) => onChange({ defaultEffort: effort || null })}
          />
          {reasoningEfforts.length === 0 ? <Text type="secondary">当前引擎不支持设置推理强度。</Text> : null}
        </Field>
      </div>
      <QuickProfileSettings cfg={cfg} onChange={onChange} capabilities={capabilities} />
      {defaultEngine !== 'joycode' ? (
        <div className="settings-execution-notice">
          <Text type="secondary">想使用其他模型？先在「模型来源」添加，再到「引擎模型」分配。</Text>
          <Button size="small" type="link" onClick={onManageSources}>查看模型来源</Button>
        </div>
      ) : null}
    </div>
  );
}

function GeneralSettings({ themeMode, onThemeChange, activeSection }) {
  const cfg = useStore((s) => s.cfg) || {};
  const setCfg = useStore((s) => s.setCfg);
  const [executionTab, setExecutionTab] = useState('defaults');
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const { message, modal } = App.useApp();

  const [ver, setVer] = useState('—');
  const [upd, setUpd] = useState(null);
  const [checking, setChecking] = useState(false);
  const [updResult, setUpdResult] = useState('');
  const [updating, setUpdating] = useState('');
  const [updateProgress, setUpdateProgress] = useState(0);
  const [capabilities, setCapabilities] = useState(ENGINE_CAPABILITIES_PENDING);
  const [whisper, setWhisper] = useState(null);      // whisper 安装状态
  const [whisperProgress, setWhisperProgress] = useState(null);
  const [headroomStatus, setHeadroomStatus] = useState(null);
  const [headroomBusy, setHeadroomBusy] = useState(false);
  const [authState, setAuthState] = useState({ loading: true, loggedIn: false, userInfo: null });
  const [authBusy, setAuthBusy] = useState(false);
  const [headroomProgress, setHeadroomProgress] = useState(null);
  const [workspaceOpeners, setWorkspaceOpeners] = useState([]);

  useEffect(() => {
    (async () => { if (window.agent) { const e = await window.agent.envInfo(); setVer(e?.version || '—'); } })();
    window.agent?.getCapabilities?.().then(setCapabilities).catch(() => {});
    window.agent?.workspaceOpeners?.().then((items) => {
      setWorkspaceOpeners(Array.isArray(items) ? items : []);
    }).catch(() => {});
    if (!window.agent) return;
    const removeUpdateProgress = window.agent.onUpdateProgress(({ step, percent }) => {
      setUpdating(step || '');
      if (Number.isFinite(percent)) setUpdateProgress(Math.max(0, Math.min(100, percent)));
    });
    const removeWhisperProgress = window.agent.onWhisperProgress((progress) => setWhisperProgress({
      ...progress,
      step: progress?.step || '正在安装语音模型…',
      percent: Number.isFinite(progress?.percent) ? Math.max(0, Math.min(100, progress.percent)) : 0,
    }));
    (async () => { if (window.agent.whisperStatus) setWhisper(await window.agent.whisperStatus()); })();
    // 每次打开设置读盘：拉取 ~/.codex/config.toml 的 model 当前值，供 codex 引擎展示
    return () => {
      removeUpdateProgress?.();
      removeWhisperProgress?.();
    };
  }, []);

  useEffect(() => {
    window.agent?.headroomStatus?.().then(setHeadroomStatus).catch(() => {});
    return window.agent?.onHeadroomProgress?.((progress) => setHeadroomProgress({
      ...progress,
      step: progress?.step || '正在安装 Headroom…',
      percent: Number.isFinite(progress?.percent) ? Math.max(0, Math.min(100, progress.percent)) : 0,
    }));
  }, []);

  useEffect(() => {
    window.agent?.auth?.getStatus()
 .then((result) => {
 const nextState = { loading: false, loggedIn: !!result?.loggedIn, userInfo: result?.userInfo || null };
 setAuthState(nextState);
 window.dispatchEvent(new CustomEvent('msg-agent:auth-changed', { detail: nextState }));
 })
      .catch(() => setAuthState({ loading: false, loggedIn: false, userInfo: null }));
  }, []);

  useEffect(() => {
    if (!headroomStatus?.starting) return undefined;
    const timer = setInterval(refreshHeadroomStatus, HEADROOM_STATUS_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [headroomStatus?.starting]);

  async function installWhisper() {
    setWhisperProgress({ step: '准备中…', percent: 0 });
    const r = await window.agent.whisperInstall();
    setWhisperProgress(null);
    if (r && r.ok) { if (window.agent.whisperStatus) setWhisper(await window.agent.whisperStatus()); }
    else { message.error('安装失败：' + ((r && r.error) || '未知')); }
  }

  async function patchCfg(patch) {
    const next = await window.agent.setConfig(patch);
    if (next) setCfg(next);
    return next;
  }
  const headroomConfig = cfg.headroom || {};
  async function refreshHeadroomStatus() {
    if (window.agent?.headroomStatus) setHeadroomStatus(await window.agent.headroomStatus());
  }
  async function toggleHeadroom(enabled) {
    setHeadroomBusy(true);
    setHeadroomProgress({ step: enabled ? '准备启用…' : '正在关闭…', percent: 0 });
    try {
      const result = await window.agent.setHeadroomEnabled(enabled);
      if (result?.config) setCfg(result.config);
      if (result?.status) setHeadroomStatus(result.status);
      if (!result?.ok) message.error(`Headroom ${enabled ? '启用' : '关闭'}失败：${result?.error || '未知错误'}`);
    } finally {
      setHeadroomBusy(false);
      setHeadroomProgress(null);
    }
  }
  async function installHeadroom() {
    setHeadroomBusy(true);
    setHeadroomProgress({ step: '准备安装…', percent: 0 });
    try {
      const result = await window.agent.installHeadroom();
      if (result?.status) setHeadroomStatus(result.status);
      if (!result?.ok) message.error(`Headroom 安装失败：${result?.error || '未知错误'}`);
    } finally {
      setHeadroomBusy(false);
      setHeadroomProgress(null);
    }
  }
  async function patchHeadroom(patch) {
    const previousConfig = cfg;
    const nextHeadroomConfig = { ...headroomConfig, ...patch };
    setCfg({ ...cfg, headroom: nextHeadroomConfig });
    setHeadroomBusy(true);
    try {
      await patchCfg({ headroom: nextHeadroomConfig });
      await refreshHeadroomStatus();
    } catch (error) {
      setCfg(previousConfig);
      message.error(`Headroom 配置保存失败：${error?.message || '未知错误'}`);
    } finally {
      setHeadroomBusy(false);
    }
  }
  // 邮件桥接是嵌套对象，合并后整体写回
  const mail = cfg.mailBridge || {};
  async function patchMail(patch) { await patchCfg({ mailBridge: { ...mail, ...patch } }); }
  // 邮件登录态(jdmail 约一天过期)
  const [mailReady, setMailReady] = useState(null);   // null=未查, true/false
  const [relogining, setRelogining] = useState(false);
  async function refreshMailStatus() { if (window.agent && window.agent.mailStatus) { const s = await window.agent.mailStatus(); setMailReady(!!(s && s.ready)); } }
  useEffect(() => { refreshMailStatus(); if (window.agent && window.agent.onMailOffline) window.agent.onMailOffline(() => setMailReady(false)); }, []);
  async function reloginMail() {
    setRelogining(true);
    const r = await window.agent.mailRelogin();
    setRelogining(false);
    if (r && r.ok) { setMailReady(true); message.success('邮箱已重新登录'); }
    else { message.error('登录失败：' + ((r && r.error) || '请确认已在 Chrome 登录 mail.jd.com')); }
  }

  async function loginJdAccount() {
    setAuthBusy(true);
    try {
      const result = await window.agent.auth.login();
      if (!result?.ok) {
        message.error(result?.error || '登录未完成');
        return;
      }
      const nextState = { loading: false, loggedIn: true, userInfo: result.userInfo || null };
      setAuthState(nextState);
      window.dispatchEvent(new CustomEvent('msg-agent:auth-changed', { detail: nextState }));
      message.success('登录成功');
    } catch (error) {
      message.error(error?.message || '登录失败');
    } finally {
      setAuthBusy(false);
    }
  }

  async function logoutJdAccount() {
    const confirmed = await new Promise((resolve) => {
      modal.confirm({
        title: '退出京东账号？',
        content: '仅退出本产品账号，不会清除内置浏览器中的登录状态。',
        okText: '退出登录',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!confirmed) return;
    setAuthBusy(true);
    try {
      const result = await window.agent.auth.logout();
      if (!result?.ok) {
        message.error(result?.error || '退出登录失败');
        return;
      }
      const nextState = { loading: false, loggedIn: false, userInfo: null };
      setAuthState(nextState);
      window.dispatchEvent(new CustomEvent('msg-agent:auth-changed', { detail: nextState }));
      message.success('已退出登录');
    } catch (error) {
      message.error(error?.message || '退出登录失败');
    } finally {
      setAuthBusy(false);
    }
  }
  // 语音交互(嵌套对象)
  const voice = cfg.voice || {};
  const shortcuts = { ...DEFAULT_SHORTCUTS, ...(cfg.shortcuts || {}) };
  async function patchVoice(patch) { await patchCfg({ voice: { ...voice, ...patch } }); }
  async function patchShortcut(key, shortcut) {
    const duplicated = shortcut && Object.entries(shortcuts).some(([name, value]) => name !== key && shortcutsConflict(value, shortcut));
    if (duplicated) {
      message.error('该快捷键已被其他操作占用');
      return;
    }
    await patchCfg({ shortcuts: { ...shortcuts, [key]: shortcut } });
  }
  async function tryVoice() {
    if (window.agent) await window.agent.speak({ text: '你好，我是 msg-agent，这是语音播报试听。', rate: voice.rate || 200, voiceName: voice.voiceName || '' });
  }

  async function checkUpdate() {
    setChecking(true); setUpdResult('检查中…');
    const info = await window.agent.checkUpdate();
    setChecking(false);
    setUpd(info);
    if (!info) { setUpdResult('检查失败'); return; }
    if (!info.sourceOk) setUpdResult('⚠️ ' + (info.reason || '无法检查') + (info.manualCmd ? `，手动：${info.manualCmd}` : ''));
    else if (info.hasUpdate && info.channel === 'release') setUpdResult(`发现新版本 ${info.latestVersion}`);
    else if (info.hasUpdate) setUpdResult(`有新版本，落后 ${info.behind} 次提交`);
    else setUpdResult('✓ 已是最新版本');
  }

  // 和顶部「有更新」入口一致：先弹窗展示更新内容，确认后才装。
  function promptUpdate() {
    if (updating || !upd?.hasUpdate) return;
    confirmUpdate(modal, upd, doUpdate);
  }

  async function doUpdate() {
    setUpdating('开始更新…');
    setUpdateProgress(0);
    const res = await window.agent.performUpdate();
    if (res && res.ok) { localStorage.removeItem(UPDATE_CHECK_CACHE_KEY); message.success('更新已准备完成，应用即将重启'); setUpd(null); }
    else if (res && res.canceled) { setUpdating(''); }
    else { message.error('更新失败：' + ((res && (res.reason || res.error)) || '未知')); setUpdating(''); setUpdateProgress(0); }
  }

  if (!cfg) return <Text type="secondary">加载中…</Text>;

  return (
    <Flex vertical gap={22} style={{ paddingTop: 4 }}>
      <Section title="京东账号" hidden={activeSection !== 'account'}>
        <Flex justify="space-between" align="center" gap={16}>
          <Flex vertical gap={4} style={{ minWidth: 0 }}>
            <Flex align="center" gap={8}>
              <Text strong>{authState.userInfo?.name || (authState.loggedIn ? '已登录' : '未登录')}</Text>
              {authState.loading ? <Tag>检测中…</Tag> : authState.loggedIn ? <Tag color="green">已登录</Tag> : <Tag>未登录</Tag>}
            </Flex>
            {authState.userInfo?.department ? <Text type="secondary">{authState.userInfo.department}</Text> : null}
            <Text type="secondary" style={{ fontSize: 12 }}>用于获取京东用户信息和访问需要产品登录态的内部服务；内置浏览器登录态独立管理。</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>首次登录后会自动同步模型授权、安装 JoyCode CLI，并在 JoyCode 登录后同步网关模型。</Text>
          </Flex>
          {authState.loggedIn ? (
            <Button danger loading={authBusy} onClick={logoutJdAccount}>退出登录</Button>
          ) : (
            <Button type="primary" loading={authBusy} onClick={loginJdAccount}>登录</Button>
          )}
        </Flex>
        <Flex align="center" gap={8} style={{ marginTop: 10 }} wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {cfg.firstRunSetup?.completedAt
              ? `首次初始化完成：${new Date(cfg.firstRunSetup.completedAt).toLocaleString('zh-CN')}`
              : '首次初始化尚未完成'}
          </Text>
          <Button
            size="small"
            type="link"
            disabled={!authState.loggedIn || authBusy}
            onClick={() => window.dispatchEvent(new CustomEvent('msg-agent:first-run-setup:restart'))}
          >
            重新运行初始化
          </Button>
        </Flex>
      </Section>

      <Section title="外观" hidden={activeSection !== 'appearance'}>
        <Field label="主题">
          <Segmented block value={themeMode} onChange={onThemeChange} options={THEME_OPTIONS} />
        </Field>
        {isMac ? (
          <Field label="灵动岛" info="在屏幕刘海区域展示任务运行状态、完成结果和待确认提醒">
            <Flex justify="space-between" align="center">
              <span style={{ fontSize: 13 }}>显示灵动岛</span>
              <Switch checked={cfg.showNotch !== false} onChange={(value) => patchCfg({ showNotch: value })} />
            </Flex>
          </Field>
        ) : null}
      </Section>

      <Section title="内置浏览器" info="使用 Electron 隔离会话打开和调试网页" hidden={activeSection !== 'browser'}>
        <Field label="浏览器入口" info="关闭后隐藏顶部浏览器按钮；已有网页会话仍保留在本机">
          <Flex justify="space-between" align="center">
            <span style={{ fontSize: 13 }}>启用内置浏览器</span>
            <Switch checked={cfg.builtInBrowserEnabled !== false} onChange={(value) => patchCfg({ builtInBrowserEnabled: value })} />
          </Flex>
        </Field>
        <Text type="secondary" style={{ fontSize: 12 }}>
          启用后，Agent 在内置浏览器打开期间可直接读取和操作当前标签页；关闭浏览器后停止访问。除非明确指定 Chrome，否则网页验证优先使用内置浏览器。
        </Text>
      </Section>

      <Section title="电脑操作" info="Agent 通过 macOS 辅助功能和屏幕录制读取应用界面，并在已授权应用里执行点击、输入、滚动。默认关闭" hidden={activeSection !== 'computer'}>
        <ComputerUseSettings cfg={cfg} patchCfg={patchCfg} />
      </Section>

      <Section title="快捷键" info="点击输入框后按下组合键；Mac 可单按 Control/Option/Command，或连续按两次修饰键；Delete 或 Backspace 可清空" hidden={activeSection !== 'shortcuts'}>
        <Field label="唤醒并打开应用（系统全局）">
          <ShortcutInput value={shortcuts.showApp} onChange={(value) => patchShortcut('showApp', value)} />
        </Field>
        <Field label="搜索会话全文、项目">
          <ShortcutInput value={shortcuts.search} onChange={(value) => patchShortcut('search', value)} />
        </Field>
        <Field label="用内置编辑器打开">
          <ShortcutInput value={shortcuts.openBuiltInEditor} onChange={(value) => patchShortcut('openBuiltInEditor', value)} />
        </Field>
        <Field label="打开内置终端">
          <ShortcutInput value={shortcuts.openTerminal} onChange={(value) => patchShortcut('openTerminal', value)} />
        </Field>
        <Field label="搜索仓库全文">
          <ShortcutInput value={shortcuts.searchWorkspaceText} onChange={(value) => patchShortcut('searchWorkspaceText', value)} />
        </Field>
        <Field label="搜索仓库文件">
          <ShortcutInput value={shortcuts.searchWorkspaceFile} onChange={(value) => patchShortcut('searchWorkspaceFile', value)} />
        </Field>
        <Field label="聚焦当前会话输入框">
          <ShortcutInput value={shortcuts.focusComposer} onChange={(value) => patchShortcut('focusComposer', value)} />
        </Field>
        <Field label="发起新任务">
          <ShortcutInput value={shortcuts.newConversation} onChange={(value) => patchShortcut('newConversation', value)} />
        </Field>
        <Field label="切换执行中的任务会话">
          <ShortcutInput value={shortcuts.switchRunningConversation} onChange={(value) => patchShortcut('switchRunningConversation', value)} />
        </Field>
        {isMac ? (
          <Field label="开启/关闭灵动岛">
            <ShortcutInput value={shortcuts.toggleNotch} onChange={(value) => patchShortcut('toggleNotch', value)} />
          </Field>
        ) : null}
      </Section>

      <Section title="执行" hidden={activeSection !== 'execution'}>
        <Tabs
          className="settings-execution-tabs"
          activeKey={executionTab}
          onChange={setExecutionTab}
          items={[
            {
              key: 'defaults',
              label: '默认执行',
              children: <DefaultExecutionConfiguration cfg={cfg} onChange={patchCfg} capabilities={capabilities} onManageModels={() => setExecutionTab('engines')} onManageSources={() => setExecutionTab('sources')} />,
            },
            {
              key: 'engines',
              label: '引擎模型',
              children: <div className="settings-execution-page">
                <div className="settings-execution-intro">
                  <Text strong>为引擎分配可用模型</Text>
                  <Text type="secondary">先在「模型来源」准备模型，再选择每个引擎可使用的模型。协议不一致时会自动转换。</Text>
                  <Button size="small" type="link" onClick={() => setExecutionTab('sources')}>管理模型来源</Button>
                </div>
                <EngineModelConfiguration cfg={cfg} onChange={patchCfg} view="engines" />
              </div>,
            },
            {
              key: 'sources',
              label: '模型来源',
              children: <div className="settings-execution-page">
                <div className="settings-execution-intro">
                  <Text strong>连接与管理模型</Text>
                  <Text type="secondary">授权模型可直接刷新；接入其他服务时，先添加 Provider，再添加自定义模型。</Text>
                </div>
                <EngineModelConfiguration cfg={cfg} onChange={patchCfg} view="sources" />
                <JoycodeSourceSection cfg={cfg} />
              </div>,
            },
            {
              key: 'advanced',
              label: '运行选项',
              children: <div className="settings-execution-page">
                <div className="settings-execution-intro">
                  <Text strong>运行方式</Text>
                  <Text type="secondary">工作区打开方式、上下文压缩和并发等选项，不影响默认模型选择。</Text>
                </div>
        <Field label="默认打开方式" info="点击会话工作区的打开按钮时，默认使用这里选择的工具">
          <Select
            style={{ width: '100%' }}
            value={cfg.defaultWorkspaceOpener || 'vscode'}
            onChange={(value) => patchCfg({ defaultWorkspaceOpener: value })}
            options={[
              { label: '内置编辑器', value: 'builtin' },
              ...workspaceOpeners.map((opener) => ({ label: opener.label, value: opener.id })),
              ...(!workspaceOpeners.some((opener) => opener.id === (cfg.defaultWorkspaceOpener || 'vscode'))
                && (cfg.defaultWorkspaceOpener || 'vscode') !== 'builtin'
                ? [{
                  label: `${(cfg.defaultWorkspaceOpener || 'vscode') === 'vscode' ? 'VSCode' : (cfg.defaultWorkspaceOpener || 'vscode')}（未检测到）`,
                  value: cfg.defaultWorkspaceOpener || 'vscode',
                  disabled: true,
                }]
                : []),
            ]}
          />
        </Field>
        <Field label="上下文压缩" info="可选启用应用私有的 Headroom，本地压缩工具输出和历史上下文后再请求模型；不会经过 dongcc。异常时自动降级为原链路直连。">
          <Flex vertical gap={10}>
            <SwitchRow
              label="使用 Headroom"
              checked={!!headroomConfig.enabled}
              disabled={headroomBusy}
              onChange={toggleHeadroom}
            />
            {headroomProgress ? (
              <Flex vertical gap={4}>
                <Progress percent={installPercent(headroomProgress)} size="small" status="active" />
                <Text type="secondary" style={{ fontSize: 12 }}>{headroomProgress.step}</Text>
                {downloadDetail(headroomProgress) ? <Text type="secondary" style={{ fontSize: 12 }}>{downloadDetail(headroomProgress)}</Text> : null}
              </Flex>
            ) : null}
            {headroomConfig.enabled ? (
              <>
                <Flex align="center" gap={8} wrap>
                  <Tag color={headroomStatus?.running ? 'green' : headroomStatus?.starting ? 'processing' : headroomStatus?.installed ? 'gold' : 'default'}>
                    {headroomStatus?.running
                      ? `运行中 · ${headroomStatus.version}`
                      : headroomStatus?.starting
                        ? `启动中 · ${headroomStatus.version}`
                        : headroomStatus?.installed
                          ? `已安装 · ${headroomStatus.version}`
                          : '未安装'}
                  </Tag>
                  {!headroomStatus?.running && !headroomStatus?.starting && !headroomBusy ? (
                    <Button size="small" onClick={installHeadroom}>{headroomStatus?.installed ? '重新启动' : '安装并启动'}</Button>
                  ) : null}
                </Flex>
                <Segmented
                  block
                  disabled={headroomBusy}
                  value={headroomConfig.mode || 'token'}
                  onChange={(mode) => patchHeadroom({ mode })}
                  options={[{ label: '优先压缩', value: 'token' }, { label: '优先缓存', value: 'cache' }]}
                />
                <Flex align="center" justify="space-between" gap={12}>
                  <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>本地代理端口</Text>
                  <InputNumber
                    size="small"
                    min={1024}
                    max={65535}
                    value={headroomConfig.port || 8787}
                    disabled={headroomBusy}
                    onChange={(port) => port && patchHeadroom({ port })}
                    style={{ width: 100 }}
                  />
                </Flex>
                {headroomStatus?.error ? <Text type="danger" style={{ fontSize: 12 }}>{headroomStatus.error}</Text> : null}
                <Text type="secondary" style={{ fontSize: 12 }}>首次启用会安装 Headroom，首次压缩时可能继续下载模型；关闭后立即恢复原有 Claude/Codex 请求链路。</Text>
              </>
            ) : null}
          </Flex>
        </Field>
        <Field label="轻量验收" info="新代码任务完成后的默认是否执行轻量验收；任务卡片里仍可单独开关。">
          <SwitchRow
            label="代码任务完成后默认执行轻量验收"
            checked={cfg.autoReview !== false}
            onChange={(checked) => patchCfg({ autoReview: checked })}
          />
        </Field>
        <Field label="并发任务上限" info="同项目忙时自动分流到 backup 副本">
          <Flex align="center" gap={8}>
            <Button size="small" onClick={() => patchCfg({ concurrent: Math.max(1, (cfg.concurrent || 3) - 1) })}>−</Button>
            <InputNumber size="small" min={1} max={8} value={cfg.concurrent || 3} onChange={(v) => v && patchCfg({ concurrent: v })} style={{ width: 56 }} controls={false} />
            <Button size="small" onClick={() => patchCfg({ concurrent: Math.min(8, (cfg.concurrent || 3) + 1) })}>+</Button>
          </Flex>
        </Field>
        <Field label="快捷发送" info="每行一条，显示在“发送”按钮的右键菜单；点击后直接发送">
          <Input.TextArea
            defaultValue={(cfg.quickMessages || []).join('\n')}
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder="继续"
            onBlur={(e) => patchCfg({
              quickMessages: e.target.value.split(/\n+/).map((item) => item.trim()).filter(Boolean),
            })}
          />
        </Field>
              </div>,
            },
          ]}
        />
      </Section>

      <Section title="权限" hidden={activeSection !== 'permissions'}>
        <Field
          label="选择新会话的默认权限模式"
          info="仅影响之后创建的普通会话；已有会话保持原权限。selfDev 始终使用完全访问。"
          hintRisk={(cfg.defaultPermissionMode || 'acceptEdits') === 'bypassPermissions'}
        >
          <Segmented
            block
            value={cfg.defaultPermissionMode || 'acceptEdits'}
            onChange={(value) => patchCfg({ defaultPermissionMode: value })}
            options={[
              { label: '只读', value: 'plan' },
              { label: '工作区写入', value: 'acceptEdits' },
              { label: '完全访问', value: 'bypassPermissions' },
            ]}
          />
          <Text style={{ display: 'block', marginTop: 6, fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>
            {{
              plan: '只能读取和分析，不能修改文件。',
              acceptEdits: '可在项目工作区内修改文件，禁止访问工作区外部。',
              bypassPermissions: '跳过审批与沙箱限制，可访问整台电脑，请谨慎使用。',
            }[cfg.defaultPermissionMode || 'acceptEdits']}
          </Text>
        </Field>
      </Section>

      <Section title="通知与监听" hidden={activeSection !== 'notifications'}>
        <SwitchRow label="内置 inbox 监听" info="开启后，往 inbox/ 丢文件也会自动处理"
          checked={!!cfg.inboxWatch} onChange={(v) => patchCfg({ inboxWatch: v })} />
        <SwitchRow label="完成后桌面通知" info="点击通知可回到应用查看执行结果"
          checked={!!cfg.notify} onChange={(v) => patchCfg({ notify: v })} />
        <SwitchRow label="任务完成提示音" info="仅在整个任务执行完成时播放；关闭后仍显示桌面通知"
          checked={cfg.completionSound !== false} disabled={!cfg.notify} onChange={(value) => patchCfg({ completionSound: value })} />
      </Section>

      <Section title="JoyAnywhere" hidden={activeSection !== 'joyanywhere'}>
        <JoyAnywhereSettings config={cfg.joyAnywhere} onChange={patchCfg} />
      </Section>

      <Section title="邮件桥接插件" hidden={activeSection !== 'mail'}>
        <Field label="手机发邮件→电脑处理→回信" info="需先装 jdmail 并登录。安全：仅白名单发件人+含口令的邮件才处理，默认只读。自动模式=锁屏(离开)开、解锁(回来)关,并自动防睡眠保证轮询不断。">
          <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>开关模式</Text>
          <Segmented block size="small" style={{ marginTop: 4, marginBottom: 8 }}
            value={mail.mode || 'off'} onChange={(v) => patchMail({ mode: v })}
            options={[{ label: '关', value: 'off' }, { label: '常开', value: 'on' }, { label: '自动(锁屏时)', value: 'auto' }]} />
          {(mail.mode || 'off') !== 'off' ? <>
            <Flex align="center" gap={8} style={{ marginBottom: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>邮箱登录</span>
              {mailReady == null ? <Tag>检测中…</Tag> : mailReady ? <Tag color="green">✓ 已登录</Tag> : <Tag color="red">已掉线</Tag>}
              <Button size="small" loading={relogining} onClick={reloginMail}>重新登录</Button>
              <InfoTip text="jdmail 登录态约一天过期。掉线时会桌面通知,点「重新登录」从 Chrome 提取登录态(需先在 Chrome 登录 mail.jd.com)。" />
            </Flex>
            <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>发件人白名单(逗号分隔，只处理这些邮箱)</Text>
            <Input size="small" placeholder="you@jd.com" style={{ marginTop: 4, marginBottom: 8 }}
              defaultValue={(mail.whitelist || []).join(', ')}
              onBlur={(e) => patchMail({ whitelist: e.target.value.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean) })} />
            <Flex align="center" gap={8}>
              <span style={{ fontSize: 13, flexShrink: 0 }}>口令</span>
              <Input size="small" style={{ width: 120 }} defaultValue={mail.secret || '#agent'} onBlur={(e) => patchMail({ secret: e.target.value.trim() || '#agent' })} />
              <span style={{ fontSize: 13, flexShrink: 0 }}>允许写</span>
              <Switch size="small" checked={!!mail.allowWrite} onChange={(v) => patchMail({ allowWrite: v })} />
            </Flex>
          </> : null}
        </Field>
      </Section>

        <Section title="语音交互插件" hidden={activeSection !== 'voice'}>
        <Field label="语音播报 + 语音输入" info="播报用 macOS say(零依赖);语音输入(说话→文字)需 whisper 模型。全自动对话:念完自动开麦连续听,停顿转文字,说'发送'立即发,闲置停止。">
          <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
            <span style={{ fontSize: 13 }}>开启语音播报</span>
            <Switch checked={!!voice.enabled} onChange={(v) => patchVoice({ enabled: v })} />
          </Flex>
          {voice.enabled ? <>
            <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>播报范围</Text>
            <Segmented block size="small" style={{ marginTop: 4, marginBottom: 8 }}
              value={voice.scope || 'result'} onChange={(v) => patchVoice({ scope: v })}
              options={[{ label: '仅需拍板', value: 'needs' }, { label: '结果也念', value: 'result' }, { label: '全部', value: 'all' }]} />
            <Flex align="center" gap={8} wrap style={{ marginBottom: 8 }}>
              <span style={{ fontSize: 13, flexShrink: 0 }}>语速</span>
              <InputNumber size="small" min={100} max={400} step={20} value={voice.rate ?? 200} onChange={(v) => v && patchVoice({ rate: v })} style={{ width: 76 }} />
              <span style={{ fontSize: 13, flexShrink: 0 }}>嗓音</span>
              <Input size="small" style={{ width: 110 }} placeholder="系统默认" defaultValue={voice.voiceName || ''} onBlur={(e) => patchVoice({ voiceName: e.target.value.trim() })} />
              <Button size="small" onClick={tryVoice}>🔊 试听</Button>
            </Flex>
            <Flex justify="space-between" align="center" style={{ marginBottom: voice.loop ? 6 : 0 }}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>全自动对话</span>
                <InfoTip text="念完自动开麦连续听:停顿(如3秒)把刚说的转文字填入并继续听;说'发送'立即发出;闲置(如5秒)没声音则停止。需 whisper 模型。" />
              </div>
              <Switch checked={!!voice.loop} onChange={(v) => patchVoice({ loop: v })} />
            </Flex>
            {voice.loop ? <Flex align="center" gap={8} wrap>
              <span style={{ fontSize: 13, flexShrink: 0 }}>发送词</span>
              <Input size="small" style={{ width: 70 }} defaultValue={voice.sendWord || '发送'} onBlur={(e) => patchVoice({ sendWord: e.target.value.trim() || '发送' })} />
              <span style={{ fontSize: 13, flexShrink: 0 }}>停顿</span>
              <InputNumber size="small" min={1} max={10} value={voice.pauseSec ?? 3} onChange={(v) => v && patchVoice({ pauseSec: v })} style={{ width: 52 }} />
              <span style={{ fontSize: 13, flexShrink: 0 }}>秒</span>
              <span style={{ fontSize: 13, flexShrink: 0 }}>闲置</span>
              <InputNumber size="small" min={2} max={30} value={voice.idleSec ?? 5} onChange={(v) => v && patchVoice({ idleSec: v })} style={{ width: 52 }} />
              <span style={{ fontSize: 13, flexShrink: 0 }}>秒</span>
            </Flex> : null}
          </> : null}
          <Flex align="center" gap={8} wrap style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--ant-color-border)' }}>
            <span style={{ fontSize: 13 }}>语音模型</span>
            {whisper == null ? <Tag>检测中…</Tag>
              : whisper.ready ? <Tag color="green">✓ 已就绪</Tag>
              : <Tag color="orange">未安装</Tag>}
            {whisper && !whisper.ready ? (
              <Button size="small" type="primary" loading={!!whisperProgress} onClick={installWhisper}
                disabled={!whisper.hasBrew && !whisper.binInstalled}>⬇️ 一键安装</Button>
            ) : null}
            <InfoTip text={whisper && whisper.binInstalled ? '需下载中文模型(约 500MB)' : (whisper && whisper.hasBrew ? '将用 brew 装 whisper-cpp + 下模型(约 500MB)' : '语音输入需 whisper;播报不依赖它')} />
          </Flex>
          {whisperProgress ? (
            <Flex vertical gap={4} style={{ marginTop: 6 }}>
              <Progress percent={installPercent(whisperProgress)} size="small" status="active" />
              <Text type="secondary" style={{ fontSize: 12 }}>{whisperProgress.step}</Text>
              {downloadDetail(whisperProgress) ? <Text type="secondary" style={{ fontSize: 12 }}>{downloadDetail(whisperProgress)}</Text> : null}
            </Flex>
          ) : null}
        </Field>
      </Section>

      {activeSection === 'cache' ? <CacheSettings /> : null}
      <Section title="版本与更新" hidden={activeSection !== 'updates'}>
        <Field label="版本与更新" info="检查并安装 msg-agent 的最新正式版本">
          <Flex gap={20} wrap style={{ marginBottom: 8 }}>
            <Text style={{ fontSize: 13 }}>当前版本：{ver === '—' || ver.startsWith('v') ? ver : `v${ver}`}</Text>
            <Text style={{ fontSize: 13 }}>最新版本：{upd?.latestVersion ? (upd.latestVersion.startsWith('v') ? upd.latestVersion : `v${upd.latestVersion}`) : '尚未检查'}</Text>
          </Flex>
          <Flex gap={8} wrap>
            <Button size="small" loading={checking} onClick={checkUpdate}>检查更新</Button>
            {upd && upd.hasUpdate ? <Button size="small" type="primary" loading={!!updating} onClick={promptUpdate}>⬆️ 立即更新</Button> : null}
            {upd?.releasePage ? <Button size="small" onClick={() => openLink(upd.releasePage)}>查看发行版</Button> : null}
          </Flex>
          {updating ? <Flex vertical gap={4} style={{ marginTop: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>{updating}</Text>
            {upd?.channel === 'release' ? <Progress percent={updateProgress} size="small" status="active" /> : null}
          </Flex> : null}
          {updResult ? <div style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', marginTop: 6 }}>{updResult}</div> : null}
        </Field>
      </Section>
    </Flex>
  );
}

// 右侧设置面板：通用设置 + 项目管理两个 tab
const Settings = React.forwardRef(function Settings({ initialSection = 'general', themeMode, onThemeChange, onProjectsChange, onClose }, ref) {
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const [activeSection, setActiveSection] = useState(initialSection);
  const [activeGeneralSection, setActiveGeneralSection] = useState('appearance');
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [savingBeforeClose, setSavingBeforeClose] = useState(false);
  const projectSettingsRef = useRef(null);
  const sections = [
    { key: 'general', label: '通用', description: '应用偏好与运行方式', icon: <SettingOutlined /> },
    { key: 'projects', label: '项目', icon: <FolderOpenOutlined /> },
    { key: 'memory', label: '记忆', icon: <BulbOutlined />, content: <MemorySettings /> },
    { key: 'metrics', label: '数据', icon: <BarChartOutlined />, content: <MetricsPanel /> },
  ];
  const generalSections = [
    { key: 'account', label: '账号' },
    { key: 'appearance', label: '外观' },
    { key: 'browser', label: '内置浏览器' },
    ...(isMac ? [{ key: 'computer', label: '电脑操作' }] : []),
    { key: 'shortcuts', label: '快捷键' },
    { key: 'execution', label: '执行' },
    { key: 'permissions', label: '权限' },
    { key: 'notifications', label: '通知与监听' },
    { key: 'joyanywhere', label: 'JoyAnywhere' },
    { key: 'mail', label: '邮件插件' },
    ...(isMac ? [{ key: 'voice', label: '语音插件' }] : []),
    { key: 'cache', label: '缓存管理' },
    { key: 'updates', label: '版本与更新' },
  ];
  const currentSection = sections.find((section) => section.key === activeSection) || sections[0];

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  function requestClose() {
    if (closeConfirmOpen) return;
    if (!projectSettingsRef.current?.hasUnsavedChanges()) {
      onClose();
      return;
    }
    setCloseConfirmOpen(true);
  }

  async function saveAndClose() {
    setSavingBeforeClose(true);
    const saved = await projectSettingsRef.current?.saveAll();
    setSavingBeforeClose(false);
    if (!saved) return;
    setCloseConfirmOpen(false);
    onClose();
  }

  useImperativeHandle(ref, () => ({ requestClose }));

  return (
    <Flex className="settings-panel" vertical>
      <div className="settings-panel-header">
        <div className="settings-panel-title">
          <span className="settings-panel-icon"><SettingOutlined /></span>
          <span><strong>偏好设置</strong><small>配置 Agent 与工作空间</small></span>
        </div>
        <Button type="text" icon={<CloseOutlined />} onClick={requestClose} aria-label="关闭设置" />
      </div>
      <nav className="settings-primary-nav" aria-label="设置分类" role="tablist">
          {sections.map((section) => (
            <button
              key={section.key}
              type="button"
              role="tab"
              id={`settings-tab-${section.key}`}
              aria-controls={`settings-panel-${section.key}`}
              aria-selected={section.key === activeSection}
              className={`settings-primary-button${section.key === activeSection ? ' is-active' : ''}`}
              onClick={() => setActiveSection(section.key)}
            >
              <span className="settings-primary-icon">{section.icon}</span>
              <span className="settings-primary-label">{section.label}</span>
            </button>
          ))}
      </nav>
      <div className={`settings-layout${activeSection === 'general' ? '' : ' settings-layout--single'}`}>
        {activeSection === 'general' ? (
          <nav className="settings-secondary-nav" aria-label="通用设置分类" role="tablist">
            {generalSections.map((section) => (
              <button
                key={section.key}
                type="button"
                role="tab"
                id={`settings-general-tab-${section.key}`}
                aria-controls={`settings-general-panel-${section.key}`}
                aria-selected={section.key === activeGeneralSection}
                className={`settings-secondary-button${section.key === activeGeneralSection ? ' is-active' : ''}`}
                onClick={() => setActiveGeneralSection(section.key)}
              >
                {section.label}
              </button>
            ))}
          </nav>
        ) : null}
        <section
          className="settings-content"
          role="tabpanel"
          id={activeSection === 'general' ? `settings-general-panel-${activeGeneralSection}` : `settings-panel-${currentSection.key}`}
          aria-labelledby={activeSection === 'general' ? `settings-general-tab-${activeGeneralSection}` : `settings-tab-${currentSection.key}`}
        >
          <div className="settings-tab-content">
            {activeSection === 'general'
              ? <GeneralSettings themeMode={themeMode} onThemeChange={onThemeChange} activeSection={activeGeneralSection} />
              : activeSection === 'projects' ? null : currentSection.content}
            <div hidden={activeSection !== 'projects'} style={{ height: '100%' }}>
              <ProjectSettings ref={projectSettingsRef} onProjectsChange={onProjectsChange} />
            </div>
          </div>
        </section>
      </div>
      <Modal
        open={closeConfirmOpen}
        title="项目配置尚未保存"
        onCancel={() => setCloseConfirmOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setCloseConfirmOpen(false)}>取消</Button>,
          <Button key="discard" onClick={() => { setCloseConfirmOpen(false); onClose(); }}>不保存</Button>,
          <Button key="save" type="primary" loading={savingBeforeClose} onClick={saveAndClose}>保存并关闭</Button>,
        ]}
        centered
      >
        是否保存对项目配置的修改？
      </Modal>
    </Flex>
  );
});

export default Settings;
