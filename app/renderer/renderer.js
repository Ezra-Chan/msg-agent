'use strict';
const $ = (s) => document.querySelector(s);
const messages = $('#messages');

// 阶段定义：顺序 + 中文标签
const STAGE_LABEL = {
  routing: '路由中：判断该交给哪个项目',
  routed: '已路由',
  queued: '排队等待工作区',
  preparing: '准备工作区',
  dispatching: '调度到工作目录',
  subagent_start: 'subAgent 执行中',
  executed: '完成',
  needs_input: '需要拍板',
  aborted: '已打断',
  error: '出错',
};
const STATUS_LABEL = {
  routed_only: '已路由（未执行）',
  no_match: '未匹配到项目',
  low_confidence: '置信度过低，已停止',
  scaffold: '识别为新建应用',
  skipped_write: '写操作已跳过（交人工确认）',
  needs_input: '🙋 需要你拍板',
  executed: '已完成',
  aborted: '⏹ 已打断',
  route_error: '路由失败',
  dispatch_error: '执行失败',
  running: '执行中…',
};
const MODE_HINT = {
  dryRun: '只做路由判断，不实际执行任何任务（最安全）',
  readonly: '自动执行只读任务；写操作跳过交人工',
  full: '含写操作也自动执行（无人值守，慎用）',
};
const MODE_PILL = { dryRun: '只路由', readonly: '只读执行', full: '含写操作' };

let cfg = {};
let currentConvId = null;
const tasks = {};   // taskId -> {el, stagesEl, seen, msgId, activityRows}
const taskMeta = {};   // taskId -> {source, convId, msgId, message, attachments}（切回会话重建活卡片时复用）
const liveProgress = {};   // taskId -> {convId, msgId, source, message, attachments, events}（运行中任务完整快照，切回会话重放重建）
let pendingAttachments = [];   // 待发送的附件 [{name,path,size}]

