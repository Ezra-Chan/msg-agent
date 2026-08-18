'use strict';

const island = document.getElementById('island');
const label = document.getElementById('label');
const message = document.getElementById('message');
const detail = document.getElementById('detail');

island.addEventListener('click', () => window.notch.openApp());
island.addEventListener('mouseenter', () => window.notch.setInteractive(true));
island.addEventListener('mouseleave', () => window.notch.setInteractive(false));

window.notch.onStatus((status) => {
  if (!status || !status.visible) {
    island.classList.remove('visible');
    return;
  }

  island.className = `island visible ${status.tone || 'running'}`;
  label.textContent = status.label || '执行中';
  message.textContent = status.message || '';
  detail.textContent = status.detail || '';
});
