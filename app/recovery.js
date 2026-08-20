const params = new URLSearchParams(window.location.search);
const selfDevSection = document.getElementById('selfdev-section');
const selfDevButton = document.getElementById('selfdev-button');
const deployButton = document.getElementById('deploy-button');
const retryButton = document.getElementById('retry-button');
const promptElement = document.getElementById('selfdev-prompt');
const statusElement = document.getElementById('status');

function setStatus(text, state = '') {
  statusElement.textContent = text;
  statusElement.className = `status${state ? ` ${state}` : ''}`;
}

function setBusy(busy) {
  selfDevButton.disabled = busy;
  deployButton.disabled = busy;
  retryButton.disabled = busy;
}

document.getElementById('error-code').textContent = params.get('code') || '未知';
document.getElementById('error-description').textContent = params.get('description') || '系统页面加载失败';
document.getElementById('error-url').textContent = params.get('url') || '未知';
document.getElementById('error-detail').textContent = JSON.stringify(Object.fromEntries(params.entries()), null, 2);

window.agent.getCapabilities()
  .then((capabilities) => {
    selfDevSection.hidden = !capabilities?.selfDev;
  })
  .catch(() => {
    selfDevSection.hidden = true;
  });

selfDevButton.addEventListener('click', async () => {
  const message = promptElement.value.trim();
  if (!message) return setStatus('请输入需要 selfDev 处理的问题。', 'error');
  setBusy(true);
  try {
    const conversation = await window.agent.openSelfDev();
    const result = await window.agent.sendMessage({ message, convId: conversation.id, attachments: [], orchestrate: false });
    if (result?.ok === false) throw new Error(result.error || 'selfDev 任务提交失败');
    setStatus('selfDev 修复任务已提交，可等待完成后重新部署。', 'success');
  } catch (error) {
    setStatus(error.message || String(error), 'error');
  } finally {
    setBusy(false);
  }
});

deployButton.addEventListener('click', async () => {
  setBusy(true);
  try {
    const result = await window.agent.performUpdate();
    setStatus(result?.canceled ? '已取消重新部署。' : '重新部署已启动。', result?.canceled ? '' : 'success');
  } catch (error) {
    setStatus(error.message || String(error), 'error');
  } finally {
    setBusy(false);
  }
});

retryButton.addEventListener('click', () => window.agent.reloadRenderer());