// ---------- 工具 ----------
function clearEmpty() { const e = $('#emptyHint'); if (e) e.remove(); }
function scrollBottom() { messages.scrollTop = messages.scrollHeight; }
function fmtSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}
function fmtTime(ts) {
  try { return new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  catch (e) { return ''; }
}
// 极简 markdown → html（粗体/行内码/换行）
function mdInline(s) {
  const esc = String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.replace(/`([^`]+)`/g, '<span class="inline-code">$1</span>')
            .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}

// 行内 markdown：在已转义文本上处理 行内码/粗体/斜体/删除线/链接
function mdInlineRich(escaped) {
  return escaped
    .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/|\.)[^)\s]+)\)/g, '<a href="$2" class="md-link" data-href="$2">$1</a>');
}

// 完整 markdown -> html。先整体转义(防 XSS)，再解析块级结构。
function mdBlock(src) {
  const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = String(src == null ? '' : src).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const listStack = [];
  function closeLists(toIndent) {
    while (listStack.length && listStack[listStack.length - 1].indent >= toIndent) {
      out.push('</' + listStack.pop().type + '>');
    }
  }
  function closeAllLists() { while (listStack.length) out.push('</' + listStack.pop().type + '>'); }

  while (i < lines.length) {
    let line = lines[i];
    const fence = line.match(/^\s*```(\w*)\s*$/);
    if (fence) {
      closeAllLists();
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push('<pre class="md-pre"><code>' + esc(buf.join('\n')) + '</code></pre>');
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      closeAllLists();
      const parseRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(parseRow(lines[i])); i++; }
      let t = '<table class="md-table"><thead><tr>';
      for (const hh of headers) t += '<th>' + mdInlineRich(esc(hh)) + '</th>';
      t += '</tr></thead><tbody>';
      for (const row of rows) {
        t += '<tr>';
        for (let c = 0; c < headers.length; c++) t += '<td>' + mdInlineRich(esc(row[c] || '')) + '</td>';
        t += '</tr>';
      }
      t += '</tbody></table>';
      out.push(t);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      closeAllLists();
      const lv = h[1].length;
      out.push('<h' + lv + ' class="md-h md-h' + lv + '">' + mdInlineRich(esc(h[2])) + '</h' + lv + '>');
      i++;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      closeAllLists();
      out.push('<hr class="md-hr">');
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      closeAllLists();
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
      out.push('<blockquote class="md-quote">' + mdInlineRich(esc(buf.join(' '))) + '</blockquote>');
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (li) {
      const indent = li[1].length;
      const type = /\d+\./.test(li[2]) ? 'ol' : 'ul';
      closeLists(indent + 1);
      const top = listStack[listStack.length - 1];
      if (!top || top.indent < indent || top.type !== type) {
        if (top && top.indent === indent && top.type !== type) out.push('</' + listStack.pop().type + '>');
        out.push('<' + type + ' class="md-list">');
        listStack.push({ type, indent });
      }
      out.push('<li>' + mdInlineRich(esc(li[3])) + '</li>');
      i++;
      continue;
    }
    if (/^\s*$/.test(line)) { closeAllLists(); i++; continue; }
    closeAllLists();
    const buf = [line];
    i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>|```|\|)/.test(lines[i]) && !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])) {
      buf.push(lines[i]); i++;
    }
    out.push('<p class="md-p">' + mdInlineRich(esc(buf.join('\n'))).replace(/\n/g, '<br>') + '</p>');
  }
  closeAllLists();
  return out.join('');
}

// ---------- 消息气泡 ----------
function addUserMsg(text, attachments) {
  clearEmpty();
  const d = document.createElement('div');
  d.className = 'msg user';
  d.innerHTML = `<div class="bubble"></div>`;
  d.querySelector('.bubble').textContent = text;
  if (attachments && attachments.length) {
    const chips = attachments.map((a) => `<span class="chip">📎 ${mdInline(a.name)}</span>`).join(' ');
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.style.textAlign = 'right';
    meta.innerHTML = chips;
    d.appendChild(meta);
  }
  messages.appendChild(d); scrollBottom();
}

// ---------- 任务卡片（实时进度） ----------
function createTask(taskId, msgId, source, convId) {
  clearEmpty();
  const el = document.createElement('div');
  el.className = 'task';
  el.innerHTML = `<div class="title">任务处理${source === 'inbox' ? '<span class="src">📥 inbox</span>' : ''}</div><div class="stages"></div>`;
  messages.appendChild(el);
  tasks[taskId] = { el, stagesEl: el.querySelector('.stages'), seen: new Set(), msgId, activityRows: [] };
  scrollBottom();
  return tasks[taskId];
}

function stageRow(taskId, key, label, sub) {
  const t = tasks[taskId]; if (!t) return;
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

function markPrevDone(taskId, exceptKey) {
  const t = tasks[taskId]; if (!t) return;
  t.stagesEl.querySelectorAll('.stage').forEach((r) => {
    if (r.dataset.k !== exceptKey && !r.classList.contains('err')) {
      r.classList.remove('active'); r.classList.add('done');
    }
  });
}

function stageSub(stage, detail) {
  if (stage === 'routed') return `${detail.projectId || (detail.scaffold ? '新建应用' : '未匹配')} · ${detail.taskType || ''} · 置信度 ${detail.confidence ?? '-'}`;
  if (stage === 'dispatching') return (detail.resumed ? '续接上次会话 · ' : '') + (detail.isBackup ? '使用 backup 副本' : '');
  if (stage === 'subagent_start') return (detail.resumed ? '续接 · ' : '') + (detail.mode === 'readonly' ? '只读模式' : '写模式');
  return '';
}

function applyStage(taskId, stage, detail) {
  const t = tasks[taskId]; if (!t) return;
  if (stage === 'preparing') {
    markPrevDone(taskId, 'preparing');
    stageRow(taskId, 'preparing', STAGE_LABEL.preparing, detail.step || '').classList.add('active');
    return;
  }
  if (stage === 'error') {
    const row = stageRow(taskId, 'error', '出错', detail.reason || '');
    row.classList.remove('active'); row.classList.add('err');
    return;
  }
  if (stage === 'aborted') {
    const row = stageRow(taskId, 'aborted', STAGE_LABEL.aborted, '');
    row.classList.remove('active'); row.classList.add('err');
    return;
  }
  // 实时活动：subAgent 执行中每一步（工具调用 / agent 阶段性说话）
  if (stage === 'activity') {
    applyActivity(taskId, detail);
    return;
  }
  // 临近超时预警：不打断流程，只在活动区上方给个黄条提示
  if (stage === 'warn') {
    let box = t.el.querySelector('.task-warn');
    if (!box) {
      box = document.createElement('div');
      box.className = 'task-warn';
      t.stagesEl.appendChild(box);
    }
    box.textContent = '⚠️ ' + (detail.text || '接近超时上限，仍在执行中…');
    scrollBottom();
    return;
  }
  // 任务清单：subAgent 拆解的大任务，覆盖式渲染(带完成进度 + 每项状态)
  if (stage === 'todos') {
    applyTodos(taskId, detail.items || []);
    return;
  }
  markPrevDone(taskId, stage);
  const row = stageRow(taskId, stage, STAGE_LABEL[stage] || stage, stageSub(stage, detail));
  row.classList.add('active');
}

// 任务清单：覆盖式渲染 subAgent 拆解的大任务，带完成进度和每项状态。
function applyTodos(taskId, items) {
  const t = tasks[taskId]; if (!t) return;
  if (!items.length) return;
  let box = t.el.querySelector('.todos');
  if (!box) {
    box = document.createElement('div');
    box.className = 'todos';
    // 任务清单放在活动流之前（清单是全局视图，活动流是细节）
    const act = t.el.querySelector('.activity');
    if (act) t.stagesEl.insertBefore(box, act);
    else t.stagesEl.appendChild(box);
  }
  const done = items.filter((i) => i.status === 'completed').length;
  const ICON = { completed: '✅', in_progress: '🔄', pending: '⬜' };
  const rows = items.map((i) => {
    const st = i.status || 'pending';
    const d = document.createElement('div');
    d.className = 'todo-item ' + st;
    d.innerHTML = `<span class="todo-ico"></span><span class="todo-txt"></span>`;
    d.querySelector('.todo-ico').textContent = ICON[st] || '⬜';
    d.querySelector('.todo-txt').textContent = i.subject || '';
    return d.outerHTML;
  }).join('');
  box.innerHTML = `<div class="todos-head">📋 任务清单 <b>${done}/${items.length}</b></div>${rows}`;
  scrollBottom();
}

// 实时活动流：在 subagent_start 行下方追加“正在做什么”，保留最近若干条并滚动。
function applyActivity(taskId, detail) {
  const t = tasks[taskId]; if (!t) return;
  // subagent_start 行标为完成（进入实际执行）
  markPrevDone(taskId, 'activity');
  let box = t.el.querySelector('.activity');
  if (!box) {
    box = document.createElement('div');
    box.className = 'activity';
    t.stagesEl.appendChild(box);
    t.activityRows = [];
  }
  const kind = detail.kind || 'tool';
  const label = detail.label || '';
  // 相同文字的连续事件不重复加（避免 text 分片刷屏）
  const last = t.activityRows && t.activityRows[t.activityRows.length - 1];
  if (last && last.dataset.label === label) return;
  const row = document.createElement('div');
  row.className = `act-row ${kind}`;
  row.dataset.label = label;
  const icon = kind === 'text' ? '💬' : '🔧';
  row.innerHTML = `<span class="act-ico">${icon}</span><span class="act-txt"></span>`;
  row.querySelector('.act-txt').textContent = label;
  box.appendChild(row);
  t.activityRows = t.activityRows || [];
  t.activityRows.push(row);
  // 最多保留 6 条，旧的淡出移除
  while (t.activityRows.length > 6) {
    const old = t.activityRows.shift();
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }
  scrollBottom();
}

// 汇总结果 body（实时 done 与历史回放共用）
function resultBody(status, decision, result, reason, file, isBackup, questions) {
  const d = decision || {};
  const badges = [];
  if (d.projectId) badges.push(`<span class="badge">${d.projectId}</span>`);
  if (d.scaffold) badges.push(`<span class="badge">${d.scaffold}</span>`);
  if (d.taskType) badges.push(`<span class="badge ${d.isWrite ? 'write' : 'read'}">${d.isWrite ? '写操作' : '只读'}</span>`);
  if (isBackup) badges.push(`<span class="badge">backup 副本</span>`);
  if (file) badges.push(`<span class="badge link" data-file="${encodeURIComponent(file)}">📄 打开归档</span>`);

  let body = `<div class="meta">${STATUS_LABEL[status] || status}</div>`;
  if (status === 'needs_input' && Array.isArray(questions) && questions.length) {
    const items = questions.map((q) => {
      const text = typeof q === 'string' ? q : (q.text || '');
      const options = (typeof q === 'object' && Array.isArray(q.options)) ? q.options : [];
      const opts = options.length
        ? `<div class="ni-options">${options.map((o) => `<button class="ni-opt" data-opt="${encodeURIComponent(o)}">${mdInline(o)}</button>`).join('')}</div>`
        : '';
      return `<li>${mdInline(text)}${opts}</li>`;
    }).join('');
    body += `<div class="needs-input"><div class="ni-title">🙋 需要你拍板才能继续</div><ol>${items}</ol><div class="ni-hint">点选项一键回复，或在下方输入框自由补充后重新发送。</div></div>`;
  }
  if (d.taskDescription) body += `<div style="font-size:13px;margin-bottom:4px">${mdInline(d.taskDescription)}</div>`;
  if (d.relatedNote) body += `<div class="sub" style="color:var(--warn);font-size:12px">🔗 ${mdInline(d.relatedNote)}</div>`;
  if (d.reason && (status === 'routed_only' || status === 'no_match' || status === 'low_confidence')) body += `<div class="sub" style="color:var(--muted);font-size:12px;margin-top:4px">${mdInline(d.reason)}</div>`;
  if (d.scaffoldRule) body += `<div class="sub" style="font-size:12px;margin-top:4px">脚手架：<code>${d.scaffoldRule.command}</code>（在 ${d.scaffoldRule.createIn}）</div>`;
  if (result) body += `<div class="result md-body">${mdBlock(result)}</div>`;
  if (reason && (status === 'route_error' || status === 'dispatch_error' || status === 'aborted')) body += `<div class="result" style="color:var(--warn)">${mdInline(reason)}</div>`;

  const wrap = document.createElement('div');
  wrap.innerHTML = `${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}${body}`;
  wrap.querySelectorAll('.badge.link').forEach((b) => b.onclick = () => window.agent.openFile(decodeURIComponent(b.dataset.file)));
  wrap.querySelectorAll('.md-link').forEach((a) => a.onclick = (e) => { e.preventDefault(); window.agent.openExternal(a.dataset.href); });
  wrap.querySelectorAll('.ni-opt').forEach((b) => b.onclick = () => { const v = decodeURIComponent(b.dataset.opt); input.value = v; doSend(); });
  return wrap;
}

// ---------- 历史回放 ----------
function renderHistoryAgent(msg) {
  // 从存储的 agent 消息重建：阶段(全部标 done) + 结果
  const el = document.createElement('div');
  el.className = 'task';
  el.innerHTML = `<div class="title">任务处理</div><div class="stages"></div>`;
  messages.appendChild(el);
  const stagesEl = el.querySelector('.stages');
  const seenKeys = new Set();
  for (const s of (msg.stages || [])) {
    if (s.stage === 'preparing') continue; // 准备子步骤太碎，历史里省略
    if (seenKeys.has(s.stage)) continue;
    seenKeys.add(s.stage);
    const row = document.createElement('div');
    row.className = 'stage done';
    if (s.stage === 'error' || s.stage === 'aborted') { row.className = 'stage err'; }
    row.innerHTML = `<div class="dot"></div><div class="txt"><b>${STAGE_LABEL[s.stage] || s.stage}</b> <span class="sub">${mdInline(stageSub(s.stage, s.detail || {}))}</span></div>`;
    stagesEl.appendChild(row);
  }
  el.appendChild(resultBody(msg.status, msg.decision, msg.result, msg.reason, msg.file, msg.isBackup, msg.questions));
}

function loadConversation(conv) {
  messages.innerHTML = '';
  currentConvId = conv.id;
  // 顶部「🛠 开发 msg-agent」按钮的选中态：当前在元会话里就高亮
  const sdb = $('#selfDevBtn'); if (sdb) sdb.classList.toggle('active', !!conv.selfDev);
  // 清空 tasks 里的活卡片引用(DOM 已随 innerHTML 清空)；快照 liveProgress 保留，下面按需重建
  for (const tid of Object.keys(tasks)) delete tasks[tid];
  // 元会话：顶部提示"正在开发 agent 自身"（清空会话入口在顶部「🛠 开发 msg-agent」按钮的右键菜单）
  if (conv.selfDev) {
    const banner = document.createElement('div');
    banner.className = 'child-banner';
    banner.innerHTML = `🛠 开发 <b>msg-agent</b> 自身：直接说需求即可改这个 app 的功能（默认可写）。改完到「设置 → 版本与更新」检查更新并一键更新生效。`;
    messages.appendChild(banner);
  }
  // 子节点：顶部提示"正在直连 subAgent"
  if (conv.parentId) {
    const banner = document.createElement('div');
    banner.className = 'child-banner';
    banner.innerHTML = `🤖 正在直连 <b>${mdInline(conv.projectId || '')}</b> 的 subAgent（继续上次会话，发消息直接跟它对话，跳过路由）`;
    messages.appendChild(banner);
  }
  const liveIds = Object.keys(liveProgress).filter((tid) => liveProgress[tid].convId === conv.id);
  const liveMsgIds = new Set(liveIds.map((tid) => liveProgress[tid].msgId));
  for (const m of (conv.messages || [])) {
    if (m.role === 'user') addUserMsg(m.text, m.attachments);
    else if (m.id && liveMsgIds.has(m.id)) continue;
    else renderHistoryAgent(m);
  }
  for (const tid of liveIds) {
    const lp = liveProgress[tid];
    createTask(tid, lp.msgId, lp.source, conv.id);
    for (const ev of lp.events) applyStage(tid, ev.stage, ev.detail);
  }
  if (!(conv.messages || []).length && !conv.parentId && !conv.selfDev && !liveIds.length) {
    messages.innerHTML = `<div class="empty" id="emptyHint"><div class="big">💬</div>这是一个新对话，说点什么开始吧。</div>`;
  }
  scrollBottom();
  refreshFoot();
  highlightActiveConv();
  refreshSendBtn();
}

// ---------- 侧边栏 ----------
const collapsed = new Set();   // 记住哪些父节点被收起

async function refreshConvList() {
  const list = await window.agent.listConversations();
  const box = $('#convList');
  box.innerHTML = '';
  for (const c of list) {
    if (c.selfDev) continue;   // 元会话(开发 msg-agent)不在列表展示，只靠顶部按钮进入
    const children = c.children || [];
    // 运行态：父会话自身在跑，或它任一 subAgent 子节点在跑(实际干活的是子节点)
    const running = !!runningByConv[c.id] || children.some((ch) => !!runningByConv[ch.id]);
    const d = document.createElement('div');
    d.className = 'conv' + (c.id === currentConvId ? ' active' : '') + (running ? ' running' : ' done');
    d.dataset.id = c.id;
    const isCollapsed = collapsed.has(c.id);
    const arrow = children.length ? `<span class="arrow" title="${isCollapsed ? '展开' : '收起'} subAgent">${isCollapsed ? '▶' : '▼'}</span>` : '';
    // 标题按首个「 · 」拆成【项目名】+【需求摘要】(composeTitle 生成规则)；
    // 第一行 = 项目名 + 文件夹名(lastProject)，第二行 = 需求摘要
    const rawTitle = c.title || '新对话';
    const sepIdx = rawTitle.indexOf(' · ');
    const projName = sepIdx >= 0 ? rawTitle.slice(0, sepIdx) : rawTitle;
    const reqName = sepIdx >= 0 ? rawTitle.slice(sepIdx + 3) : '';
    const folder = c.lastProject ? `<span class="cp-folder" title="${mdInline(c.lastProject)}">📁 ${mdInline(c.lastProject)}</span>` : '';
    const statusDot = `<span class="conv-status" title="${running ? '执行中' : '已完成'}"></span>`;
    d.innerHTML = `${arrow}<div class="ct" title="${mdInline(rawTitle)}"><span class="ct-proj">${mdInline(projName)}</span>${folder}</div>
      ${reqName ? `<div class="cr" title="${mdInline(reqName)}">${mdInline(reqName)}</div>` : ''}
      <div class="cm">${statusDot}${c.msgCount || 0} 条 · ${fmtTime(c.updatedAt)}</div>`;
    d.onclick = (e) => {
      if (e.target.classList.contains('arrow')) { toggleCollapse(c.id); return; }
      openConv(c.id);
    };
    d.oncontextmenu = (e) => {
      e.preventDefault();
      showConvMenu(e.clientX, e.clientY, c.id, c.title || '新对话', true, children);
    };
    box.appendChild(d);

    // 子节点(subAgent)
    if (children.length) {
      const wrap = document.createElement('div');
      wrap.className = 'children' + (isCollapsed ? ' collapsed' : '');
      for (const ch of children) {
        const cd = document.createElement('div');
        const chRunning = !!runningByConv[ch.id];
        cd.className = 'conv-child' + (ch.id === currentConvId ? ' active' : '') + (chRunning ? ' running' : ' done');
        cd.dataset.id = ch.id;
        const chDot = `<span class="conv-status" title="${chRunning ? '执行中' : '已完成'}"></span>`;
        cd.innerHTML = `<div class="cc-title" title="${mdInline(ch.title || ch.projectId)}">${mdInline(ch.title || ch.projectId)}</div>
          <div class="cc-meta">${chDot}${ch.msgCount || 0} 条 · ${fmtTime(ch.updatedAt)}</div>`;
        cd.onclick = (e) => {
          openConv(ch.id);
        };
        cd.oncontextmenu = (e) => {
          e.preventDefault();
          showConvMenu(e.clientX, e.clientY, ch.id, ch.title || ch.projectId, false, null);
        };
        wrap.appendChild(cd);
      }
      box.appendChild(wrap);
    }
  }
}

function toggleCollapse(id) {
  if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
  refreshConvList();
}

function highlightActiveConv() {
  document.querySelectorAll('.conv, .conv-child').forEach((d) => d.classList.toggle('active', d.dataset.id === currentConvId));
}

// 会话右键菜单：复制会话id / 删除。isParent 决定删除确认文案；children 用于父会话删除后判断当前视图。
let _convMenuEl = null;
function closeConvMenu() { if (_convMenuEl) { _convMenuEl.remove(); _convMenuEl = null; document.removeEventListener('click', closeConvMenu); document.removeEventListener('contextmenu', closeConvMenu); } }
function showConvMenu(x, y, convId, title, isParent, children) {
  closeConvMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.innerHTML = `
    <div class="ctx-item" data-act="copy">复制会话 id</div>
    <div class="ctx-item danger" data-act="del">删除</div>`;
  document.body.appendChild(menu);
  // 定位：避免超出视口右/下边界
  const mw = 160, mh = 80;
  menu.style.left = Math.min(x, window.innerWidth - mw) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - mh) + 'px';
  _convMenuEl = menu;
  menu.querySelector('[data-act="copy"]').onclick = async (e) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(convId); } catch (err) {}
    closeConvMenu();
  };
  menu.querySelector('[data-act="del"]').onclick = async (e) => {
    e.stopPropagation();
    closeConvMenu();
    const tip = isParent
      ? `删除对话「${title}」？其 subAgent 子节点和附件副本也会一并清理，不可恢复。`
      : `删除 subAgent 会话「${title}」？其附件副本也会清理，不可恢复。`;
    if (!confirm(tip)) return;
    await window.agent.deleteConversation(convId);
    const hitCur = currentConvId === convId || (isParent && children && children.some((ch) => ch.id === currentConvId));
    if (hitCur) { currentConvId = null; messages.innerHTML = `<div class="empty" id="emptyHint"><div class="big">💬</div>对话已删除，新建或选择左侧对话继续。</div>`; refreshFoot(); }
    refreshConvList();
  };
  // 下一帧起监听关闭（避免本次右键的事件立即触发关闭）
  setTimeout(() => { document.addEventListener('click', closeConvMenu); document.addEventListener('contextmenu', closeConvMenu); }, 0);
}

// 顶部「🛠 开发 msg-agent」按钮的右键菜单：清空 selfDev 会话
async function clearSelfDevConv() {
  if (!confirm('清空「开发 msg-agent」会话？所有消息记录清除、上下文归零，下条消息将重开一个干净的 claude 会话。不可恢复。')) return;
  const conv = await window.agent.openSelfDev();   // 拿到(或建好)元会话，取其 id
  await window.agent.clearConversation(conv.id);
  delete liveProgress[conv.id];
  const fresh = await window.agent.getConversation(conv.id);
  loadConversation(fresh);
  refreshConvList();
}
function showSelfDevMenu(x, y) {
  closeConvMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.innerHTML = `<div class="ctx-item danger" data-act="clear">清空会话</div>`;
  document.body.appendChild(menu);
  const mw = 160, mh = 44;
  menu.style.left = Math.min(x, window.innerWidth - mw) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - mh) + 'px';
  _convMenuEl = menu;
  menu.querySelector('[data-act="clear"]').onclick = (e) => { e.stopPropagation(); closeConvMenu(); clearSelfDevConv(); };
  setTimeout(() => { document.addEventListener('click', closeConvMenu); document.addEventListener('contextmenu', closeConvMenu); }, 0);
}

async function openConv(id) {
  const conv = await window.agent.getConversation(id);
  if (conv) loadConversation(conv);
}

async function newConv() {
  const conv = await window.agent.createConversation();
  await refreshConvList();
  loadConversation(conv);
  $('#input').focus();
}

// 底部信息：优先展示上下文占用百分比(仿 Claude)，字节占用作为副信息。
// 可选传入已知的 { tokens, window } 覆盖(task:done 推送的即时值)，否则从会话读。
async function refreshFoot(override) {
  const foot = $('#sbFoot');
  if (!currentConvId) { foot.innerHTML = '<div class="foot-sub">当前对话占用：—</div>'; return; }
  const bytes = await window.agent.conversationSize(currentConvId);
  let tokens = 0, win = 200000;
  if (override && override.tokens) { tokens = override.tokens; win = override.window || 200000; }
  else {
    const conv = await window.agent.getConversation(currentConvId);
    if (conv) { tokens = conv.contextTokens || 0; win = conv.contextWindow || 200000; }
    // 父会话自身不跑 claude、无自己的上下文——聚合名下所有 subAgent 子节点占比总和
    if (!tokens && conv && conv.children && conv.children.length) {
      let sumTokens = 0, sumWin = 0;
      for (const k of conv.children) {
        const kc = await window.agent.getConversation(k.id);
        if (kc && kc.contextTokens) { sumTokens += kc.contextTokens; sumWin += (kc.contextWindow || 200000); }
      }
      if (sumTokens > 0) { tokens = sumTokens; win = sumWin || 200000; }
    }
  }
  renderFoot(foot, tokens, win, bytes);
}
function renderFoot(foot, tokens, win, bytes) {
  if (!tokens || !win) {
    // 无 token 用量(新会话未跑 claude / 旧会话未记录)：统一展示灰色环形占位，视觉与有数据时一致
    const R = 13, C = 2 * Math.PI * R;
    foot.innerHTML = `
      <div class="foot-ctx">
        <div class="ring-wrap blank">
          <svg class="ring" viewBox="0 0 32 32" width="32" height="32">
            <circle class="ring-bg" cx="16" cy="16" r="${R}"></circle>
            <circle class="ring-fg" cx="16" cy="16" r="${R}" stroke-dasharray="0 ${C.toFixed(2)}"></circle>
            <circle class="ring-spin" cx="16" cy="16" r="${R}" stroke-dasharray="0 ${C.toFixed(2)}"></circle>
          </svg>
          <div class="ring-center"><span class="ring-pct" style="opacity:.6">—</span></div>
        </div>
        <div class="foot-meta">
          <div class="foot-ctx-label">上下文 <b>—</b></div>
          <div class="foot-ctx-num">占用 ${fmtSize(bytes)}</div>
        </div>
      </div>`;
    return;
  }
  const pct = Math.min(100, Math.round((tokens / win) * 100));
  let level = 'ok';
  if (pct >= 90) level = 'err';
  else if (pct >= 70) level = 'warn';
  const kTok = tokens >= 1000 ? (tokens / 1000).toFixed(tokens >= 100000 ? 0 : 1) + 'k' : String(tokens);
  const kWin = Math.round(win / 1000) + 'k';
  // 环形图：R=13，周长 2πR≈81.68。进度弧用 stroke-dasharray 控制。
  const R = 13, C = 2 * Math.PI * R;
  const dash = (pct / 100) * C;
  foot.innerHTML = `
    <div class="foot-ctx">
      <div class="ring-wrap ${level}" id="ctxRing" title="点击压缩上下文（/compact）" role="button" tabindex="0">
        <svg class="ring" viewBox="0 0 32 32" width="32" height="32">
          <circle class="ring-bg" cx="16" cy="16" r="${R}"></circle>
          <circle class="ring-fg" cx="16" cy="16" r="${R}"
            stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}"
            stroke-dashoffset="0"></circle>
          <circle class="ring-spin" cx="16" cy="16" r="${R}"
            stroke-dasharray="${(C * 0.28).toFixed(2)} ${(C * 0.72).toFixed(2)}"></circle>
        </svg>
        <div class="ring-center">
          <span class="ring-pct">${pct}%</span>
        </div>
      </div>
      <div class="foot-meta">
        <div class="foot-ctx-label">上下文 <b class="${level}">${pct}%</b></div>
        <div class="foot-ctx-num">${kTok} / ${kWin}</div>
      </div>
    </div>`;
  const ring = foot.querySelector('#ctxRing');
  if (ring) {
    ring.onclick = doCompact;
    ring.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); doCompact(); } };
  }
}

// 点击环形：对当前会话跑 /compact，压缩时环形转圈动画，完成后回到占比环。
let compacting = false;
async function doCompact() {
  if (compacting || !currentConvId) return;
  const foot = $('#sbFoot');
  const ring = foot.querySelector('#ctxRing');
  compacting = true;
  if (ring) ring.classList.add('compacting');
  try {
    const res = await window.agent.compactConversation(currentConvId);
    if (res && res.ok) {
      refreshFoot({ tokens: res.contextTokens, window: res.contextWindow });
      // "Not enough messages to compact." 等提示原样透出，便于知道结果
      const note = (res.note || '').trim();
      if (note && !/success|已压缩|compacted/i.test(note)) {
        const sub = $('#sbFoot').querySelector('.foot-sub');
        if (sub) sub.textContent = note.slice(0, 40);
      }
    } else {
      if (ring) ring.classList.remove('compacting');
      alert('压缩失败：' + ((res && res.error) || '未知错误'));
      refreshFoot();
    }
  } catch (e) {
    if (ring) ring.classList.remove('compacting');
    alert('压缩失败：' + e.message);
  } finally {
    compacting = false;
  }
}

// ---------- 事件订阅 ----------
window.agent.onTaskStart((d) => {
  // 记录该会话运行态(无论是否当前视图)
  setConvRunning(d.convId, d.id);
  // 快照：无条件累积运行中任务的实时进度，供切走再切回时重建卡片
  liveProgress[d.id] = { convId: d.convId, msgId: d.msgId, source: d.source, message: d.message, attachments: d.attachments || [], events: [] };
  taskMeta[d.id] = { source: d.source, convId: d.convId, msgId: d.msgId, message: d.message, attachments: d.attachments || [] };
  // 只渲染当前对话的任务(inbox 建的新对话不打断当前视图，靠列表刷新体现)
  if (d.convId && d.convId !== currentConvId) { refreshConvList(); return; }
  addUserMsg(d.message, d.attachments);
  createTask(d.id, d.msgId, d.source, d.convId);
});

window.agent.onTaskStage(({ id, stage, detail }) => {
  // 无条件累积到快照(即使当前不在该会话视图，切回来才能重建完整进度)
  const lp = liveProgress[id];
  if (lp) lp.events.push({ stage, detail });
  if (!tasks[id]) return;
  applyStage(id, stage, detail);
});

window.agent.onTaskDone(({ id, convId, status, decision, result, reason, file, isBackup, questions, ctxConvId, contextTokens, contextWindow }) => {
  // 先按 convId 清运行态(无论是否当前视图)，保证左侧列表/按钮状态正确
  setConvRunning(convId, null);
  delete liveProgress[id];   // 任务结束，清快照(结果已持久化，切回读历史即可)
  refreshConvList();
  // 上下文占比刷新
  if (ctxConvId && ctxConvId === currentConvId && contextTokens) {
    refreshFoot({ tokens: contextTokens, window: contextWindow });
  } else {
    refreshFoot();
  }
  let t = tasks[id];
  // 兜底：done 到达时正在该会话视图，但卡片不存在(切走时被清)——用元信息重建再贴结果，修复"结束不实时更新"
  if (!t && convId === currentConvId) {
    const meta = taskMeta[id] || {};
    addUserMsg(meta.message || '', meta.attachments || []);
    t = createTask(id, meta.msgId, meta.source, convId);
  }
  if (!t) { delete taskMeta[id]; return; }   // 确实不在当前视图，靠切回读历史
  markPrevDone(id, null);
  t.el.appendChild(resultBody(status, decision, result, reason, file, isBackup, questions));
  delete tasks[id];
  delete taskMeta[id];
  scrollBottom();
});

window.agent.onInboxStatus(({ watching }) => { $('#inboxPill').style.display = watching ? '' : 'none'; });

// 父节点自动挂了子节点 / 子节点更新 → 刷新左侧树
window.agent.onTreeUpdate(() => { refreshConvList(); refreshFoot(); });

// ---------- 发送 / 停止 ----------
const input = $('#input'), sendBtn = $('#send');
const runningByConv = {};   // convId -> taskId（每个会话各自的运行态）

function autoGrow() {
  input.style.height = 'auto';
  const h = Math.min(input.scrollHeight, 120);
  input.style.height = h + 'px';
  // 只有内容顶到最大高度时才显示滚动条，否则隐藏(避免空内容/单行也出条)
  input.style.overflowY = input.scrollHeight > 120 ? 'auto' : 'hidden';
}
input.addEventListener('input', autoGrow);

// 按钮状态只反映"当前打开会话"是否在跑；停止只作用于该会话的任务
function refreshSendBtn() {
  const running = currentConvId && runningByConv[currentConvId];
  if (running) {
    sendBtn.textContent = '■ 停止';
    sendBtn.classList.add('stop');
  } else {
    sendBtn.textContent = '发送';
    sendBtn.classList.remove('stop');
  }
  sendBtn.disabled = false;
}

// 记录/清除某会话的运行态，并刷新受影响的 UI（发送按钮 + 列表运行/完成状态点）
function setConvRunning(convId, taskId) {
  if (!convId) return;
  if (taskId) runningByConv[convId] = taskId;
  else delete runningByConv[convId];
  if (convId === currentConvId) refreshSendBtn();
  refreshConvList();
}

async function doSend() {
  // 当前会话正在跑 → 点击=停止该会话的任务
  const runningTask = currentConvId && runningByConv[currentConvId];
  if (runningTask) {
    await window.agent.abort(runningTask);
    return;
  }
  const msg = input.value.trim();
  if (!msg && !pendingAttachments.length) return;
  // 没有当前对话则先建一个
  if (!currentConvId) { const c = await window.agent.createConversation(); currentConvId = c.id; await refreshConvList(); }
  input.value = ''; autoGrow();
  const attachments = pendingAttachments.slice();
  pendingAttachments = []; renderAttachBar();
  try {
    await window.agent.sendMessage({ message: msg, convId: currentConvId, attachments: attachments.map((a) => a.path) });
  } catch (e) { console.error(e); setConvRunning(currentConvId, null); }
  input.focus();
}
sendBtn.onclick = doSend;
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); } });

// ---------- 附件 ----------
function renderAttachBar() {
  const bar = $('#attachBar');
  bar.innerHTML = pendingAttachments.map((a, i) =>
    `<span class="chip">📎 ${mdInline(a.name)} <span class="x" data-i="${i}">✕</span></span>`
  ).join('');
  bar.querySelectorAll('.x').forEach((x) => x.onclick = () => { pendingAttachments.splice(+x.dataset.i, 1); renderAttachBar(); });
}
$('#attachBtn').onclick = async () => {
  const picked = await window.agent.pickFiles();
  if (picked && picked.length) { pendingAttachments.push(...picked); renderAttachBar(); }
};

// ---------- 设置面板 ----------
$('#gearBtn').onclick = () => $('#settings').classList.toggle('open');

// ---------- 侧栏 / 设置面板 拖拽改宽 ----------
(function setupResizers() {
  const root = document.documentElement;
  // 恢复上次宽度
  const savedSb = parseInt(localStorage.getItem('sidebarW'), 10);
  if (savedSb) root.style.setProperty('--sidebar-w', savedSb + 'px');
  const savedSet = parseInt(localStorage.getItem('settingsW'), 10);
  if (savedSet) root.style.setProperty('--settings-w', savedSet + 'px');

  // dir=1：往右拖变宽(侧栏)；dir=-1：往左拖变宽(设置面板，在右侧)
  function bind(handleId, cssVar, storeKey, dir, min, max) {
    const handle = document.getElementById(handleId);
    if (!handle) return;
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = parseInt(getComputedStyle(root).getPropertyValue(cssVar), 10)
        || (handleId === 'sidebarResizer' ? 236 : 300);
      const settings = document.getElementById('settings');
      // 拖拽期间禁用过渡，保证跟手
      const prevTrans = settings.style.transition;
      if (handleId === 'settingsResizer') settings.style.transition = 'none';
      handle.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      const onMove = (ev) => {
        let w = startW + (ev.clientX - startX) * dir;
        w = Math.max(min, Math.min(max, w));
        root.style.setProperty(cssVar, w + 'px');
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        handle.classList.remove('dragging');
        document.body.style.cursor = '';
        if (handleId === 'settingsResizer') settings.style.transition = prevTrans;
        const now = parseInt(getComputedStyle(root).getPropertyValue(cssVar), 10);
        if (now) localStorage.setItem(storeKey, now);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }
  bind('sidebarResizer', '--sidebar-w', 'sidebarW', 1, 180, 480);
  bind('settingsResizer', '--settings-w', 'settingsW', -1, 240, 560);
})();
// 设置抽屉 tab 切换
let projLoaded = false;
document.querySelectorAll('.set-tabs button').forEach((b) => b.onclick = () => {
  const tab = b.dataset.tab;
  document.querySelectorAll('.set-tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === tab));
  if (tab === 'projects' && !projLoaded) { projLoaded = true; loadProjectsUI(); }
});
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme || 'auto');
}
function renderMode() {
  document.querySelectorAll('#execMode button').forEach((b) => b.classList.toggle('active', b.dataset.v === cfg.execMode));
  document.querySelectorAll('#themeMode button').forEach((b) => b.classList.toggle('active', b.dataset.v === (cfg.theme || 'auto')));
  $('#modeHint').textContent = MODE_HINT[cfg.execMode] || '';
  $('#modePill').textContent = '模式: ' + (MODE_PILL[cfg.execMode] || cfg.execMode);
  $('#cVal').textContent = cfg.concurrent;
  $('#tInbox').classList.toggle('on', !!cfg.inboxWatch);
  $('#tNotify').classList.toggle('on', !!cfg.notify);
  $('#tBypass').classList.toggle('on', !!cfg.bypass);
}
async function apply(patch) { cfg = await window.agent.setConfig(patch); if (patch.theme) applyTheme(patch.theme); renderMode(); }
document.querySelectorAll('#execMode button').forEach((b) => b.onclick = () => apply({ execMode: b.dataset.v }));
document.querySelectorAll('#themeMode button').forEach((b) => b.onclick = () => apply({ theme: b.dataset.v }));
$('#cMinus').onclick = () => apply({ concurrent: Math.max(1, cfg.concurrent - 1) });
$('#cPlus').onclick = () => apply({ concurrent: Math.min(8, cfg.concurrent + 1) });
$('#tInbox').onclick = () => apply({ inboxWatch: !cfg.inboxWatch });
$('#tNotify').onclick = () => apply({ notify: !cfg.notify });
$('#tBypass').onclick = () => apply({ bypass: !cfg.bypass });
$('#newConvBtn').onclick = newConv;
$('#selfDevBtn').onclick = async () => {
  const conv = await window.agent.openSelfDev();
  await refreshConvList();
  loadConversation(conv);
  $('#input').focus();
};
$('#selfDevBtn').addEventListener('contextmenu', (e) => { e.preventDefault(); showSelfDevMenu(e.clientX, e.clientY); });

// ---------- 设置面板·项目列表 ----------
let allProjects = [];
let runAccessTypes = {};
const RUN_OPTS = [['', '无（本地直接访问）'], ['chenxin-proxy', 'chenxin 代理'], ['devLogin', 'devLogin 登录态'], ['mock', 'mock 数据']];

async function loadProjectsUI() {
  const { projects, runAccessTypes: rt } = await window.agent.listProjects();
  allProjects = projects; runAccessTypes = rt || {};
  $('#projCount').textContent = projects.length;
  renderProjects('');
}

function renderProjects(filter) {
  const box = $('#projList');
  const kw = (filter || '').trim().toLowerCase();
  const list = kw
    ? allProjects.filter((p) => (p.name + ' ' + p.id + ' ' + (p.keywords || []).join(' ')).toLowerCase().includes(kw))
    : allProjects;
  box.innerHTML = '';
  for (const p of list) {
    const item = document.createElement('div');
    item.className = 'proj-item';
    item.dataset.id = p.id;
    const runLabel = p.runAccess ? (RUN_OPTS.find((o) => o[0] === p.runAccess) || ['', p.runAccess])[1] : '';
    item.innerHTML = `
      <div class="proj-head">
        <span class="proj-star" title="常用">${p.frequent ? '⭐' : '☆'}</span>
        <span class="proj-name" title="${mdInline(p.name)}">${mdInline(p.name)}</span>
        <span class="spacer"></span>
        ${runLabel ? `<span class="proj-run">${runLabel}</span>` : ''}
      </div>
      <div class="proj-sub"><span class="proj-id">${p.id}</span></div>
      ${p.dev && p.dev.featureBranch ? `<div class="proj-dev">🌿 ${mdInline(p.dev.requirement || '开发中')} · <code>${p.dev.featureBranch}</code>${p.dev.preBranch ? ` → <code>${p.dev.preBranch}</code>` : ''}</div>` : ''}
      <div class="proj-path" title="${p.path}">${p.path}</div>
      <div class="proj-edit">
        <label>描述</label><textarea class="e-desc">${p.description || ''}</textarea>
        <label>关键词（逗号分隔，影响路由匹配）</label><input class="e-kw" value="${(p.keywords || []).join(', ')}">
        <label>运行方式</label>
        <select class="e-run">${RUN_OPTS.map((o) => `<option value="${o[0]}"${o[0] === p.runAccess ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
        <label>当前需求</label><input class="e-req" value="${(p.dev && p.dev.requirement) || ''}" placeholder="如：品牌门店激励金">
        <label>功能分支</label><input class="e-feat" value="${(p.dev && p.dev.featureBranch) || ''}" placeholder="如：feature/brandStoreBonus">
        <label>预发分支（合并到这里部署预发）</label><input class="e-pre" value="${(p.dev && p.dev.preBranch) || ''}" placeholder="如：pre">
        <div class="warn-tip">改描述/关键词/分支会影响路由与自动切分支，谨慎修改</div>
        <button class="save">保存</button>
      </div>`;
    // 星标：直接切换 frequent
    item.querySelector('.proj-star').onclick = async (e) => {
      e.stopPropagation();
      await window.agent.updateProject(p.id, { frequent: !p.frequent });
      p.frequent = !p.frequent;
      e.target.textContent = p.frequent ? '⭐' : '☆';
      const src = allProjects.find((x) => x.id === p.id); if (src) src.frequent = p.frequent;
    };
    // 点头部展开/收起编辑区
    item.querySelector('.proj-head').onclick = () => item.querySelector('.proj-edit').classList.toggle('open');
    // 保存
    item.querySelector('.save').onclick = async () => {
      const patch = {
        description: item.querySelector('.e-desc').value,
        keywords: item.querySelector('.e-kw').value,
        runAccess: item.querySelector('.e-run').value,
        dev: {
          requirement: item.querySelector('.e-req').value,
          featureBranch: item.querySelector('.e-feat').value,
          preBranch: item.querySelector('.e-pre').value,
        },
      };
      const btn = item.querySelector('.save');
      btn.textContent = '保存中…'; btn.disabled = true;
      await window.agent.updateProject(p.id, patch);
      // 更新本地缓存
      Object.assign(p, { description: patch.description, keywords: patch.keywords.split(/[,，]/).map((s) => s.trim()).filter(Boolean), runAccess: patch.runAccess });
      const dv = patch.dev; p.dev = (dv.featureBranch || dv.preBranch || dv.requirement) ? { featureBranch: dv.featureBranch.trim(), preBranch: dv.preBranch.trim(), requirement: dv.requirement.trim() } : null;
      const src = allProjects.find((x) => x.id === p.id); if (src) Object.assign(src, p);
      btn.textContent = '已保存 ✓';
      setTimeout(() => { btn.textContent = '保存'; btn.disabled = false; }, 1200);
    };
    box.appendChild(item);
  }
  if (!list.length) box.innerHTML = '<div style="font-size:12px;color:var(--muted);padding:8px">没有匹配的项目</div>';
}

