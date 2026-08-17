const params = new URLSearchParams(window.location.search);
const statusElement = document.getElementById('status');
const selfDevButton = document.getElementById('selfdev-button');
const reloadButton = document.getElementById('reload-button');
const deployButton = document.getElementById('deploy-button');
const promptElement = document.getElementById('selfdev-prompt');

document.getElementById('error-code').textContent = params.get('code') || '未知';
document.getElementById('error-description').textContent = params.get('description') || '系统页面加载失败';
document.getElementById('error-url').textContent = params.get('url') || '未知';

function setStatus(text, type = '') {
  statusElement.textContent = text;
  statusElement.className = `status${type ? ` ${type}` : ''}`;
}

async function runAction(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    setStatus(error?.message || String(error), 'error');
  } finally {
    button.disabled = false;
  }
}

selfDevButton.addEventListener('click', () => runAction(selfDevButton, async () => {
  const message = promptElement.value.trim();
  if (!message) {
    setStatus('请输入需要 selfDev 处理的问题。', 'error');
    return;
  }
  setStatus('正在创建 selfDev 会话…');
  const conversation = await window.agent.openSelfDev();
  if (!conversation?.id) throw new Error('selfDev 会话创建失败');
  const result = await window.agent.sendMessage({
    message,
    convId: conversation.id,
    attachments: [],
    orchestrate: false,
  });
  if (result?.ok === false) throw new Error(result.error || 'selfDev 任务提交失败');
  setStatus('selfDev 修复任务已提交，可等待任务完成后点击“重新部署”。', 'success');
}));

reloadButton.addEventListener('click', () => runAction(reloadButton, async () => {
  setStatus('正在重新加载系统页面…');
  await window.agent.reloadRenderer();
}));

deployButton.addEventListener('click', () => runAction(deployButton, async () => {
  setStatus('正在重新部署，请勿关闭应用…');
  const result = await window.agent.performUpdate();
  if (!result?.ok) {
    if (result?.canceled) {
      setStatus('已取消重新部署。');
      return;
    }
    throw new Error(result?.reason || '重新部署失败');
  }
  setStatus('重新部署完成，应用即将重启。', 'success');
}));

if (!window.agent) {
  setStatus('恢复桥接加载失败，请在源码目录执行 npm run repack。', 'error');
  selfDevButton.disabled = true;
  reloadButton.disabled = true;
  deployButton.disabled = true;
} else {
  window.agent.onTaskStage((data) => {
    if (data?.stage) setStatus(`selfDev 执行中：${data.stage}`);
  });
  window.agent.onTaskDone((data) => {
    setStatus(data?.error ? `selfDev 执行失败：${data.error}` : 'selfDev 任务已完成，可重新部署或重试加载。', data?.error ? 'error' : 'success');
  });
  window.agent.onUpdateProgress((data) => {
    const step = typeof data === 'string' ? data : data?.step;
    if (step) setStatus(step);
  });
}
