import React, { useState } from 'react';

const DEFAULT_PROMPT = '系统页面运行异常，请检查并修复 msg-agent，然后重新部署。';

export default function RecoveryPanel({ error }) {
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [status, setStatus] = useState('selfDev 和重新部署能力仍然可用。');
  const [busy, setBusy] = useState('');

  async function run(name, action) {
    setBusy(name);
    try {
      await action();
    } catch (actionError) {
      setStatus(actionError?.message || String(actionError));
    } finally {
      setBusy('');
    }
  }

  const submitSelfDev = () => run('selfdev', async () => {
    const message = prompt.trim();
    if (!message) throw new Error('请输入需要 selfDev 处理的问题。');
    setStatus('正在提交 selfDev 修复任务…');
    const conversation = await window.agent.openSelfDev();
    if (!conversation?.id) throw new Error('selfDev 会话创建失败');
    const result = await window.agent.sendMessage({ message, convId: conversation.id, attachments: [], orchestrate: false });
    if (result?.ok === false) throw new Error(result.error || 'selfDev 任务提交失败');
    setStatus('selfDev 修复任务已提交，完成后可重新部署。');
  });

  const redeploy = () => run('deploy', async () => {
    setStatus('正在重新部署，请勿关闭应用…');
    const result = await window.agent.performUpdate();
    if (!result?.ok) {
      if (result?.canceled) {
        setStatus('已取消重新部署。');
        return;
      }
      throw new Error(result?.reason || '重新部署失败');
    }
    setStatus('重新部署完成，应用即将重启。');
  });

  const buttonStyle = {
    border: '1px solid rgba(255,255,255,.16)',
    borderRadius: 10,
    padding: '10px 16px',
    background: '#26345f',
    color: '#fff',
    cursor: 'pointer',
    fontSize: 14,
  };

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 40, background: '#0b1020', color: '#e7eaf3' }}>
      <section style={{ width: 'min(760px, 100%)', padding: 36, border: '1px solid rgba(255,255,255,.12)', borderRadius: 20, background: '#12192f' }}>
        <div style={{ color: '#b9c8ff', fontWeight: 700 }}>⚡ msg-agent · 恢复模式</div>
        <h1 style={{ marginBottom: 8 }}>系统页面运行异常</h1>
        <p style={{ color: '#aeb7ce' }}>{error?.message || 'React 页面渲染失败'}</p>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={5}
          style={{ width: '100%', marginTop: 18, padding: 14, resize: 'vertical', borderRadius: 12, border: '1px solid rgba(255,255,255,.14)', background: '#0d1428', color: '#fff', font: 'inherit' }}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
          <button type="button" disabled={!!busy} onClick={submitSelfDev} style={{ ...buttonStyle, background: '#506ee8' }}>提交 selfDev 修复</button>
          <button type="button" disabled={!!busy} onClick={() => window.agent.reloadRenderer()} style={buttonStyle}>重试加载</button>
          <button type="button" disabled={!!busy} onClick={redeploy} style={{ ...buttonStyle, background: '#63323d' }}>重新部署</button>
        </div>
        <div role="status" style={{ marginTop: 18, padding: 12, borderRadius: 10, background: 'rgba(255,255,255,.06)', color: '#b9c3dc' }}>{status}</div>
      </section>
    </main>
  );
}
