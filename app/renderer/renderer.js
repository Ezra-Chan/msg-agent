'use strict';
const $ = (s) => document.querySelector(s);
const messages = $('#messages');

// 阶段定义：顺序 + 中文标签
const STAGE_ORDER = ['routing', 'routed', 'queued', 'preparing', 'dispatching', 'subagent_start', 'executed'];
const STAGE_LABEL = {
  routing: '路由中：判断该交给哪个项目',
  routed: '已路由',
  queued: '排队等待工作区',
  preparing: '准备工作区',
  dispatching: '调度到工作目录',
  subagent_start: 'subAgent 执行中',
  executed: '完成',
};
const STATUS_LABEL = {
  routed_only: '已路由（未执行）',
  no_match: '未匹配到项目',
  low_confidence: '置信度过低，已停止',
  scaffold: '识别为新建应用',
  skipped_write: '写操作已跳过（交人工确认）',
  executed: '已完成',
  route_error: '路由失败',
  dispatch_error: '执行失败',
};
const MODE_HINT = {
  dryRun: '只做路由判断，不实际执行任何任务（最安全）',
  readonly: '自动执行只读任务；写操作跳过交人工',
  full: '含写操作也自动执行（无人值守，慎用）',
};
const MODE_PILL = { dryRun: '只路由', readonly: '只读执行', full: '含写操作' };

const tasks = {};  // id -> {el, stagesEl, seen:Set}

function clearEmpty() { const e = $('#emptyHint'); if (e) e.remove(); }
function scrollBottom() { messages.scrollTop = messages.scrollHeight; }

function addUserMsg(text) {
  clearEmpty();
  const d = document.createElement('div');
  d.className = 'msg user';
  d.innerHTML = `<div class="bubble"></div>`;
  d.querySelector('.bubble').textContent = text;
  messages.appendChild(d); scrollBottom();
}

function createTask(id, message, source) {
  clearEmpty();
  const el = document.createElement('div');
  el.className = 'task';
  el.innerHTML = `<div class="title">任务处理${source === 'inbox' ? '<span class="src">📥 inbox</span>' : ''}</div><div class="stages"></div>`;
  messages.appendChild(el);
  tasks[id] = { el, stagesEl: el.querySelector('.stages'), seen: new Set(), order: [] };
  scrollBottom();
}

function stageRow(id, key, label, sub) {
  const t = tasks[id]; if (!t) return;
  let row = t.stagesEl.querySelector(`[data-k="${key}"]`);
  if (!row) {
    row = document.createElement('div');
    row.className = 'stage';
    row.dataset.k = key;
    row.innerHTML = `<div class="dot"></div><div class="txt"><b></b> <span class="sub"></span></div>`;
    t.stagesEl.appendChild(row);
  }
  row.querySelector('b').textContent = label;
  if (sub) row.querySelector('.sub').textContent = sub;
  return row;
}

function markPrevDone(id, exceptKey) {
  const t = tasks[id]; if (!t) return;
  t.stagesEl.querySelectorAll('.stage').forEach((r) => {
    if (r.dataset.k !== exceptKey && !r.classList.contains('err')) {
      r.classList.remove('active'); r.classList.add('done');
    }
  });
}

