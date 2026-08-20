import React, { useEffect, useState } from 'react';

const DEFAULT_PROMPT = '系统页面运行异常，请检查并修复 msg-agent，然后重新部署。';

const buttonStyle = {
  border: 0,
  borderRadius: 8,
  color: '#fff',
  cursor: 'pointer',
  padding: '9px 14px',
};

export default function RecoveryPanel({ error }) {
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [status, setStatus] = useState('可重试加载；如果问题持续，请联系维护者并附上错误信息。');
  const [busy, setBusy] = useState('');
  const [selfDevEnabled, setSelfDevEnabled] = useState(false);

  useEffect(() => {
    window.agent.getCapabilities().then((value) => setSelfDevEnabled(!!value?.selfDev)).catch(() => {});
  }, []);

  const run = async (name, task) => {
    if (busy) return;
    setBusy(name);
    try {
      await task();
    } catch (runError) {
      setStatus(runError.message || String(runError));
    } finally {
      setBusy('');
    }
  };

  const submitSelfDev = () => run('selfdev', async () => {
    const message = prompt.trim();
    if (!message) throw new Error('请输入需要 selfDev 处理的问题。');
    const conversation = await window.agent.openSelfDev();
    if (!conversation?.id) throw new Error('selfDev 会话创建失败');
    const result = await window.agent.sendMessage({ message, convId: conversation.id, attachments: [], orchestrate: false });
    if (result?.ok === false) throw new Error(result.error || 'selfDev 任务提交失败');
    setStatus('selfDev 修复任务已提交，完成后可重新部署。');
  });

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: '#f5f7fb' }}>
      <section style={{ width: 'min(720px, 100%)', padding: 24, borderRadius: 16, background: '#fff', boxShadow: '0 12px 36px rgba(15, 23, 42, .12)' }}>
        <h1 style={{ marginTop: 0 }}>系统页面加载失败</h1>
        <p>{status}</p>
        <pre style={{ whiteSpace: 'pre-wrap', color: '#64748b' }}>{error?.stack || error?.message || String(error || '')}</pre>
        {selfDevEnabled ? (
          <>
            <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={5} style={{ width: '100%', boxSizing: 'border-box', marginBottom: 12 }} />
            <button type="button" disabled={!!busy} onClick={submitSelfDev} style={{ ...buttonStyle, background: '#506ee8', marginRight: 8 }}>提交 selfDev 修复</button>
          </>
        ) : null}
        <button type="button" disabled={!!busy} onClick={() => window.agent.reloadRenderer()} style={{ ...buttonStyle, background: '#334155' }}>重试加载</button>
      </section>
    </main>
  );
}