$('#projSearch').addEventListener('input', (e) => renderProjects(e.target.value));

// ---------- 自检更新 ----------
let updInfo = null;
function showUpdatePill(info) {
  updInfo = info;
  const pill = $('#updatePill');
  pill.style.display = '';
  pill.textContent = `🆕 有新版本（落后 ${info.behind} 次提交）· 点此更新`;
  pill.onclick = doUpdate;
  // 设置面板里的「立即更新」按钮也显示出来
  const b = $('#doUpdBtn'); if (b) { b.style.display = ''; b.onclick = doUpdate; }
}
async function doUpdate() {
  if (!confirm('一键更新将拉取最新代码并重新打包（约 1-2 分钟），完成后 app 会自动重启。现在更新？')) return;
  const pill = $('#updatePill');
  pill.onclick = null;
  pill.textContent = '⏳ 更新中…';
  const r = await window.agent.performUpdate();
  if (!r.ok) {
    pill.textContent = '⚠️ 更新失败';
    alert('更新失败：' + (r.reason || '未知错误') + '\n\n可手动执行：\ncd ~/msg-agent && git pull && npm run repack');
    pill.onclick = doUpdate;
    pill.textContent = `🆕 有新版本 · 重试`;
  }
  // 成功则主进程会重启 app
}
window.agent.onUpdateAvailable((info) => { if (info && info.hasUpdate) showUpdatePill(info); });
window.agent.onUpdateProgress(({ step }) => {
  const pill = $('#updatePill'); if (pill) pill.textContent = '⏳ ' + step;
  const r = $('#updResult'); if (r) r.textContent = step;
});
$('#checkUpdBtn').onclick = async () => {
  const btn = $('#checkUpdBtn'), out = $('#updResult');
  btn.disabled = true; btn.textContent = '检查中…'; out.textContent = '';
  const info = await window.agent.checkUpdate();
  btn.disabled = false; btn.textContent = '检查更新';
  if (!info.sourceOk) { out.textContent = '⚠️ ' + (info.reason || '无法检查') + '　手动：' + info.manualCmd; return; }
  if (info.hasUpdate) { out.textContent = `有新版本，落后 ${info.behind} 次提交`; showUpdatePill(info); }
  else { out.textContent = '✓ 已是最新版本'; }
};