// 极简 markdown → html（粗体/行内码/换行）
function mdInline(s) {
  const esc = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/`([^`]+)`/g, '<span class="inline-code">$1</span>')
            .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}

window.agent.onTaskStart((d) => { addUserMsg(d.message); if (d.source !== 'chat') addUserMsg(`(来自 ${d.source})`); createTask(d.id, d.message, d.source); });

window.agent.onTaskStage(({ id, stage, detail }) => {
  const t = tasks[id]; if (!t) return;
  if (stage === 'preparing') {
    // 准备步骤是多条，累加显示
    markPrevDone(id, 'preparing');
    stageRow(id, 'preparing', STAGE_LABEL.preparing, detail.step || '').classList.add('active');
    return;
  }
  if (stage === 'error') {
    const row = stageRow(id, 'error', '出错', detail.reason || '');
    row.classList.remove('active'); row.classList.add('err');
    return;
  }
  markPrevDone(id, stage);
  let sub = '';
  if (stage === 'routed') sub = `${detail.projectId || (detail.scaffold ? '新建应用' : '未匹配')} · ${detail.taskType || ''} · 置信度 ${detail.confidence ?? '-'}`;
  if (stage === 'dispatching') sub = detail.isBackup ? '使用 backup 副本' : '';
  if (stage === 'subagent_start') sub = detail.mode === 'readonly' ? '只读模式' : '写模式';
  const row = stageRow(id, stage, STAGE_LABEL[stage] || stage, sub);
  row.classList.add('active');
});

window.agent.onTaskDone(({ id, status, decision, result, reason, file, isBackup }) => {
  const t = tasks[id]; if (!t) return;
  markPrevDone(id, null);
  const d = decision || {};
  // 汇总徽章
  const badges = [];
  if (d.projectId) badges.push(`<span class="badge">${d.projectId}</span>`);
  if (d.scaffold) badges.push(`<span class="badge">${d.scaffold}</span>`);
  if (d.taskType) badges.push(`<span class="badge ${d.isWrite ? 'write' : 'read'}">${d.isWrite ? '写操作' : '只读'}</span>`);
  if (isBackup) badges.push(`<span class="badge">backup 副本</span>`);
  if (file) badges.push(`<span class="badge link" data-file="${encodeURIComponent(file)}">📄 打开归档</span>`);

  let body = `<div class="meta">${STATUS_LABEL[status] || status}</div>`;
  if (d.taskDescription) body += `<div style="font-size:13px;margin-bottom:4px">${mdInline(d.taskDescription)}</div>`;
  if (d.relatedNote) body += `<div class="sub" style="color:var(--warn);font-size:12px">🔗 ${mdInline(d.relatedNote)}</div>`;
  if (d.reason && (status === 'routed_only' || status === 'no_match' || status === 'low_confidence')) body += `<div class="sub" style="color:var(--muted);font-size:12px;margin-top:4px">${mdInline(d.reason)}</div>`;
  if (d.scaffoldRule) body += `<div class="sub" style="font-size:12px;margin-top:4px">脚手架：<code>${d.scaffoldRule.command}</code>（在 ${d.scaffoldRule.createIn}）</div>`;
  if (result) body += `<div class="result">${mdInline(result)}</div>`;
  if (reason && (status === 'route_error' || status === 'dispatch_error')) body += `<div class="result" style="color:var(--warn)">${mdInline(reason)}</div>`;

  const wrap = document.createElement('div');
  wrap.innerHTML = `${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}${body}`;
  t.el.appendChild(wrap);
  wrap.querySelectorAll('.badge.link').forEach((b) => b.onclick = () => window.agent.openFile(decodeURIComponent(b.dataset.file)));
  scrollBottom();
});

window.agent.onInboxStatus(({ watching }) => { $('#inboxPill').style.display = watching ? '' : 'none'; });

// ---- 发送 ----
const input = $('#input'), sendBtn = $('#send');
function autoGrow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; }
input.addEventListener('input', autoGrow);
async function doSend() {
  const msg = input.value.trim();
  if (!msg) return;
  input.value = ''; autoGrow();
  sendBtn.disabled = true;
  try { await window.agent.sendMessage(msg); } catch (e) { console.error(e); }
  sendBtn.disabled = false; input.focus();
}
sendBtn.onclick = doSend;
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); } });

// ---- 设置面板 ----
$('#gearBtn').onclick = () => $('#settings').classList.toggle('open');
let cfg = {};
function renderMode() {
  document.querySelectorAll('#execMode button').forEach((b) => b.classList.toggle('active', b.dataset.v === cfg.execMode));
  $('#modeHint').textContent = MODE_HINT[cfg.execMode] || '';
  $('#modePill').textContent = '模式: ' + (MODE_PILL[cfg.execMode] || cfg.execMode);
  $('#cVal').textContent = cfg.concurrent;
  $('#tInbox').classList.toggle('on', !!cfg.inboxWatch);
  $('#tNotify').classList.toggle('on', !!cfg.notify);
}
async function apply(patch) { cfg = await window.agent.setConfig(patch); renderMode(); }
document.querySelectorAll('#execMode button').forEach((b) => b.onclick = () => apply({ execMode: b.dataset.v }));
$('#cMinus').onclick = () => apply({ concurrent: Math.max(1, cfg.concurrent - 1) });
$('#cPlus').onclick = () => apply({ concurrent: Math.min(8, cfg.concurrent + 1) });
$('#tInbox').onclick = () => apply({ inboxWatch: !cfg.inboxWatch });
$('#tNotify').onclick = () => apply({ notify: !cfg.notify });

(async () => {
  cfg = await window.agent.getConfig();
  renderMode();
  if (cfg.inboxWatch) $('#inboxPill').style.display = '';
  const env = await window.agent.envInfo();
  $('#env').textContent = env.pathFixed ? (env.fallback ? 'PATH: 兜底模式' : 'PATH: 已修复') : '';
  input.focus();
})();
