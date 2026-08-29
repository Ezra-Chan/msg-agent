import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Segmented, Typography, Flex, Switch, Button, InputNumber, Tag, App, Input, Tooltip, Select, Progress, Modal } from 'antd';
import { BarChartOutlined, BulbOutlined, CloseOutlined, FolderOpenOutlined, InfoCircleOutlined, SettingOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import ProjectSettings from './ProjectSettings.jsx';
import MemorySettings from './MemorySettings.jsx';
import MetricsPanel from './MetricsPanel.jsx';
import { ENGINE_LABEL, modelForEngine, modelsForEngine } from '../constants/engines.js';
import { THEME_OPTIONS } from '../constants/theme.js';
import { createShortcutEventTracker, DEFAULT_SHORTCUTS, MODIFIER_TAP_INTERVAL_MS, shortcutLabel, shortcutsConflict } from '../utils/shortcuts.js';
import { ensureRuntime } from '../utils/runtimeInstall.jsx';
import { downloadDetail, installPercent } from '../utils/installProgress.js';

const { Text } = Typography;
const HEADROOM_STATUS_POLL_INTERVAL_MS = 1000;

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
function Field({ label, hint, hintRisk, info, children }) {
  const tip = info || hint;   // info 优先；兼容旧 hint
  return (
    <div>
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

function providerSupportsEngine(engine, protocol) {
  if (engine === 'claude') return protocol === 'anthropic';
  return protocol !== 'anthropic';
}

function ProviderConfiguration({ cfg, onChange }) {
  const { message, modal } = App.useApp();
  const providers = cfg.modelProviders || [];
  const [secretStatus, setSecretStatus] = useState({});

  async function refreshSecretStatus() {
    if (!window.agent?.getProviderSecretStatus) return;
    setSecretStatus(await window.agent.getProviderSecretStatus(providers.map((provider) => provider.id)));
  }

  useEffect(() => { refreshSecretStatus(); }, [providers.map((provider) => provider.id).join(',')]);

  function updateProvider(id, patch) {
    const next = {
      modelProviders: providers.map((provider) => (
        provider.id === id ? { ...provider, ...patch } : provider
      )),
    };
    if (patch.protocol) {
      next.modelCatalog = Object.fromEntries(Object.entries(cfg.modelCatalog || {}).map(([engine, entry]) => [
        engine,
        {
          ...entry,
          models: (entry.models || []).map((model) => {
            const incompatible = model.provider === id && !providerSupportsEngine(engine, patch.protocol);
            return incompatible ? { ...model, provider: '' } : model;
          }),
        },
      ]));
    }
    onChange(next);
  }

  async function removeProvider(id) {
    await window.agent.setProviderSecret(id, '');
    const modelCatalog = Object.fromEntries(Object.entries(cfg.modelCatalog || {}).map(([engine, entry]) => [
      engine,
      { ...entry, models: (entry.models || []).map((model) => model.provider === id ? { ...model, provider: '' } : model) },
    ]));
    await onChange({ modelProviders: providers.filter((provider) => provider.id !== id), modelCatalog });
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
    <Field label="模型供应商" info="配置服务地址、协议和密钥。密钥使用系统安全存储加密，不写入 config.json。Codex 使用 Chat Completions、DeepSeek 使用 Responses 时会由应用内置代理自动转换。">
      <Flex vertical gap={10} style={{ width: '100%' }}>
        {providers.map((provider) => (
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

function ModelConfiguration({ cfg, onChange }) {
  const defaultDeepSeekModel = 'deepseek-v4-flash';
  const [newCodexLabel, setNewCodexLabel] = useState('');
  const [newCodexModel, setNewCodexModel] = useState('');
  const [newCodexProvider, setNewCodexProvider] = useState('');
  const [newDeepSeekLabel, setNewDeepSeekLabel] = useState('');
  const [newDeepSeekModel, setNewDeepSeekModel] = useState('');
  const [newDeepSeekProvider, setNewDeepSeekProvider] = useState('');
  const claudeModels = modelsForEngine('claude', cfg.modelCatalog);
  const codexModels = modelsForEngine('codex', cfg.modelCatalog);
  const deepseekModels = modelsForEngine('deepseek', cfg.modelCatalog);
  const providers = cfg.modelProviders || [];
  const providerOptions = (engine) => [
    { value: '', label: '沿用 CLI 配置' },
    ...providers.filter((provider) => providerSupportsEngine(engine, provider.protocol))
      .map((provider) => ({ value: provider.id, label: provider.label })),
  ];

  async function saveModels(engine, models, defaultModelPatch) {
    const currentEngine = cfg.modelCatalog?.[engine] || {};
    const patch = {
      modelCatalog: {
        ...(cfg.modelCatalog || {}),
        [engine]: {
          ...currentEngine,
          label: currentEngine.label || ENGINE_LABEL[engine] || engine,
          models,
        },
      },
      ...(defaultModelPatch || {}),
    };
    await onChange(patch);
  }

  function updateClaudeModel(value, patch) {
    saveModels('claude', claudeModels.map((model) => (
      model.value === value ? { ...model, ...patch } : model
    )));
  }

  function updateCodexModel(previousValue, patch) {
    const nextValue = patch.value === undefined ? previousValue : patch.value.trim();
    if (!nextValue) return;
    const models = codexModels.map((model) => (
      model.value === previousValue
        ? { ...model, ...patch, value: nextValue, target: nextValue, label: (patch.label ?? model.label).trim() || nextValue }
        : model
    ));
    const defaultModelPatch = cfg.defaultEngine === 'codex' && cfg.defaultModel === previousValue
      ? { defaultModel: nextValue }
      : null;
    saveModels('codex', models, defaultModelPatch);
  }

  function removeCodexModel(value) {
    const defaultModelPatch = cfg.defaultEngine === 'codex' && cfg.defaultModel === value
      ? { defaultModel: '' }
      : null;
    saveModels('codex', codexModels.filter((model) => model.value !== value), defaultModelPatch);
  }

  function addCodexModel() {
    const value = newCodexModel.trim();
    if (!value || codexModels.some((model) => model.value === value)) return;
    saveModels('codex', [
      ...codexModels,
      { value, target: value, label: newCodexLabel.trim() || value, provider: newCodexProvider },
    ]);
    setNewCodexLabel('');
    setNewCodexModel('');
    setNewCodexProvider('');
  }

  function updateDeepSeekModel(previousValue, patch) {
    const nextValue = patch.value === undefined ? previousValue : patch.value.trim();
    if (!nextValue) return;
    const models = deepseekModels.map((model) => {
      if (model.value !== previousValue) return model;
      const nextTarget = patch.target === undefined
        ? (patch.value === undefined ? model.target : nextValue)
        : patch.target.trim();
      return { ...model, ...patch, value: nextValue, target: nextTarget, label: (patch.label ?? model.label).trim() || nextValue };
    });
    const defaultModelPatch = cfg.defaultEngine === 'deepseek' && cfg.defaultModel === previousValue
      ? { defaultModel: nextValue }
      : null;
    saveModels('deepseek', models, defaultModelPatch);
  }

  function removeDeepSeekModel(value) {
    const defaultModelPatch = cfg.defaultEngine === 'deepseek' && cfg.defaultModel === value
      ? { defaultModel: deepseekModels.find((model) => model.value !== value)?.value || '' }
      : null;
    saveModels('deepseek', deepseekModels.filter((model) => model.value !== value), defaultModelPatch);
  }

  function addDeepSeekModel() {
    const value = newDeepSeekModel.trim();
    if (!value || deepseekModels.some((model) => model.value === value)) return;
    saveModels('deepseek', [
      ...deepseekModels,
      { value, target: value, label: newDeepSeekLabel.trim() || value, provider: newDeepSeekProvider },
    ]);
    setNewDeepSeekLabel('');
    setNewDeepSeekModel('');
    setNewDeepSeekProvider('');
  }

  return (
    <>
      <ProviderConfiguration cfg={cfg} onChange={onChange} />
      <Field label="Claude 模型映射" info="为 Opus、Sonnet、Haiku 别名指定实际模型 ID。留空时继续使用 Claude CLI 自带映射。">
        <Flex vertical gap={8} style={{ width: '100%' }}>
          {claudeModels.filter((model) => model.value).map((model) => (
            <Flex key={`${model.value}:${model.target}`} align="center" gap={8}>
              <span style={{ width: 58, flexShrink: 0 }}>{model.label}</span>
              <Input
                size="small"
                defaultValue={model.target || ''}
                placeholder={`留空则使用 ${model.value}`}
                onBlur={(event) => updateClaudeModel(model.value, { target: event.target.value.trim() })}
              />
              <Select size="small" style={{ width: 190 }} value={model.provider || ''} options={providerOptions('claude')} onChange={(provider) => updateClaudeModel(model.value, { provider })} />
            </Flex>
          ))}
        </Flex>
      </Field>
      <Field label="Codex 模型列表" info="模型 ID 会直接传给 Codex CLI。新增、编辑或切换后，从下一次模型调用开始生效。">
        <Flex vertical gap={8} style={{ width: '100%' }}>
          {codexModels.filter((model) => model.value).map((model) => (
            <Flex key={model.value} align="center" gap={8}>
              <Input
                size="small"
                defaultValue={model.label}
                placeholder="显示名称"
                onBlur={(event) => updateCodexModel(model.value, { label: event.target.value })}
              />
              <Input
                size="small"
                defaultValue={model.target || model.value}
                placeholder="模型 ID"
                onBlur={(event) => updateCodexModel(model.value, { value: event.target.value })}
              />
              <Select size="small" style={{ width: 190 }} value={model.provider || ''} options={providerOptions('codex')} onChange={(provider) => updateCodexModel(model.value, { provider })} />
              <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={() => removeCodexModel(model.value)} />
            </Flex>
          ))}
          <Flex align="center" gap={8}>
            <Input size="small" value={newCodexLabel} placeholder="显示名称（可选）" onChange={(event) => setNewCodexLabel(event.target.value)} />
            <Input size="small" value={newCodexModel} placeholder="模型 ID，如 gpt-5.2-codex" onChange={(event) => setNewCodexModel(event.target.value)} onPressEnter={addCodexModel} />
            <Select size="small" style={{ width: 190 }} value={newCodexProvider} options={providerOptions('codex')} onChange={setNewCodexProvider} />
            <Button size="small" type="dashed" disabled={!newCodexModel.trim()} onClick={addCodexModel}>添加</Button>
          </Flex>
        </Flex>
      </Field>
      <Field label="DeepSeek 模型列表" info="模型 ID 会传给独立的 DeepSeek Harness 运行时；当前支持 OpenAI Chat Completions Provider。">
        <Flex vertical gap={8} style={{ width: '100%' }}>
          {deepseekModels.map((model) => (
            <Flex key={model.value} align="center" gap={8}>
              <Input
                size="small"
                defaultValue={model.label}
                placeholder="显示名称"
                onBlur={(event) => updateDeepSeekModel(model.value, { label: event.target.value })}
              />
              <Input
                size="small"
                defaultValue={model.target || model.value}
                placeholder="模型 ID"
                onBlur={(event) => updateDeepSeekModel(model.value, model.value === defaultDeepSeekModel
                  ? { target: event.target.value.trim() }
                  : { value: event.target.value })}
              />
              <Select size="small" style={{ width: 190 }} value={model.provider || ''} options={providerOptions('deepseek')} onChange={(provider) => updateDeepSeekModel(model.value, { provider })} />
              {model.value !== defaultDeepSeekModel
                ? <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={() => removeDeepSeekModel(model.value)} />
                : null}
            </Flex>
          ))}
          <Flex align="center" gap={8}>
            <Input size="small" value={newDeepSeekLabel} placeholder="显示名称（可选）" onChange={(event) => setNewDeepSeekLabel(event.target.value)} />
            <Input size="small" value={newDeepSeekModel} placeholder="模型 ID" onChange={(event) => setNewDeepSeekModel(event.target.value)} onPressEnter={addDeepSeekModel} />
            <Select size="small" style={{ width: 190 }} value={newDeepSeekProvider} options={providerOptions('deepseek')} onChange={setNewDeepSeekProvider} />
            <Button size="small" type="dashed" disabled={!newDeepSeekModel.trim()} onClick={addDeepSeekModel}>添加</Button>
          </Flex>
        </Flex>
      </Field>
    </>
  );
}

function GeneralSettings({ themeMode, onThemeChange, activeSection }) {
  const cfg = useStore((s) => s.cfg) || {};
  const setCfg = useStore((s) => s.setCfg);
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const codexCurrentModel = useStore((s) => s.codexCurrentModel);
  const refreshCodexCurrentModel = useStore((s) => s.refreshCodexCurrentModel);
  const { message } = App.useApp();

  const [ver, setVer] = useState('—');
  const [upd, setUpd] = useState(null);
  const [checking, setChecking] = useState(false);
  const [updResult, setUpdResult] = useState('');
  const [updating, setUpdating] = useState('');
  const [capabilities, setCapabilities] = useState(null);
  const [whisper, setWhisper] = useState(null);      // whisper 安装状态
  const [whisperProgress, setWhisperProgress] = useState(null);
  const [headroomStatus, setHeadroomStatus] = useState(null);
  const [headroomBusy, setHeadroomBusy] = useState(false);
  const [headroomProgress, setHeadroomProgress] = useState(null);
  const [workspaceOpeners, setWorkspaceOpeners] = useState([]);

  useEffect(() => {
    (async () => { if (window.agent) { const e = await window.agent.envInfo(); setVer(e?.version || '—'); } })();
    window.agent?.getCapabilities?.().then(setCapabilities).catch(() => {});
    window.agent?.workspaceOpeners?.().then((items) => {
      setWorkspaceOpeners(Array.isArray(items) ? items : []);
    }).catch(() => {});
    if (!window.agent) return;
    window.agent.onUpdateProgress(({ step }) => setUpdating(step || ''));
    const removeWhisperProgress = window.agent.onWhisperProgress((progress) => setWhisperProgress({
      ...progress,
      step: progress?.step || '正在安装语音模型…',
      percent: Number.isFinite(progress?.percent) ? Math.max(0, Math.min(100, progress.percent)) : 0,
    }));
    (async () => { if (window.agent.whisperStatus) setWhisper(await window.agent.whisperStatus()); })();
    // 每次打开设置读盘：拉取 ~/.codex/config.toml 的 model 当前值，供 codex 引擎展示
    refreshCodexCurrentModel();
    return removeWhisperProgress;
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
    if (!info.sourceOk) setUpdResult('⚠️ ' + (info.reason || '无法检查') + '，手动：' + (info.manualCmd || ''));
    else if (info.hasUpdate) setUpdResult(`有新版本，落后 ${info.behind} 次提交`);
    else setUpdResult('✓ 已是最新版本');
  }

  async function doUpdate() {
    setUpdating('开始更新…');
    const res = await window.agent.performUpdate();
    if (res && res.ok) { message.success('更新完成，重启后生效'); setUpd(null); }
    else if (res && res.canceled) { setUpdating(''); }
    else { message.error('更新失败：' + ((res && res.error) || '未知')); setUpdating(''); }
  }

  if (!cfg) return <Text type="secondary">加载中…</Text>;

  return (
    <Flex vertical gap={22} style={{ paddingTop: 4 }}>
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
          Agent 默认不能读取或操作网页。需要在浏览器工具栏中为当前标签页单独授权。
        </Text>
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
        <Field label="默认引擎" info="路由、压缩与 subAgent 派发均使用当前会话选择的引擎。切换引擎会自动把模型重置为该引擎的默认模型；单个会话可在发送框旁单独覆盖">
          <Segmented block value={cfg.defaultEngine || 'claude'}
            onChange={async (v) => {
              await patchCfg({ defaultEngine: v, defaultModel: modelForEngine(v, cfg.defaultModel, cfg.modelCatalog) });
              if (v === 'deepseek') await ensureRuntime('deepseek', { modal, message });
            }}
            options={['claude', 'codex', 'deepseek'].map((engine) => ({ label: ENGINE_LABEL[engine], value: engine }))} />
        </Field>
        <Field label="默认模型" info="所有会话默认用它；单个会话可在发送框旁单独切换覆盖">
          <Select style={{ width: '100%' }} value={cfg.defaultModel || ''} onChange={(v) => patchCfg({ defaultModel: v })}
            options={modelsForEngine(cfg.defaultEngine || 'claude', cfg.modelCatalog).map((m) => ({
              label: (m.value === '' && (cfg.defaultEngine || 'claude') === 'codex' && codexCurrentModel)
                ? `${m.label}（当前: ${codexCurrentModel}）` : m.label,
              value: m.value,
            }))} />
        </Field>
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
        <ModelConfiguration cfg={cfg} onChange={patchCfg} />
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
        <SwitchRow label="完成后桌面通知" info="点击通知可打开归档 HTML"
          checked={!!cfg.notify} onChange={(v) => patchCfg({ notify: v })} />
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

      <Section title="归档与版本" hidden={activeSection !== 'archive'}>
      <Field label="归档清理" info="任务归档(outputs)自动清理阈值，启动时执行；两个上限谁先命中删谁">
        <Flex align="center" gap={8} wrap>
          <span style={{ fontSize: 13 }}>保留</span>
          <InputNumber size="small" min={1} max={3650} value={cfg.outputsRetainDays ?? 30} onChange={(v) => v && patchCfg({ outputsRetainDays: v })} style={{ width: 70 }} />
          <span style={{ fontSize: 13 }}>天，最多</span>
          <InputNumber size="small" min={10} max={100000} value={cfg.outputsMaxCount ?? 500} onChange={(v) => v && patchCfg({ outputsMaxCount: v })} style={{ width: 90 }} />
          <span style={{ fontSize: 13 }}>个</span>
        </Flex>
      </Field>

      {capabilities?.edition === 'owner' ? (
        <Field label="版本与更新" info={`当前版本 ${ver}`}>
          <Flex gap={8} wrap>
            <Button size="small" loading={checking} onClick={checkUpdate}>检查更新</Button>
            {upd && upd.hasUpdate ? <Button size="small" type="primary" loading={!!updating} onClick={doUpdate}>⬆️ 立即更新</Button> : null}
          </Flex>
          {updating ? <Tag color="processing" style={{ marginTop: 6 }}>⏳ {updating}</Tag> : null}
          {updResult ? <div style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', marginTop: 6 }}>{updResult}</div> : null}
        </Field>
      ) : null}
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
    { key: 'appearance', label: '外观' },
    { key: 'browser', label: '内置浏览器' },
    { key: 'shortcuts', label: '快捷键' },
    { key: 'execution', label: '执行' },
    { key: 'permissions', label: '权限' },
    { key: 'notifications', label: '通知与监听' },
    { key: 'mail', label: '邮件插件' },
    ...(isMac ? [{ key: 'voice', label: '语音插件' }] : []),
    { key: 'archive', label: '归档与版本' },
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