// ---------- 启动 ----------
(async () => {
  cfg = await window.agent.getConfig();
  applyTheme(cfg.theme);
  renderMode();
  if (cfg.inboxWatch) $('#inboxPill').style.display = '';
  const env = await window.agent.envInfo();
  const envEl = $('#env');
  envEl.className = 'env';
  if (env.pathFixed) {
    if (env.fallback) { envEl.classList.add('fallback'); envEl.title = 'PATH: 兜底模式 — 未能从登录 shell 抓到 PATH，已用常见目录兜底，个别工具可能调不到'; }
    else { envEl.classList.add('ok'); envEl.title = 'PATH: 已修复 — 命令行工具(claude/o2/git 等)搜索路径已就绪'; }
  } else {
    envEl.title = '';   // 终端启动，PATH 本就正常，不显示状态灯
  }
  const ui = $('#updInfo'); if (ui) ui.textContent = `当前版本 v${env.version || '?'}${env.commit ? ' · ' + env.commit : ''}`;
  await refreshConvList();
  // 项目列表惰性加载：首次切到「项目」tab 时才 loadProjectsUI()
  // 打开最近一个对话；没有则等用户新建
  const list = await window.agent.listConversations();
  if (list.length) openConv(list[0].id);
  input.focus();
})();

// 滚动条：仅滚动时显示滑块，停止后隐藏。捕获阶段监听所有可滚动容器的 scroll。
(function () {
  const timers = new WeakMap();
  document.addEventListener('scroll', (e) => {
    const el = e.target;
    if (!el || !el.classList) return;
    el.classList.add('scrolling');
    const prev = timers.get(el);
    if (prev) clearTimeout(prev);
    timers.set(el, setTimeout(() => el.classList.remove('scrolling'), 800));
  }, true);
})();
