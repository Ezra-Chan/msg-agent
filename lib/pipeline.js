'use strict';
const { route } = require('./router');
const { dispatch } = require('./dispatcher');
const { audit } = require('./logger');
const { saveResult } = require('./results');

// 处理一条消息的核心流程：路由 → (可选)执行 → 归档。
// 不做任何终端交互(确认/打印)，返回结构化结果，供 CLI 和 watch 复用。
// opts:
//   execute   - 是否真正拉起 subAgent（false=只路由）
//   allowWrite- 是否允许执行写操作（watch 无人值守时可设 false，只自动跑只读）
//   onConfirm - async(decision)=>bool，写操作确认回调（CLI 传入交互确认；不传则按 allowWrite 决定）
//   source    - 来源标记(如 'cli' | 'inbox')，写进审计日志
//   minConfidence - 低于此置信度不执行，默认 0.5
// 返回: { decision, status, result?, file?, reason? }
//   status: 'routed_only' | 'no_match' | 'low_confidence' | 'scaffold' |
//           'skipped_write' | 'executed' | 'needs_input' | 'aborted' | 'route_error' | 'dispatch_error'
async function processMessage(message, opts = {}) {
  const {
    execute = false,
    allowWrite = true,
    onConfirm = null,
    source = 'cli',
    minConfidence = 0.5,
    scheduler = null,   // 并发调度器；提供则通过它抢占工作区(支持 backup 分流)
    onWorkspace = null, // 回调(dir, isBackup)：拿到工作区时通知调用方(用于日志)
    onStage = null,     // 回调(stage, detail)：分阶段进度事件(routing/routed/queued/preparing/dispatching/executed/...)
    resumeSessionId = null, // 智能续接：有则让 subAgent --resume 上次会话
    lockedWorkdir = null,   // 续接时复用的工作目录(保证 session 对得上，跳过 scheduler 重新抢占)
    resolveResume = null,   // async(projectId)=>{sessionId,workdir}|null：路由后按项目查历史会话决定是否续接
    attachments = [],       // 随消息的附件 [{name,path,size}]，传给 subAgent
    permissionMode = null,  // 覆盖权限模式(如 bypassPermissions 开关)
    allowMerge = false,     // 用户确认的合并任务：放行 checkout/merge/push
    signal = null,          // AbortSignal：打断当前任务
    directDispatch = null,  // {project, projectId, taskType, isWrite}：跳过路由直连 subAgent(子节点续接用)
    model = null,           // 指定模型(opus/sonnet/haiku)，透传给 subAgent
  } = opts;

  // 阶段事件辅助：失败不阻断主流程
  const stage = (name, detail) => { if (onStage) { try { onStage(name, detail || {}); } catch (e) {} } };

  let decision;
  if (directDispatch) {
    // 子节点直连：跳过路由，用给定项目直接进 dispatch
    decision = {
      projectId: directDispatch.projectId,
      project: directDispatch.project,
      taskType: directDispatch.taskType || 'chat',
      isWrite: !!directDispatch.isWrite,
      confidence: 1,
      taskDescription: message,
      _direct: true,
    };
    stage('routed', { projectId: decision.projectId, taskType: decision.taskType, isWrite: decision.isWrite, confidence: 1, taskDescription: message, direct: true });
  } else {
    stage('routing', { message });
    try {
      decision = await route(message, { signal });
    } catch (e) {
      // 路由阶段被打断(esc/停止)：callClaude 收到 signal 会 SIGKILL 并 reject 'aborted'
      if (e && e.message === 'aborted') {
        audit('aborted', { source, message });
        stage('aborted', {});
        return { status: 'aborted', reason: '已被用户打断' };
      }
      audit('route_error', { source, message, error: e.message });
      stage('error', { phase: 'route', reason: e.message });
      return { status: 'route_error', reason: e.message };
    }
    audit('routed', { source, message, decision: { ...decision, project: undefined } });
    stage('routed', {
      projectId: decision.projectId,
      scaffold: decision.scaffold || null,
      taskType: decision.taskType,
      isWrite: decision.isWrite,
      confidence: decision.confidence,
      taskDescription: decision.taskDescription,
      targetBranch: decision.targetBranch || null,
      relatedNote: decision.relatedNote || null,
    });
  }

  // 元指令分流：这条消息不是要干活，而是"让 agent 记一条经验"或"闲聊"。
  // 只在真正走路由时生效(directDispatch 是用户主动进项目/子会话里发的，一律当任务)。
  if (!directDispatch) {
    if (decision.intent === 'memory' && (decision.memoryText || message)) {
      const { appendGlobalMemory, appendPreference, appendMemory } = require('./memory');
      const text = String(decision.memoryText || message).trim();
      const scope = decision.memoryScope || (decision.projectId ? 'project' : 'global');
      let file = null;
      try {
        if (scope === 'pref') file = appendPreference(text);
        else if (scope === 'project' && decision.projectId) file = appendMemory(decision.projectId, text);
        else file = appendGlobalMemory(text);
      } catch (e) { /* 存库失败不阻断 */ }
      audit('memory_saved', { source, message, scope, projectId: decision.projectId || null, text });
      stage('memory_saved', { scope, projectId: decision.projectId || null, text });
      return { decision, status: 'memory_saved', result: `已记住：${text}`, memoryScope: scope };
    }
    if (decision.intent === 'chat') {
      const reply = String(decision.chatReply || '').trim() || '收到～有需要处理的项目任务随时发我。';
      audit('chat', { source, message, reply });
      stage('chat', { reply });
      return { decision, status: 'chat', result: reply };
    }
  }

  // 新建应用（脚手架）
  if (decision.scaffoldRule) {
    if (!execute) return { decision, status: 'scaffold', reason: 'dry-run' };
    if (onConfirm) {
      const ok = await onConfirm(decision);
      if (!ok) { audit('cancelled', { source, message }); return { decision, status: 'skipped_write', reason: 'user_cancelled' }; }
    } else if (!allowWrite) {
      return { decision, status: 'skipped_write', reason: 'scaffold_needs_write' };
    }
    audit('scaffold_start', { source, message, scaffold: decision.scaffold });
    try {
      const res = await dispatch(decision, { scaffold: true, ...(model ? { model } : {}) });
      audit('scaffold_done', { source, message, scaffold: decision.scaffold, sessionId: res.sessionId });
      let file = null;
      try { file = saveResult({ message, decision, result: res.output, permissionMode: res.permissionMode, sessionId: res.sessionId }); audit('result_saved', { source, message, file }); } catch (e) { /* 落盘失败不阻断 */ }
      return { decision, status: 'executed', result: res.output, sessionId: res.sessionId, file, contextTokens: res.contextTokens, contextWindow: res.contextWindow, durationMs: res.durationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown };
    } catch (e) {
      audit('scaffold_error', { source, message, error: e.message });
      return { decision, status: 'dispatch_error', reason: e.message };
    }
  }

  // 未匹配 / 低置信度
  if (!decision.project) return { decision, status: 'no_match' };
  if (typeof decision.confidence === 'number' && decision.confidence < minConfidence) {
    return { decision, status: 'low_confidence' };
  }

  // 只路由，不执行（子节点直连无视此开关：用户在子节点主动发消息即要执行）
  if (!execute && !directDispatch) return { decision, status: 'routed_only' };

  // 写操作把关（子节点直连跳过：项目已锁定、是用户主动进去聊的，写权限由全局模式的 permissionMode 决定）
  if (decision.isWrite && !directDispatch) {
    if (onConfirm) {
      const ok = await onConfirm(decision);
      if (!ok) { audit('cancelled', { source, message }); return { decision, status: 'skipped_write', reason: 'user_cancelled' }; }
    } else if (!allowWrite) {
      // 无人值守且不允许写 → 跳过，交给人工
      return { decision, status: 'skipped_write', reason: 'write_not_allowed_unattended' };
    }
  }

  // 智能续接：路由出项目后，按项目查本对话历史会话，决定是否 --resume
  let resumeId = resumeSessionId;
  let lockedDir = lockedWorkdir;
  if (!resumeId && typeof resolveResume === 'function') {
    try {
      const prev = await resolveResume(decision.projectId);
      if (prev && prev.sessionId) { resumeId = prev.sessionId; lockedDir = prev.workdir || null; }
    } catch (e) { /* 查历史会话失败则不续接，正常新起 */ }
  }

  audit('dispatch_start', { source, message, projectId: decision.projectId, isWrite: decision.isWrite, resumed: !!resumeId });
  // 续接：复用上次锁定的工作目录(保证 --resume 的 session 对得上)，不再经调度器重新抢占
  // 否则：通过调度器抢占工作区(支持 backup 分流)；无调度器则直接用主目录
  let ws = null;
  let workdir = decision.project.path;
  if (resumeId && lockedDir) {
    workdir = lockedDir;
  } else if (scheduler) {
    stage('queued', { projectId: decision.projectId });
    ws = await scheduler.acquire(decision.project);
    workdir = ws.dir;
    if (onWorkspace) { try { onWorkspace(ws.dir, ws.isBackup); } catch (e) {} }
  }
  stage('dispatching', { projectId: decision.projectId, workdir, isBackup: ws ? ws.isBackup : false, resumed: !!resumeId });
  try {
    const res = await dispatch(decision, {
      workdir,
      onStage: stage,   // 透传给 dispatch，让准备步骤(切分支/sync/joycode)逐步上报
      resumeSessionId: resumeId,
      attachments,
      signal,
      allowMerge,
      ...(permissionMode ? { permissionMode } : {}),
      ...(model ? { model } : {}),
    });
    audit('dispatch_done', { source, message, projectId: res.projectId, workdir: res.cwd, isBackup: res.isBackup, sessionId: res.sessionId, isError: res.isError });
    let file = null;
    try {
      file = saveResult({
        message, decision, result: res.output,
        permissionMode: res.permissionMode, sessionId: res.sessionId,
        hasCodegraph: res.hasCodegraph, prepSteps: res.prepSteps,
      });
      audit('result_saved', { source, message, projectId: res.projectId, file });
    } catch (e) { /* 落盘失败不阻断 */ }
    // 解析 subAgent 输出里的 [[MEMORY: xxx]] 标记，按作用域(项目/全局/偏好)分流落库
    try {
      const marks = [...String(res.output || '').matchAll(/\[\[MEMORY:\s*([^\]]+)\]\]/g)].map((m) => m[1].trim()).filter(Boolean);
      if (marks.length) {
        const { saveMark } = require('./memory');
        for (const raw of marks) saveMark(decision.projectId, raw);
        audit('memory_appended', { source, message, projectId: decision.projectId, count: marks.length });
      }
    } catch (e) { /* 记忆追加失败不阻断 */ }
    // 解析 [[SCREENSHOT:/path.png]] 标记 → 传图床 + 建 JoySpace 文档,返回文档链接(失败降级不阻断)
    let docLink = null;
    try {
      const shots = [...String(res.output || '').matchAll(/\[\[SCREENSHOT:\s*([^\]]+)\]\]/g)].map((m) => m[1].trim()).filter(Boolean);
      if (shots.length) {
        stage('activity', { kind: 'tool', label: `归档 ${shots.length} 张截图到 JoySpace…` });
        const { archiveShots } = require('./screenshot');
        const title = String(decision.taskDescription || message).replace(/\s+/g, ' ').slice(0, 50);
        const resultText = String(res.output || '').replace(/\[\[SCREENSHOT:[^\]]+\]\]/g, '').replace(/\[\[MEMORY:[^\]]+\]\]/g, '').trim().slice(0, 2000);
        const doc = await archiveShots({ shotPaths: shots, title, resultText });
        if (doc && doc.link) { docLink = doc.link; audit('screenshot_archived', { source, message, link: docLink, count: shots.length }); }
      }
    } catch (e) { /* 截图归档失败不阻断 */ }
    // 检测 subAgent 是否抛出需要用户拍板的问题
    const questions = [...String(res.output || '').matchAll(/\[\[NEEDS_INPUT:\s*([^\]]+)\]\]/g)].map((m) => {
      const raw = m[1].trim();
      const mm = raw.match(/^(.*?)\s*\|\s*选项\s*[:：]\s*(.+)$/);
      // 选项用竖线分隔(不用逗号：选项文本本身常含中文逗号，会被误切成多个)。
      // 每个选项可用 :: 附带说明和推荐标记：label :: 说明 :: 推荐
      if (mm) {
        const options = mm[2].split('|').map((o) => o.trim()).filter(Boolean).map((o) => {
          const parts = o.split('::').map((s) => s.trim());
          const recommended = parts.slice(1).some((p) => /^(推荐|recommended)$/i.test(p));
          const desc = parts.slice(1).find((p) => p && !/^(推荐|recommended)$/i.test(p)) || '';
          return { label: parts[0], desc, recommended };
        });
        return { text: mm[1].trim(), options };
      }
      return { text: raw, options: [] };
    }).filter((q) => q.text);
    if (questions.length) {
      audit('needs_input', { source, message, projectId: res.projectId, questions });
      stage('needs_input', { projectId: res.projectId, questions, file });
      return { decision, status: 'needs_input', questions, result: res.output, sessionId: res.sessionId, permissionMode: res.permissionMode, prepSteps: res.prepSteps, hasCodegraph: res.hasCodegraph, workdir: res.cwd, isBackup: res.isBackup, file, contextTokens: res.contextTokens, contextWindow: res.contextWindow, durationMs: res.durationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, docLink };
    }
    stage('executed', { projectId: res.projectId, workdir: res.cwd, isBackup: res.isBackup, file, sessionId: res.sessionId });
    return { decision, status: 'executed', result: res.output, sessionId: res.sessionId, permissionMode: res.permissionMode, prepSteps: res.prepSteps, hasCodegraph: res.hasCodegraph, workdir: res.cwd, isBackup: res.isBackup, file, contextTokens: res.contextTokens, contextWindow: res.contextWindow, durationMs: res.durationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, docLink };
  } catch (e) {
    if (e && e.message === 'aborted') {
      audit('aborted', { source, message, projectId: decision.projectId });
      stage('aborted', { projectId: decision.projectId });
      return { decision, status: 'aborted', reason: '已被用户打断' };
    }
    audit('dispatch_error', { source, message, error: e.message });
    stage('error', { phase: 'dispatch', reason: e.message });
    // B1 失败复盘：把"什么任务因何失败"沉淀为项目记忆的坑，避免重复踩
    try {
      if (decision.projectId && e.message && !/超时|timeout|aborted/i.test(e.message)) {
        const task = String(decision.taskDescription || message).replace(/\s+/g, ' ').slice(0, 40);
        require('./memory').appendMemory(decision.projectId, `任务「${task}」曾失败：${String(e.message).slice(0, 80)}`, null, '坑');
      }
    } catch (_) { /* 复盘落库失败不阻断 */ }
    return { decision, status: 'dispatch_error', reason: e.message };
  } finally {
    if (ws) ws.release();
  }
}

module.exports = { processMessage, processChatLog };

// 处理整段聊天记录：先抽取多任务，再逐个 processMessage(串行，共用 scheduler 时会自动并发)。
// 返回 { tasks: [...抽取的任务], results: [...每个的processMessage结果] }
async function processChatLog(chatLog, opts = {}) {
  const { extractTasks } = require('./router');
  let tasks = [];
  try { tasks = await extractTasks(chatLog, { signal: opts.signal }); } catch (e) { return { tasks: [], results: [], error: e.message }; }
  if (opts.onTasks) { try { opts.onTasks(tasks); } catch (e) {} }
  const results = [];
  for (const t of tasks) {
    results.push(await processMessage(t, opts));
  }
  return { tasks, results };
}
