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
//           'skipped_write' | 'executed' | 'route_error' | 'dispatch_error'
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
  } = opts;

  // 阶段事件辅助：失败不阻断主流程
  const stage = (name, detail) => { if (onStage) { try { onStage(name, detail || {}); } catch (e) {} } };

  stage('routing', { message });
  let decision;
  try {
    decision = await route(message);
  } catch (e) {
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
      const res = await dispatch(decision, { scaffold: true });
      audit('scaffold_done', { source, message, scaffold: decision.scaffold, sessionId: res.sessionId });
      let file = null;
      try { file = saveResult({ message, decision, result: res.output, permissionMode: res.permissionMode, sessionId: res.sessionId }); audit('result_saved', { source, message, file }); } catch (e) { /* 落盘失败不阻断 */ }
      return { decision, status: 'executed', result: res.output, sessionId: res.sessionId, file };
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

  // 只路由，不执行
  if (!execute) return { decision, status: 'routed_only' };

  // 写操作把关
  if (decision.isWrite) {
    if (onConfirm) {
      const ok = await onConfirm(decision);
      if (!ok) { audit('cancelled', { source, message }); return { decision, status: 'skipped_write', reason: 'user_cancelled' }; }
    } else if (!allowWrite) {
      // 无人值守且不允许写 → 跳过，交给人工
      return { decision, status: 'skipped_write', reason: 'write_not_allowed_unattended' };
    }
  }

  audit('dispatch_start', { source, message, projectId: decision.projectId, isWrite: decision.isWrite });
  // 通过调度器抢占工作区(支持 backup 分流)；无调度器则直接用主目录
  let ws = null;
  if (scheduler) {
    stage('queued', { projectId: decision.projectId });
    ws = await scheduler.acquire(decision.project);
    if (onWorkspace) { try { onWorkspace(ws.dir, ws.isBackup); } catch (e) {} }
  }
  stage('dispatching', { projectId: decision.projectId, workdir: ws ? ws.dir : decision.project.path, isBackup: ws ? ws.isBackup : false });
  try {
    const res = await dispatch(decision, {
      ...(ws ? { workdir: ws.dir } : {}),
      onStage: stage,   // 透传给 dispatch，让准备步骤(切分支/sync/joycode)逐步上报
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
    // 解析 subAgent 输出里的 [[MEMORY: xxx]] 标记，追加到项目记忆
    try {
      const marks = [...String(res.output || '').matchAll(/\[\[MEMORY:\s*([^\]]+)\]\]/g)].map((m) => m[1].trim()).filter(Boolean);
      if (marks.length && decision.projectId) {
        const { appendMemory } = require('./memory');
        for (const note of marks) appendMemory(decision.projectId, note);
        audit('memory_appended', { source, message, projectId: decision.projectId, count: marks.length });
      }
    } catch (e) { /* 记忆追加失败不阻断 */ }
    stage('executed', { projectId: res.projectId, workdir: res.cwd, isBackup: res.isBackup, file, sessionId: res.sessionId });
    return { decision, status: 'executed', result: res.output, sessionId: res.sessionId, permissionMode: res.permissionMode, prepSteps: res.prepSteps, hasCodegraph: res.hasCodegraph, workdir: res.cwd, isBackup: res.isBackup, file };
  } catch (e) {
    audit('dispatch_error', { source, message, error: e.message });
    stage('error', { phase: 'dispatch', reason: e.message });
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
  try { tasks = await extractTasks(chatLog); } catch (e) { return { tasks: [], results: [], error: e.message }; }
  if (opts.onTasks) { try { opts.onTasks(tasks); } catch (e) {} }
  const results = [];
  for (const t of tasks) {
    results.push(await processMessage(t, opts));
  }
  return { tasks, results };
}
