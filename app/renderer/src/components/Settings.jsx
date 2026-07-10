import React, { useEffect, useState } from 'react';
import { Segmented, Typography, Flex, Switch, Button, InputNumber, Tabs, Tag, App, Input } from 'antd';
import { useStore } from '../store.js';
import ProjectSettings from './ProjectSettings.jsx';
import MemorySettings from './MemorySettings.jsx';

const { Text } = Typography;

const MODE_HINT = {
  dryRun: '只做路由判断，不实际执行任何任务（最安全）',
  readonly: '自动执行只读任务；写操作跳过交人工',
  full: '含写操作也自动执行（无人值守，慎用）',
};

// 一个设置区块：标题 + 内容 + 提示
function Field({ label, hint, hintRisk, children }) {
  return (
    <div>
      {label ? <Text style={{ fontSize: 13, fontWeight: 500 }}>{label}</Text> : null}
      <div style={{ marginTop: 6 }}>{children}</div>
      {hint ? <div style={{ fontSize: 12, color: hintRisk ? 'var(--ant-color-error)' : 'var(--ant-color-text-tertiary)', marginTop: 4 }}>{hint}</div> : null}
    </div>
  );
}

function GeneralSettings({ themeMode, onThemeChange }) {
  const cfg = useStore((s) => s.cfg);
  const setCfg = useStore((s) => s.setCfg);
  const { message } = App.useApp();

  const [ver, setVer] = useState('—');
  const [upd, setUpd] = useState(null);
  const [checking, setChecking] = useState(false);
  const [updResult, setUpdResult] = useState('');
  const [updating, setUpdating] = useState('');
  const [whisper, setWhisper] = useState(null);      // whisper 安装状态
  const [wInstalling, setWInstalling] = useState(''); // 安装进度文案

  useEffect(() => {
    (async () => { if (window.agent) { const e = await window.agent.envInfo(); setVer(e?.version || '—'); } })();
    if (!window.agent) return;
    window.agent.onUpdateProgress(({ step }) => setUpdating(step || ''));
    window.agent.onWhisperProgress(({ step }) => setWInstalling(step || ''));
    (async () => { if (window.agent.whisperStatus) setWhisper(await window.agent.whisperStatus()); })();
  }, []);

  async function installWhisper() {
    setWInstalling('准备中…');
    const r = await window.agent.whisperInstall();
    if (r && r.ok) { setWInstalling(''); if (window.agent.whisperStatus) setWhisper(await window.agent.whisperStatus()); }
    else { setWInstalling(''); message.error('安装失败：' + ((r && r.error) || '未知')); }
  }

  async function patchCfg(patch) {
    const next = await window.agent.setConfig(patch);
    if (next) setCfg(next);
  }
  // 邮件桥接是嵌套对象，合并后整体写回
  const mail = cfg.mailBridge || {};
  async function patchMail(patch) { await patchCfg({ mailBridge: { ...mail, ...patch } }); }
  // 语音交互(嵌套对象)
  const voice = cfg.voice || {};
  async function patchVoice(patch) { await patchCfg({ voice: { ...voice, ...patch } }); }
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
    else { message.error('更新失败：' + ((res && res.error) || '未知')); setUpdating(''); }
  }

  if (!cfg) return <Text type="secondary">加载中…</Text>;

  return (
    <Flex vertical gap={18} style={{ paddingTop: 4 }}>
      <Field label="外观">
        <Segmented block value={themeMode} onChange={onThemeChange}
          options={[{ label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '跟随系统', value: 'auto' }]} />
      </Field>

      <Field label="执行模式" hint={MODE_HINT[cfg.execMode]}>
        <Segmented block value={cfg.execMode} onChange={(v) => patchCfg({ execMode: v })}
          options={[{ label: '只路由', value: 'dryRun' }, { label: '只读执行', value: 'readonly' }, { label: '含写操作', value: 'full' }]} />
      </Field>

      <Field label="默认模型" hint="所有会话默认用它；单个会话可在发送框旁单独切换覆盖">
        <Segmented block value={cfg.defaultModel || ''} onChange={(v) => patchCfg({ defaultModel: v })}
          options={[{ label: 'CLI默认', value: '' }, { label: 'Opus', value: 'opus' }, { label: 'Sonnet', value: 'sonnet' }, { label: 'Haiku', value: 'haiku' }]} />
      </Field>

      <Field label="并发任务上限" hint="同项目忙时自动分流到 backup 副本">
        <Flex align="center" gap={8}>
          <Button size="small" onClick={() => patchCfg({ concurrent: Math.max(1, (cfg.concurrent || 3) - 1) })}>−</Button>
          <InputNumber size="small" min={1} max={8} value={cfg.concurrent || 3} onChange={(v) => v && patchCfg({ concurrent: v })} style={{ width: 56 }} controls={false} />
          <Button size="small" onClick={() => patchCfg({ concurrent: Math.min(8, (cfg.concurrent || 3) + 1) })}>+</Button>
        </Flex>
      </Field>

      <Flex justify="space-between" align="center">
        <div><Text style={{ fontSize: 13 }}>内置 inbox 监听</Text><div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>开启后，往 inbox/ 丢文件也会自动处理</div></div>
        <Switch checked={!!cfg.inboxWatch} onChange={(v) => patchCfg({ inboxWatch: v })} />
      </Flex>
      <Flex justify="space-between" align="center">
        <div><Text style={{ fontSize: 13 }}>完成后桌面通知</Text><div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)' }}>点击通知可打开归档 HTML</div></div>
        <Switch checked={!!cfg.notify} onChange={(v) => patchCfg({ notify: v })} />
      </Flex>
      <Flex justify="space-between" align="center">
        <div style={{ maxWidth: '78%' }}><Text style={{ fontSize: 13 }}>subAgent 全权限(bypass)</Text><div style={{ fontSize: 12, color: 'var(--ant-color-error)' }}>⚠️ 跳过所有权限拦截，含 rm/git push/reset 等破坏性操作。仅在完全信任时开启。</div></div>
        <Switch checked={!!cfg.bypass} onChange={(v) => patchCfg({ bypass: v })} />
      </Flex>

      <Field label="邮件桥接" hint="手机发邮件→电脑处理→回信。需先装 jdmail 并登录。安全：仅白名单发件人+含口令的邮件才处理，默认只读">
        <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
          <span style={{ fontSize: 13 }}>启用邮件桥接</span>
          <Switch checked={!!mail.enabled} onChange={(v) => patchMail({ enabled: v })} />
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
        <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', marginTop: 6 }}>改动后需重启 app 生效。邮件正文含口令(如 "#agent 有客首页打不开")才会被处理。</div>
      </Field>

      <Field label="语音交互" hint="开启后 agent 出结果时用系统语音念出来(macOS say，零依赖)。语音输入(说话→文字)将在后续版本加入">
        <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
          <span style={{ fontSize: 13 }}>开启语音播报</span>
          <Switch checked={!!voice.enabled} onChange={(v) => patchVoice({ enabled: v })} />
        </Flex>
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
        <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', marginBottom: 8 }}>嗓音留空用系统默认；可填 Tingting / Meijia 等(终端 say -v ? 查全部)。</div>
        <Flex justify="space-between" align="center" style={{ marginBottom: 6 }}>
          <span style={{ fontSize: 13 }}>全自动对话(念完自动开麦)</span>
          <Switch checked={!!voice.loop} onChange={(v) => patchVoice({ loop: v })} />
        </Flex>
        <Flex align="center" gap={8} wrap>
          <span style={{ fontSize: 13, flexShrink: 0 }}>发送词</span>
          <Input size="small" style={{ width: 70 }} defaultValue={voice.sendWord || '发送'} onBlur={(e) => patchVoice({ sendWord: e.target.value.trim() || '发送' })} />
          <span style={{ fontSize: 13, flexShrink: 0 }}>停顿</span>
          <InputNumber size="small" min={1} max={10} value={voice.pauseSec ?? 3} onChange={(v) => v && patchVoice({ pauseSec: v })} style={{ width: 52 }} />
          <span style={{ fontSize: 13, flexShrink: 0 }}>秒转写</span>
          <span style={{ fontSize: 13, flexShrink: 0 }}>闲置</span>
          <InputNumber size="small" min={2} max={30} value={voice.idleSec ?? 5} onChange={(v) => v && patchVoice({ idleSec: v })} style={{ width: 52 }} />
          <span style={{ fontSize: 13, flexShrink: 0 }}>秒退出</span>
        </Flex>
        <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', marginTop: 6 }}>开启后 agent 念完自动开麦连续听:停顿(如3秒)把刚说的转文字填入输入框并继续听;说"发送"立即发出;闲置(如5秒)没声音则停止监听。需 whisper 模型。</div>
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--ant-color-border)' }}>
          <Flex align="center" gap={8} wrap>
            <span style={{ fontSize: 13 }}>语音模型(whisper)</span>
            {whisper == null ? <Tag>检测中…</Tag>
              : whisper.ready ? <Tag color="green">✓ 已就绪</Tag>
              : <Tag color="orange">未安装</Tag>}
            {whisper && !whisper.ready ? (
              <Button size="small" type="primary" loading={!!wInstalling} onClick={installWhisper}
                disabled={!whisper.hasBrew && !whisper.binInstalled}>⬇️ 一键安装</Button>
            ) : null}
          </Flex>
          {wInstalling ? <Tag color="processing" style={{ marginTop: 6 }}>⏳ {wInstalling}</Tag> : null}
          {whisper && !whisper.ready && !wInstalling ? (
            <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', marginTop: 6 }}>
              {whisper.binInstalled ? '需下载中文模型(约 500MB)。' : (whisper.hasBrew ? '将用 brew 装 whisper-cpp + 下模型(约 500MB)。' : '未检测到 Homebrew，请先装 brew。')}
              语音播报(念结果)不依赖它,可直接用。
            </div>
          ) : null}
        </div>
      </Field>

      <Field label="归档清理" hint="任务归档(outputs)自动清理阈值，启动时执行；两个上限谁先命中删谁">
        <Flex align="center" gap={8} wrap>
          <span style={{ fontSize: 13 }}>保留</span>
          <InputNumber size="small" min={1} max={3650} value={cfg.outputsRetainDays ?? 30} onChange={(v) => v && patchCfg({ outputsRetainDays: v })} style={{ width: 70 }} />
          <span style={{ fontSize: 13 }}>天，最多</span>
          <InputNumber size="small" min={10} max={100000} value={cfg.outputsMaxCount ?? 500} onChange={(v) => v && patchCfg({ outputsMaxCount: v })} style={{ width: 90 }} />
          <span style={{ fontSize: 13 }}>个</span>
        </Flex>
      </Field>

      <Field label="版本与更新" hint={`当前版本 ${ver}`}>
        <Flex gap={8} wrap>
          <Button size="small" loading={checking} onClick={checkUpdate}>检查更新</Button>
          {upd && upd.hasUpdate ? <Button size="small" type="primary" loading={!!updating} onClick={doUpdate}>⬆️ 立即更新</Button> : null}
        </Flex>
        {updating ? <Tag color="processing" style={{ marginTop: 6 }}>⏳ {updating}</Tag> : null}
        {updResult ? <div style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', marginTop: 6 }}>{updResult}</div> : null}
      </Field>
    </Flex>
  );
}

// 右侧设置面板：通用设置 + 项目管理两个 tab
export default function Settings({ themeMode, onThemeChange }) {
  return (
    <Flex vertical style={{ padding: '10px 16px 16px', height: '100%', boxSizing: 'border-box' }}>
      <Tabs
        className="settings-tabs"
        style={{ flex: 1, minHeight: 0 }}
        items={[
          { key: 'general', label: '通用', children: <div style={{ height: '100%', overflowY: 'auto', overflowX: 'hidden' }}><GeneralSettings themeMode={themeMode} onThemeChange={onThemeChange} /></div> },
          { key: 'projects', label: '项目', children: <ProjectSettings /> },
          { key: 'memory', label: '记忆', children: <MemorySettings /> },
        ]}
      />
    </Flex>
  );
}
