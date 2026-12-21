'use strict';
const path = require('path');
const { route } = require('./router');
const { callEngine, dispatch } = require('./dispatcher');
const { waitForBuiltInBrowserMcpServer } = require('./browser-mcp-config');
const { audit } = require('./logger');
const { DEFAULT_PERMISSION_MODE, PERMISSION_MODE } = require('./permissions');
const { CONTEXT_MODE, isResumeUnavailableError, resolveContextMode } = require('./session-context');
const { gitWorktreeFingerprint } = require('./git-info');
const { TASK_TYPE } = require('./task-types');
const TASK_STAGE = Object.freeze(require('./task-stages.json'));
const { formatTaskBoardQuery, isTaskBoardQuery, isTodayTaskQuery, selectTaskBoardTasks } = require('./task-board-query');

const ROUTE_CONFIRM_CONFIDENCE = 0.7;
const REVIEW_TASK_TYPE = 'review';
const REVIEW_STATUS = Object.freeze({
  PASSED: 'passed',
  FAILED: 'failed',
  ERROR: 'error',
});
const REVIEW_RETRY_BASE_DELAY_MS = 5000;
const REVIEW_MAX_ATTEMPTS = 2;
const ORCHESTRATION_REVIEW_MAX_ROUNDS = 2;
const REVIEW_PROGRESS_STAGES = new Set(['activity', 'text', 'session', 'usage', 'warn']);
const REVIEW_BROWSER_TASK_PATTERN = /页面|界面|交互|布局|样式|前端|组件|弹窗|按钮|编辑器|预览|markdown|mermaid|diff|双栏|浏览器|网页/i;
const REVIEW_VERDICT_PATTERN = /VERDICT:\s*(PASS|FAIL|ERROR)/i;
const REVIEW_ENVIRONMENT_FAILURE_PATTERN = /(?:无法|不能|未能).{0,20}(?:调用|连接|启动|使用).{0,20}(?:msg-agent-browser|浏览器(?:工具|桥接|MCP))|(?:未暴露|未挂载).{0,20}(?:msg-agent-browser|浏览器(?:工具|桥接|MCP))|(?:msg-agent-browser|浏览器(?:工具|桥接|MCP)).{0,20}(?:不可用|未就绪|未连接|连接失败|调用失败|未暴露|未挂载)|无法访问本次改动后的版本|当前运行中的旧版本/i;

function isThrottledReviewFailure(reviewResult) {
  const reason = `${reviewResult?.reason || ''}\n${reviewResult?.result || ''}`;
  return /\b429\b|too many requests|rate[_ -]?limit|限流|并发限制|请求过多/i.test(reason);
}

function isAborted(error, signal) {
  return Boolean(signal?.aborted) || /^aborted(?:\n|$)/i.test(String(error?.message || ''));
}

async function runReviewWithRetry(reviewPrompt, opts) {
  const reviewOpts = opts.onStage
    ? {
        ...opts,
        onStage: (stage, detail) => {
          if (REVIEW_PROGRESS_STAGES.has(stage)) opts.onStage(stage, detail);
        },
      }
    : opts;
  let reviewResult = null;
  let reviewError = null;
  for (let attempt = 1; attempt <= REVIEW_MAX_ATTEMPTS; attempt += 1) {
    try {
      reviewResult = await processMessage(reviewPrompt, reviewOpts);
      reviewError = null;
    } catch (error) {
      if (isAborted(error, opts.signal)) throw error;
      reviewResult = null;
      reviewError = error;
    }
    if (reviewResult?.status === 'aborted' || opts.signal?.aborted) throw new Error('aborted');

    const hasVerdict = reviewResult?.status === 'executed'
      && REVIEW_VERDICT_PATTERN.test(String(reviewResult.result || ''));
    const verdict = hasVerdict ? parseVerdict(reviewResult.result) : null;
    if (verdict) return { reviewResult, verdict, error: null };
    if (attempt >= REVIEW_MAX_ATTEMPTS) break;

    if (opts.onStage) {
      try {
        opts.onStage('warn', { text: '验收未返回明确结果，正在重新发起验收（2/2）' });
      } catch (_) {}
    }
    if (isThrottledReviewFailure(reviewResult)) await wait(REVIEW_RETRY_BASE_DELAY_MS, opts.signal);
  }
  return { reviewResult, verdict: null, error: reviewError };
}

function normalizeReviewResult(reviewRun) {
  if (reviewRun?.verdict) {
    const note = reviewRun.verdict.note || reviewRun.verdict.raw || '';
    const status = !reviewRun.verdict.pass && REVIEW_ENVIRONMENT_FAILURE_PATTERN.test(note)
      ? REVIEW_STATUS.ERROR
      : (reviewRun.verdict.status
        || (reviewRun.verdict.pass ? REVIEW_STATUS.PASSED : REVIEW_STATUS.FAILED));
    return {
      status,
      passed: status === REVIEW_STATUS.PASSED,
      note,
    };
  }
  const reason = reviewRun?.error?.message
    || reviewRun?.reviewResult?.reason
    || 'reviewer 未给出明确验收结论';
  return {
    status: REVIEW_STATUS.ERROR,
    passed: false,
    note: `验收操作失败：${reason}`,
  };
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new Error('aborted'));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function resolveReviewModel(engine, currentModel) {
  if (String(engine || 'claude').toLowerCase() !== 'claude') return currentModel;
  return process.env.MSG_AGENT_REVIEW_MODEL || 'haiku';
}

// 兜底闲聊:路由没匹配到任何项目时,使用当前会话引擎生成一句自然回复。
// 用 plan 模式(只读、无工具、无 MCP),超时 60s。失败时返回空串,由上层给托底文案。
async function chatFallback(message, decision, opts = {}) {
  const hint = (decision && decision.reason) ? `\n(路由分析: ${decision.reason})` : '';
  const prompt = `你是一个消息助理。用户发了下面这条消息,但当前没找到匹配的项目/任务。
请用一句自然、简短的中文回复用户,礼貌回应或引导他补充信息(比如说"想让我在哪个项目上做什么")。
不要说"我不知道",不要长篇大论,不要列步骤,不要输出 JSON,直接给一句话。${hint}

【用户消息】
${message}`;
  try {
    const { result } = await callEngine(opts.engine, prompt, {
      model: opts.model || null,
      effort: opts.effort || null,
      jsonOutput: true,
      permissionMode: 'plan',
      timeoutMs: 60000,
      signal: opts.signal || null,
    });
    return String(result || '').trim();
  } catch (e) {
    return '';
  }
}

// 消息看起来是否"要干活"(而非纯寒暄):含链接/本地路径/读取类关键词 → 无匹配项目时走通用 subAgent
function looksLikeWork(msg) {
  const t = String(msg || '');
  if (/https?:\/\//i.test(t)) return true;                          // 网页/JoySpace 链接
  if (/(^|\s)[~/.][\w./-]*\.(md|txt|js|ts|jsx|tsx|vue|json|py|java|go|css|html|log|csv|pdf)\b/i.test(t)) return true; // 本地文件路径
  if (/读取|读一下|读下|看下|看一下|分析|文档|链接|文件|内容|总结|查一下|帮我查/.test(t)) return true;       // 读取/查询类意图
  return false;
}

// 从 subAgent 输出解析待拍板问题 → [{text, options:[{label,desc,recommended}]}]
function extractQuestions(output) {
  const text = String(output || '');
  const markedQuestions = [...text.matchAll(/\[\[NEEDS_INPUT:\s*([^\]]+)\]\]/g)].map((m) => {
    const raw = m[1].trim();
    const mm = raw.match(/^(.*?)\s*\|\s*选项\s*[:：]\s*(.+)$/);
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
  if (markedQuestions.length) return markedQuestions;

  const lines = text.split(/\r?\n/);
  const colonOptionPattern = /^\s*(?:[-*•]\s*)?(?:\*\*)?([A-Z])\s*(?:[（(]\s*(推荐|recommended)\s*[)）])?(?:\*\*)?\s*[:：]\s*(.+?)\s*$/i;
  const titledOptionPattern = /^\s*(?:[-*•]\s*)?([A-Z])[.、)]\s*(.+?)\s*$/i;
  const parseOption = (line) => {
    const colonMatch = line.match(colonOptionPattern);
    if (colonMatch) {
      return {
        code: colonMatch[1].toUpperCase(),
        label: colonMatch[1].toUpperCase(),
        desc: colonMatch[3].trim(),
        recommended: Boolean(colonMatch[2]),
      };
    }
    const titledMatch = line.match(titledOptionPattern);
    if (!titledMatch) return null;
    const code = titledMatch[1].toUpperCase();
    const content = titledMatch[2].replace(/\*\*/g, '').trim();
    const separator = content.search(/[:：]/);
    const rawTitle = separator >= 0 ? content.slice(0, separator).trim() : content;
    const desc = separator >= 0 ? content.slice(separator + 1).trim() : '';
    const recommended = /[（(]\s*(?:推荐|recommended)\s*[)）]/i.test(rawTitle);
    const title = rawTitle.replace(/[（(]\s*(?:推荐|recommended)\s*[)）]/ig, '').trim();
    return { code, label: `${code}. ${title}`, desc, recommended };
  };
  for (let start = 0; start < lines.length; start += 1) {
    if (!parseOption(lines[start])) continue;
    const options = [];
    let end = start;
    while (end < lines.length) {
      const option = parseOption(lines[end]);
      if (!option) break;
      options.push(option);
      end += 1;
    }
    const sequential = options.every((option, index) => option.code.charCodeAt(0) === 65 + index);
    if (options.length < 2 || !sequential) continue;
    const prefix = lines.slice(0, start).join('\n').trim();
    const prompt = prefix.match(/(请(?:选择|确认|拍板)[^。！？.!?\n，,：:*_`]*?)(?:[。！？.!?：:]*)?(?:\*\*|__)?\s*$/);
    const promptLine = [...lines.slice(0, start)].reverse().find((line) => line.trim())?.trim().replace(/[:：]\s*$/, '') || '';
    const hasDecisionCue = /请.*(?:选择|确认|拍板|回复)|(?:需要|等待).*(?:选择|确认|拍板|回复)|暂停.*?避免覆盖/.test(promptLine);
    if (prompt || hasDecisionCue) {
      return [{
        text: prompt ? prompt[1].trim() : promptLine,
        options: options.map(({ code, ...option }) => option),
      }];
    }
  }
  return [];
}

async function dispatchWithRecovery(decision, dispatchOptions, stage) {
  const { recoveryContext = '', ...initialOptions } = dispatchOptions;
  const runDispatch = async (options) => {
    const result = await dispatch(decision, options);
    if (result && !result.isError && !String(result.output ?? result.result ?? '').trim()) {
      throw new Error('Agent 未返回执行结果，请检查模型服务后重试');
    }
    if (!result || !result.isError) return result;
    const error = new Error(String(result.output || result.result || result.reason || 'Agent 执行失败'));
    if (result.sessionId) error.sessionId = result.sessionId;
    throw error;
  };
  const recover = () => {
    if (stage) {
      stage('context', {
        mode: CONTEXT_MODE.REHYDRATE,
        reason: 'resume_unavailable',
        previousSessionId: initialOptions.resumeSessionId,
      });
    }
    return runDispatch({
      ...initialOptions,
      resumeSessionId: null,
      lockedWorkdir: null,
      sessionContext: null,
      contextMode: CONTEXT_MODE.REHYDRATE,
      contextReason: 'resume_unavailable',
      conversationContext: recoveryContext || initialOptions.conversationContext || '',
    });
  };
  try {
    return await runDispatch(initialOptions);
  } catch (error) {
    if (!initialOptions.resumeSessionId || !isResumeUnavailableError(error)) throw error;
    return recover();
  }
}

// 处理一条消息的核心流程：路由 → (可选)执行 → 返回结果。
// 不做任何终端交互(确认/打印)，返回结构化结果，供 CLI 和 watch 复用。
// opts:
//   execute   - 是否真正拉起 subAgent（false=只路由）
//   allowWrite- 是否允许执行写操作（watch 无人值守时可设 false，只自动跑只读）
//   onConfirm - async(decision)=>bool，写操作确认回调（CLI 传入交互确认；不传则按 allowWrite 决定）
//   source    - 来源标记(如 'cli' | 'inbox')，写进审计日志
//   minConfidence - 低于此置信度不执行，默认 0.7
// 返回: { decision, status, result?, file?, reason? }
//   status: 'routed_only' | 'chat' | 'memory_saved' | 'low_confidence' | 'scaffold' |
//           'skipped_write' | 'executed' | 'needs_input' | 'aborted' | 'route_error' | 'dispatch_error'
//   ↑ 无匹配项目时会兜底走 'chat'(现场调 claude 出一句自然回复),不再返回 'no_match'
async function processMessage(message, opts = {}) {
  const {
    execute = false,
    allowWrite = true,
    onConfirm = null,
    source = 'cli',
    minConfidence = ROUTE_CONFIRM_CONFIDENCE,
    scheduler = null,   // 并发调度器；提供则通过它抢占工作区(支持 backup 分流)
    onWorkspace = null, // 回调(dir, isBackup)：拿到工作区时通知调用方(用于日志)
    onStage = null,     // 回调(stage, detail)：分阶段进度事件(routing/routed/queued/preparing/dispatching/executed/...)
    resumeSessionId = null, // 智能续接：有则让 subAgent --resume 上次会话
    lockedWorkdir = null,
    fixedWorkdir = null,    // 用户主动选择项目时锁定的实际目录；后续路由、重试和恢复均不得切换
    resolveResume = null,   // async(projectId)=>{sessionId,workdir}|null：路由后按项目查历史会话决定是否续接
    attachments = [],       // 随消息的附件 [{name,path,size}]，传给 subAgent
    conversationContext = '',  // 无法续接 session 时的最近对话文本兜底
    forceConversationContext = false,
    recoveryContext = '',
    taskContext = '',
    contextMode = null,
    contextReason = null,
    sessionContext = null,
    permissionMode = DEFAULT_PERMISSION_MODE,
    allowMerge = false,     // 用户确认的合并任务：放行 checkout/merge/push
    autoReview = false,
    signal = null,          // AbortSignal：打断当前任务
    directDispatch = null,  // {project, projectId, taskType, isWrite}：跳过路由直连 subAgent(子节点续接用)
    model = null,           // 指定模型(opus/sonnet/haiku)，透传给 subAgent
    effort = null,          // 指定推理强度，透传给 subAgent
    multiAgentMode = null,  // Codex 原生多智能体模式；ultra=主动委派子智能体
    engine = null,          // 指定执行引擎(claude/codex)，透传给 subAgent；空=dispatcher 默认 claude
    forceMainWorkspace = false, // 用户显式指定用主目录：调度器只认 project.path，忽略 backup 分流
    forceBackupWorkspace = false, // 用户显式指定用 backup 副本：调度器只认 backup，忽略主目录(未配置则降级主目录)
    forceComputerUse = false, // 用户通过 /computer 显式要求操作桌面应用，跳过关键词判断直接挂电脑操作 MCP
    ensureBuiltInBrowser = null,
    loadTaskBoard = null,
    taskBoardQueryMessage = null,
    forceTaskBoardQuery = false,
    routeDecision = null,
    mcpServers = null,
    dispatchedConversations = null, // 全局助理已派发会话快照：注入提示词，让来源会话无需用户报 ID 即可继续原会话
    onSteerReady = null,
  } = opts;

  // 阶段事件辅助：失败不阻断主流程
  let sawFileChange = false;
  const changedPaths = new Set();
  const stage = (name, detail) => {
    if (name === 'activity' && detail?.kind === 'file_change') {
      sawFileChange = true;
      for (const file of detail.files || []) if (file.path) changedPaths.add(file.path);
    }
    if (onStage) { try { onStage(name, detail || {}); } catch (e) {} }
  };

  const taskBoardMessage = taskBoardQueryMessage || message;
  if (typeof loadTaskBoard === 'function' && (
    forceTaskBoardQuery || (!routeDecision && (isTaskBoardQuery(taskBoardMessage) || isTodayTaskQuery(taskBoardMessage)))
  )) {
    const decision = {
      projectId: null,
      project: null,
      intent: 'task_board',
      taskType: 'query',
      isWrite: false,
      confidence: 1,
      taskDescription: taskBoardMessage,
      originalRequest: taskBoardMessage,
    };
    stage('activity', { kind: 'tool', label: '正在读取任务看板…', transient: true });
    try {
      const boardData = await loadTaskBoard();
      const selection = selectTaskBoardTasks(boardData, taskBoardMessage);
      const result = formatTaskBoardQuery(boardData, taskBoardMessage);
      audit('task_board_query', {
        source,
        message,
        count: Array.isArray(boardData?.tasks) ? boardData.tasks.length : 0,
      });
      stage('chat', { reply: result });
      return {
        decision,
        status: 'chat',
        result,
        assistantData: {
          taskIds: selection.matches.map(({ task }) => String(task.id)),
          period: selection.period,
        },
      };
    } catch (error) {
      const result = `无法读取任务看板：${error.message}`;
      audit('task_board_query_error', { source, message, error: error.message });
      stage('chat', { reply: result });
      return { decision, status: 'chat', result };
    }
  }

  let decision;
  if (directDispatch) {
    // 子节点直连：跳过路由，用给定项目直接进 dispatch
    decision = {
      ...directDispatch,
      projectId: directDispatch.projectId,
      project: directDispatch.project,
      taskType: directDispatch.taskType || 'chat',
      isWrite: !!directDispatch.isWrite,
      confidence: 1,
      taskDescription: directDispatch.taskDescription || message,
      _direct: true,
    };
    if (decision.project?.discussionOnly) {
      decision.isWrite = false;
      decision.reviewOnChanges = false;
    }
    stage('routed', { projectId: decision.projectId, taskType: decision.taskType, isWrite: decision.isWrite, confidence: 1, taskDescription: message, direct: true });
  } else if (routeDecision) {
    decision = routeDecision;
  } else {
    stage('routing', { message });
    try {
      decision = await route(message, { signal, engine, model, effort });
    } catch (e) {
      // 路由阶段被打断(esc/停止)：当前引擎收到 signal 后停止并 reject 'aborted'
      if (isAborted(e, signal)) {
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
  decision.originalRequest = message;

  // 元指令分流：这条消息不是要干活，而是"让 agent 记一条经验"或"闲聊"。
  // 只在真正走路由时生效(directDispatch 是用户主动进项目/子会话里发的，一律当任务)。
  if (!directDispatch) {
    if (decision.intent === 'memory' && (decision.memoryText || message)) {
      const memory = require('./memory');
      const text = String(decision.memoryText || message).trim();
      const scope = decision.memoryScope || (decision.projectId ? 'project' : 'global');
      if (scope === 'project') {
        const cwd = fixedWorkdir || lockedWorkdir || decision.project?.path;
        const scopes = memory.relevantRepositoryScopes(memory.repositoryMemoryScopes(decision.project, cwd, [opts.memoryFile]), opts.memoryRequest || message);
        if (scopes.length !== 1) {
          const questions = [{ text: '这条记忆属于哪个仓库？', options: scopes.map(({ name }) => ({ label: name })) }];
          stage('needs_input', { projectId: decision.projectId, questions });
          return { decision, status: 'needs_input', questions, result: '尚未保存：请指定一个具体仓库。' };
        }
        memory.appendMemory(scopes[0].id, text);
      } else if (scope === 'pref') memory.appendPreference(text);
      else memory.appendGlobalMemory(text);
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
      const res = await dispatch(decision, { scaffold: true, permissionMode, mcpServers, dispatchedConversations, signal, onStage: stage, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(multiAgentMode ? { multiAgentMode } : {}), ...(engine ? { engine } : {}) });
      audit('scaffold_done', { source, message, scaffold: decision.scaffold, sessionId: res.sessionId });
      return { decision, status: 'executed', result: res.output, sessionId: res.sessionId, contextTokens: res.contextTokens, contextWindow: res.contextWindow, durationMs: res.durationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, contextState: res.contextState };
    } catch (e) {
      audit('scaffold_error', { source, message, error: e.message });
      return { decision, status: 'dispatch_error', reason: e.message };
    }
  }

  // 未匹配任何项目:分两档。
  // (directDispatch 场景已在上面走掉,这里只处理"确实没匹配到任何已有项目")
  if (!decision.project) {
    // 纯寒暄(intent=chat 且不像要干活)→ 一句话轻回复,不拉 subAgent
    if (decision.intent === 'chat' && !looksLikeWork(message)) {
      const reply = await chatFallback(message, decision, { signal, engine, model, effort }).catch(() => '');
      const finalReply = reply || '我暂时没找到对应的项目,你可以再补一点上下文,或直接说想让我干什么。';
      audit('chat', { source, message, reply: finalReply, fallback: 'no_match' });
      stage('chat', { reply: finalReply });
      return { decision, status: 'chat', result: finalReply };
    }
    // 看似要干活但无匹配项目 → 通用会话:在通用工作区拉带工具的 subAgent(读文件/链接/JoySpace,权限跟随全局)
    if (!execute && !directDispatch) return { decision, status: 'routed_only' };
    const { ensureDir, dataPath } = require('./paths');
    const wd = ensureDir(dataPath('workspace'));
    const pseudo = {
      project: { id: '__general__', path: wd }, projectId: '__general__',
      taskType: 'query', isWrite: !!allowWrite, taskDescription: message, originalRequest: message, _general: true,
    };
    let generalResumeId = resumeSessionId;
    let generalSessionContext = sessionContext;
    let generalContextMode = contextMode;
    let previousGeneralSessionId = resumeSessionId;
    if (!generalResumeId && typeof resolveResume === 'function') {
      try {
        const previous = await resolveResume('__general__');
        previousGeneralSessionId = previous && (previous.previousSessionId || previous.sessionId);
        if (previous && previous.sessionId) generalResumeId = previous.sessionId;
        if (previous && previous.contextState) generalSessionContext = previous.contextState;
        if (previous && previous.contextMode) generalContextMode = previous.contextMode;
      } catch (e) { /* 查历史会话失败则新建 */ }
    }
    generalContextMode = generalContextMode || resolveContextMode({
      resumeSessionId: generalResumeId,
      previousSessionId: previousGeneralSessionId,
    });
    stage('dispatching', { projectId: '__general__', workdir: wd, general: true });
    try {
      const res = await dispatchWithRecovery(pseudo, {
        workdir: wd, onStage: stage, signal, ensureBuiltInBrowser, ...(mcpServers ? { mcpServers } : {}), dispatchedConversations, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(engine ? { engine } : {}),
        resumeSessionId: generalResumeId,
        conversationContext: generalContextMode === CONTEXT_MODE.REHYDRATE
          ? (recoveryContext || conversationContext)
          : (generalResumeId && !forceConversationContext ? '' : conversationContext),
        recoveryContext: recoveryContext || conversationContext,
        taskContext,
        contextMode: generalContextMode,
        contextReason,
        sessionContext: generalSessionContext,
        // joyspace 是否挂载交给 dispatcher 按消息内容(是否含 joyspace 链接/读写文档意图)判断;
        // 通用会话额外放行 WebFetch(读普通网页链接常用)。
        extraReadonlyTools: ['WebFetch'],
        forceComputerUse,
        ...(permissionMode ? { permissionMode } : {}),
      }, stage);
      const questions = extractQuestions(res.output);
      if (questions.length) {
        stage('needs_input', { projectId: '__general__', questions });
        return { decision: pseudo, status: 'needs_input', questions, result: res.output, sessionId: res.sessionId, durationMs: res.durationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, contextState: res.contextState, contextMode: res.contextMode };
      }
      stage('executed', { projectId: '__general__', workdir: wd, sessionId: res.sessionId });
      return { decision: pseudo, status: 'executed', result: res.output, sessionId: res.sessionId, durationMs: res.durationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, contextState: res.contextState, contextMode: res.contextMode };
    } catch (e) {
      if (e && e.message === 'aborted') { stage('aborted', {}); return { decision: pseudo, status: 'aborted', reason: '已被用户打断' }; }
      audit('dispatch_error', { source, message, error: e.message, general: true });
      stage('error', { phase: 'dispatch', reason: e.message });
      return { decision: pseudo, status: 'dispatch_error', reason: e.message };
    }
  }
  if (typeof decision.confidence === 'number' && decision.confidence < minConfidence) {
    return { decision, status: 'low_confidence', reason: '路由置信度较低，请确认目标项目后再执行' };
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
  let previousSessionId = resumeSessionId;
  let effectiveSessionContext = sessionContext;
  let effectiveContextMode = contextMode;
  let effectiveContextReason = contextReason;
  if (!resumeId && typeof resolveResume === 'function') {
    try {
      const prev = await resolveResume(decision.projectId);
      previousSessionId = prev && (prev.previousSessionId || prev.sessionId);
      if (prev && prev.sessionId) { resumeId = prev.sessionId; lockedDir = prev.workdir || null; }
      if (prev && prev.contextState) effectiveSessionContext = prev.contextState;
      if (prev && prev.contextMode) effectiveContextMode = prev.contextMode;
      if (prev && prev.contextReason) effectiveContextReason = prev.contextReason;
    } catch (e) { /* 查历史会话失败则不续接，正常新起 */ }
  }
  effectiveContextMode = effectiveContextMode || resolveContextMode({ resumeSessionId: resumeId, previousSessionId });

  audit('dispatch_start', { source, message, projectId: decision.projectId, isWrite: decision.isWrite, resumed: !!resumeId });
  // 续接：复用上次锁定的工作目录(保证 --resume 的 session 对得上)，不再经调度器重新抢占
  // 否则：通过调度器抢占工作区(支持 backup 分流)；无调度器则直接用主目录
  // 用户显式指定用主目录/backup 时：若上次锁定在另一侧目录，放弃续接、改抢指定侧(会新起 session，符合用户意图)。
  const mainDir = decision.project.path;
  const requirementWorkdir = decision.project.requirement && !decision.project.discussionOnly && path.resolve(mainDir);
  const normalizedFixedWorkdir = fixedWorkdir ? path.resolve(fixedWorkdir) : requirementWorkdir || null;
  const overrideToFixed = normalizedFixedWorkdir && resumeId
    && (lockedDir ? path.resolve(lockedDir) !== normalizedFixedWorkdir : requirementWorkdir);
  const overrideToMain = forceMainWorkspace && resumeId && lockedDir && lockedDir !== mainDir;
  const overrideToBackup = forceBackupWorkspace && resumeId && lockedDir && lockedDir === mainDir;
  if (overrideToFixed || overrideToMain || overrideToBackup) {
    previousSessionId = resumeId;
    resumeId = null;
    lockedDir = null;
    effectiveSessionContext = null;
    effectiveContextMode = CONTEXT_MODE.REHYDRATE;
    effectiveContextReason = 'workspace_changed';
  }
  let ws = null;
  const workspaceLease = opts.workspaceLease;
  let workdir = normalizedFixedWorkdir || mainDir;
  const memoryScopes = () => require('./memory').repositoryMemoryScopes(decision.project, workdir,
    changedPaths.size ? [...changedPaths] : [opts.memoryFile]);
  try {
    if (signal?.aborted) throw new Error('aborted');
    if (requirementWorkdir && (normalizedFixedWorkdir !== requirementWorkdir || !scheduler)) {
      throw new Error('需求任务必须使用已绑定的工作区和调度器');
    }
    if (requirementWorkdir && workspaceLease) {
      if (path.resolve(workspaceLease.dir) !== requirementWorkdir) throw new Error('需求工作区锁与绑定不一致');
    } else if (resumeId && lockedDir && !normalizedFixedWorkdir && !scheduler) {
      workdir = lockedDir;
    } else if (scheduler) {
      stage('queued', { projectId: decision.projectId });
      ws = await scheduler.acquire(decision.project, {
        forceMain: forceMainWorkspace,
        forceBackup: forceBackupWorkspace,
        exactDir: normalizedFixedWorkdir || (resumeId && lockedDir) || null,
        engine,
        signal,
      });
      if (signal?.aborted) throw new Error('aborted');
      workdir = ws.dir;
      // 进度里说明落在哪个目录、为什么
      if (normalizedFixedWorkdir) {
        stage('preparing', { step: requirementWorkdir ? '使用需求绑定的工作目录' : '按会话锁定的项目目录执行，不允许自动切换目录' });
      } else if (forceBackupWorkspace) {
        if (ws.isBackup) stage('preparing', { step: '按你的指定使用 backup 副本目录执行' });
        else stage('preparing', { step: '未配置可用的 backup 副本，已降级使用主目录执行' });
      } else if (ws.isBackup) {
        // 落在 backup 副本(主目录不干净或被占用)时，进度里说明为什么不在主目录
        stage('preparing', { step: '主目录有未提交改动或正被占用，已切换到 backup 副本目录执行' });
      } else if (forceMainWorkspace) {
        stage('preparing', { step: '按你的指定使用主目录执行(未分流 backup)' });
      }
      if (onWorkspace) { try { onWorkspace(ws.dir, ws.isBackup); } catch (e) {} }
    }
    if (signal?.aborted) throw new Error('aborted');
    stage('dispatching', { projectId: decision.projectId, workdir, isBackup: ws ? ws.isBackup : false, resumed: !!resumeId });
    const worktreeBefore = decision.reviewOnChanges ? await gitWorktreeFingerprint(workdir) : null;
    if (signal?.aborted) throw new Error('aborted');
    let res = await dispatchWithRecovery(decision, {
      workdir,
      memoryRequest: opts.memoryRequest,
      memoryFile: opts.memoryFile,
      onStage: stage,   // 透传给 dispatch，让准备步骤(切分支/sync/joycode)逐步上报
      resumeSessionId: resumeId,
      attachments,
      conversationContext: effectiveContextMode === CONTEXT_MODE.REHYDRATE
        ? (recoveryContext || conversationContext)
        : ((!resumeId || forceConversationContext) ? conversationContext : ''),
      recoveryContext: recoveryContext || conversationContext,
      taskContext,
      contextMode: effectiveContextMode,
      contextReason: effectiveContextReason,
      sessionContext: effectiveSessionContext,
      signal,
      allowMerge,
      ensureBuiltInBrowser,
      forceComputerUse,
      ...(mcpServers ? { mcpServers } : {}),
      dispatchedConversations,
      onSteerReady,
      ...(permissionMode ? { permissionMode } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(multiAgentMode ? { multiAgentMode } : {}),
      ...(engine ? { engine } : {}),
    }, stage);
    audit('dispatch_done', { source, message, projectId: res.projectId, workdir: res.cwd, isBackup: res.isBackup, sessionId: res.sessionId, isError: res.isError, tokensUsed: res.tokensUsed || 0, tokenBreakdown: res.tokenBreakdown || null, usageTracked: true });
    if (ws && !requirementWorkdir) {
      ws.release();
      ws = null;
    }

  let review = null;
  let reviewDurationMs = 0;
  let originalResult = null;
  let repairResult = null;
  const reviewEnabled = typeof autoReview === 'function' ? autoReview() : autoReview;
  const shouldReview = reviewEnabled && decision.isWrite && !res.isError && !extractQuestions(res.output).length
    && (decision.reviewOnChanges
      ? sawFileChange || (worktreeBefore !== null && await gitWorktreeFingerprint(workdir) !== worktreeBefore)
      : (decision.taskType === TASK_TYPE.CODE || decision.taskType === TASK_TYPE.CHAT));
  if (shouldReview) {
      const reviewStartedAt = Date.now();
      stage(TASK_STAGE.REVIEWING, { projectId: decision.projectId, startedAt: reviewStartedAt });
      let reviewRun;
      try {
        reviewRun = await runLightReview({
          message,
          taskDescription: decision.taskDescription,
          result: res.output,
          project: decision.project,
          projectId: decision.projectId,
          scheduler,
          workspaceLease: workspaceLease || ws,
          signal,
          model,
          effort,
          multiAgentMode,
          engine,
          source: 'review',
          ensureBuiltInBrowser,
          onStage: stage,
          autoFix: true,
          allowWrite,
          permissionMode,
          mcpServers,
          resumeSessionId: res.sessionId,
          lockedWorkdir: res.cwd,
          fixedWorkdir: normalizedFixedWorkdir || res.cwd,
          sessionContext: res.contextState,
          taskContext,
        });
      } catch (reviewError) {
        const aborted = isAborted(reviewError, signal);
        reviewRun = aborted
          ? {
              status: REVIEW_STATUS.ERROR,
              passed: false,
              note: '验收已由用户停止，可重新执行轻量验收',
              aborted: true,
            }
          : {
              status: REVIEW_STATUS.ERROR,
              passed: false,
              note: `验收操作失败：${reviewError.message}`,
            };
      }
    const { repair, ...reviewResult } = reviewRun;
    if (repair?.status === 'executed' || repair?.status === 'needs_input') {
      originalResult = res.output;
      repairResult = repair.result || res.output;
      res = {
        ...res,
        output: repairResult,
          sessionId: repair.sessionId || res.sessionId,
          cwd: repair.workdir || res.cwd,
          contextTokens: repair.contextTokens || res.contextTokens,
          contextWindow: repair.contextWindow || res.contextWindow,
          durationMs: (res.durationMs || 0) + (repair.durationMs || 0),
          tokensUsed: (res.tokensUsed || 0) + (repair.tokensUsed || 0),
          tokenBreakdown: repair.tokenBreakdown || res.tokenBreakdown,
          contextState: repair.contextState || res.contextState,
          contextMode: repair.contextMode || res.contextMode,
        };
      }
      reviewDurationMs = Date.now() - reviewStartedAt;
      review = { ...reviewResult, durationMs: reviewDurationMs };
      audit('review_done', { source, message, projectId: decision.projectId, status: review.status, passed: review.passed, note: review.note });
      stage(TASK_STAGE.REVIEWED, { projectId: decision.projectId, status: review.status, passed: review.passed, note: review.note, durationMs: reviewDurationMs, ...(review.aborted ? { aborted: true } : {}) });
    }
    // 解析 subAgent 输出里的 [[MEMORY: xxx]] 标记，按作用域(项目/全局/偏好)分流落库
    try {
      const marks = [...String(res.output || '').matchAll(/\[\[MEMORY:\s*([^\]]+)\]\]/g)].map((m) => m[1].trim()).filter(Boolean);
      if (marks.length) {
        const memory = require('./memory');
        const scopes = memoryScopes();
        const saved = marks.filter((raw) => memory.saveRepositoryMark(decision.project, raw, undefined, scopes));
        audit('memory_appended', { source, message, projectId: decision.projectId, count: saved.length });
      }
    } catch (e) { /* 记忆追加失败不阻断 */ }
    // 检测 subAgent 是否抛出需要用户拍板的问题
    const questions = extractQuestions(res.output);
    if (questions.length) {
      audit('needs_input', { source, message, projectId: res.projectId, questions });
      stage('needs_input', { projectId: res.projectId, questions });
      return { decision, status: 'needs_input', questions, result: res.output, originalResult, repairResult, sessionId: res.sessionId, permissionMode: res.permissionMode, prepSteps: res.prepSteps, hasCodegraph: res.hasCodegraph, workdir: res.cwd, isBackup: res.isBackup, contextTokens: res.contextTokens, contextWindow: res.contextWindow, durationMs: (res.durationMs || 0) + reviewDurationMs, reviewDurationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, contextState: res.contextState, contextMode: res.contextMode, review };
    }
    stage('executed', { projectId: res.projectId, workdir: res.cwd, isBackup: res.isBackup, sessionId: res.sessionId });
    return { decision, status: 'executed', result: res.output, originalResult, repairResult, sessionId: res.sessionId, permissionMode: res.permissionMode, prepSteps: res.prepSteps, hasCodegraph: res.hasCodegraph, workdir: res.cwd, isBackup: res.isBackup, contextTokens: res.contextTokens, contextWindow: res.contextWindow, durationMs: (res.durationMs || 0) + reviewDurationMs, reviewDurationMs, tokensUsed: res.tokensUsed, tokenBreakdown: res.tokenBreakdown, contextState: res.contextState, contextMode: res.contextMode, review };
  } catch (e) {
    if (isAborted(e, signal)) {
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
        const memory = require('./memory');
        const note = `任务「${task}」曾失败：${String(e.message).slice(0, 80)}`;
        const scopes = memoryScopes();
        if (!decision.project?.requirement && scopes.length === 1) memory.appendMemory(scopes[0].id, note, null, '坑');
      }
    } catch (_) { /* 复盘落库失败不阻断 */ }
    return { decision, status: 'dispatch_error', reason: e.message };
  } finally {
    if (ws) ws.release();
  }
}

async function withRequirementWorkspace(project, options, run) {
  if (!project?.requirement || options.workspaceLease) return run(options);
  const { scheduler, signal, fixedWorkdir, onStage } = options;
  if (!scheduler || (fixedWorkdir && path.resolve(fixedWorkdir) !== path.resolve(project.path))) {
    throw new Error('需求任务必须使用已绑定的工作区和调度器');
  }
  onStage?.('queued', { projectId: project.id });
  const workspaceLease = await scheduler.acquire(project, { exactDir: project.path, engine: options.engine, signal });
  try {
    return await run({ ...options, workspaceLease });
  } finally {
    workspaceLease.release();
  }
}

function runLightReview(options) {
  return withRequirementWorkspace(options.project, options, runLightReviewInner);
}

async function runLightReviewInner({
  message,
  taskDescription,
  result,
  project,
  projectId,
  scheduler,
  workspaceLease,
  signal,
  model,
  effort,
  multiAgentMode,
  engine,
  source = 'manual-review',
  ensureBuiltInBrowser,
  onStage,
  autoFix = false,
  autoFixRounds = 1,
  previousReview = null,
  allowWrite = true,
  permissionMode = DEFAULT_PERMISSION_MODE,
  resumeSessionId = null,
  mcpServers = null,
  previousSessionId = resumeSessionId,
  lockedWorkdir = null,
  sessionContext = null,
  taskContext = '',
  fixedWorkdir = null,
}) {
  const title = taskDescription || message;
  const reviewWorkdir = fixedWorkdir || lockedWorkdir || null;
  const reviewTask = {
    title,
    description: message,
    requirements: [],
    acceptance: [],
    isWrite: false,
  };
  const needsBrowserReview = REVIEW_BROWSER_TASK_PATTERN.test(`${title || ''}\n${message || ''}`);
  const reviewOnce = async (candidateResult) => {
    let browserMcp = null;
    if (needsBrowserReview) {
      try {
        browserMcp = await waitForBuiltInBrowserMcpServer({ allowInactive: true });
      } catch (error) {
        onStage?.('warn', { text: `内置浏览器验收工具准备失败：${error.message}` });
      }
      if (!browserMcp) {
        onStage?.('warn', { text: '内置浏览器验收工具尚未就绪' });
      }
    }
    return normalizeReviewResult(await runReviewWithRetry(
      renderReviewSpec(reviewTask, '', summarizeResult(candidateResult)),
      {
        execute: true,
        allowWrite: false,
        autoReview: false,
        permissionMode: PERMISSION_MODE.READ_ONLY,
        directDispatch: {
          project,
          projectId,
          taskType: REVIEW_TASK_TYPE,
          taskDescription: `验收：${title}`,
          isWrite: false,
          confidence: 1,
        },
        scheduler,
        workspaceLease,
        fixedWorkdir: reviewWorkdir,
        signal,
        model: resolveReviewModel(engine, model),
        effort,
        engine,
        source,
        ensureBuiltInBrowser,
        ...(browserMcp ? { mcpServers: { 'msg-agent-browser': browserMcp } } : {}),
        onStage,
      },
    ));
  };

  const initialReview = previousReview || await reviewOnce(result);
  if (!autoFix || initialReview.status !== REVIEW_STATUS.FAILED) return initialReview;

  if (onStage) {
    try {
      onStage(TASK_STAGE.REVIEW_FIXING, { text: '验收未通过，正在自动修复' });
    } catch (_) {}
  }
  const repairPrompt = `请根据以下轻量 review 验收结果复核“${title}”，自行判断并直接修复问题，然后完成必要验证。\n\n原始任务：${message}\n\n验收结果：${initialReview.note || '验收未通过'}`;
  const repair = await processMessage(repairPrompt, {
    execute: true,
    allowWrite,
    autoReview: false,
    permissionMode,
    mcpServers,
    directDispatch: {
      project,
      projectId,
      taskType: 'code',
      taskDescription: `修复验收问题：${title}`,
      isWrite: true,
      confidence: 1,
    },
    scheduler,
    workspaceLease,
    fixedWorkdir: reviewWorkdir,
    signal,
    model,
    effort,
    multiAgentMode,
    engine,
    source: `${source}-fix`,
    ensureBuiltInBrowser,
    onStage,
    resumeSessionId,
    lockedWorkdir,
    sessionContext,
    contextMode: resolveContextMode({ resumeSessionId, previousSessionId }),
    recoveryContext: `原始任务：${message}\n\n上一轮执行结果：${summarizeResult(result)}\n\n验收意见：${initialReview.note || '验收未通过'}`,
    taskContext,
  });

  if (repair.status === 'aborted' || signal?.aborted) throw new Error('aborted');
  if (repair.status !== 'executed') {
    return {
      ...initialReview,
      note: `${initialReview.note || '验收未通过'}；自动修复失败：${repair.reason || repair.status}`,
      initialReview,
      repair,
    };
  }

  if (onStage) {
    try {
      onStage(TASK_STAGE.REVIEWING, { projectId });
    } catch (_) {}
  }
  const finalReview = await reviewOnce(repair.result);
  if (finalReview.status === REVIEW_STATUS.FAILED && autoFixRounds > 1) {
    const followUp = await runLightReview({
      message,
      taskDescription,
      result: repair.result,
      project,
      projectId,
      scheduler,
      workspaceLease,
      signal,
      model,
      effort,
      multiAgentMode,
      engine,
      source,
      ensureBuiltInBrowser,
      onStage,
      autoFix: true,
      autoFixRounds: autoFixRounds - 1,
      previousReview: finalReview,
      allowWrite,
      permissionMode,
      resumeSessionId: repair.sessionId || resumeSessionId,
      mcpServers,
      previousSessionId: repair.sessionId || previousSessionId,
      lockedWorkdir: repair.workdir || lockedWorkdir,
      sessionContext: repair.contextState || sessionContext,
      taskContext,
      fixedWorkdir: repair.workdir || reviewWorkdir,
    });
    return {
      ...followUp,
      initialReview,
      repair: followUp.repair || repair,
      repairs: [repair, ...(followUp.repairs || [])],
    };
  }
  return { ...finalReview, initialReview, repair, repairs: [repair] };
}

module.exports = { processMessage, processChatLog, runOrchestration, runLightReview, renderReviewSpec };

// 处理整段聊天记录：先抽取多任务，再逐个 processMessage(串行，共用 scheduler 时会自动并发)。
// 返回 { tasks: [...抽取的任务], results: [...每个的processMessage结果] }
async function processChatLog(chatLog, opts = {}) {
  const { extractTasks } = require('./router');
  let tasks = [];
  try { tasks = await extractTasks(chatLog, { signal: opts.signal, engine: opts.engine, model: opts.model, effort: opts.effort }); } catch (e) { return { tasks: [], results: [], error: e.message }; }
  if (opts.onTasks) { try { opts.onTasks(tasks); } catch (e) {} }
  const results = [];
  for (const t of tasks) {
    results.push(await processMessage(t, opts));
  }
  return { tasks, results };
}

// 把一个子任务(+共享背景+上游产出摘要)渲染成自包含的 prompt，供 fresh worker 执行。
// worker 看不到主对话/彼此，所以背景和要求必须写全。dispatcher 会再自动叠加 memory/codegraph/branch hints，无需重复。
function renderSubtaskSpec(st, background, upstreamSummaries) {
  const parts = [];
  parts.push(`【整体背景】\n${background || '(无)'}`);
  if (upstreamSummaries && upstreamSummaries.length) {
    parts.push(`【已完成的前置子任务产出摘要(供你衔接，不要重做)】\n${upstreamSummaries.join('\n---\n')}`);
  }
  parts.push(`【你这个子任务】\n${st.title}\n\n目标：${st.goal}`);
  if (st.files && st.files.length) parts.push(`【预计涉及文件/模块】\n${st.files.map((f) => `- ${f}`).join('\n')}`);
  if (st.requirements && st.requirements.length) parts.push(`【要求(逐条做到)】\n${st.requirements.map((r) => `- ${r}`).join('\n')}`);
  if (st.acceptance && st.acceptance.length) parts.push(`【验收要点(做完自检这些)】\n${st.acceptance.map((a) => `- ${a}`).join('\n')}`);
  parts.push('只做这个子任务，别扩散到其他子任务的范围。做完简要说明你改了什么、验收要点是否满足。');
  return parts.join('\n\n');
}

// 把 reviewer 的验收判定渲染成 prompt。reviewer 是只读的，照 acceptance 逐条核对 implementer 的产出。
function renderReviewSpec(st, background, implSummary) {
  const browserReviewHint = REVIEW_BROWSER_TASK_PATTERN.test([
    st.title,
    st.goal,
    ...(st.requirements || []),
    ...(st.acceptance || []),
  ].filter(Boolean).join('\n'))
    ? `
【页面验收要求】
这是页面或交互相关任务，不能只看代码和测试结果，必须实际调用 msg-agent-browser。请按最短闭环验收，只检查本次改动直接影响的页面：调用 browser_list_tabs（首次调用会自动打开内置浏览器），必要时打开目标页面，再获取一次页面快照、检查控制台错误与失败网络请求，并截取关键状态。不要重复代码排查、全量测试或无关页面巡检。务必确认访问的是本次改动后的实例，而不是已打开的旧标签页、线上版本或旧构建。验收 msg-agent 产品自身时，msg-agent://app 加载的是当前运行中的 Electron 实例（开发模式的 Vite 页面或安装包内的构建产物），不是工作区修改后的代码；只有确认该实例从本次工作区启动、前端热更新已生效，且涉及主进程的改动已重启后，才能用 browser_open 打开 msg-agent://app 作为验收依据。不能确认页面包含本次改动时，不得依据旧页面判定 PASS 或 FAIL；若无法访问改造后的版本，直接输出 VERDICT: ERROR - 无法访问本次改动后的版本。若 msg-agent-browser 无法调用或目标页面不可访问，同样输出 VERDICT: ERROR - <环境问题>。`
    : '';
  return `你是一个只读的验收 reviewer，不要改任何文件。核对下面这个子任务是否真的做对了(编译过≠做对)。

【整体背景】
${background || '(无)'}

【子任务】${st.title}
目标：${st.goal}

【验收要点(逐条核对)】
${(st.acceptance && st.acceptance.length ? st.acceptance : st.requirements || []).map((a, i) => `${i + 1}. ${a}`).join('\n') || '(无明确验收要点，按目标合理判断)'}

【执行者(implementer)的产出说明】
${implSummary || '(无)'}
${browserReviewHint}

这是轻量验收：优先检查与本任务相关的 git diff，只在定位必要上下文时使用 Read/Grep；不要全仓扫描，不要重复执行实现者已完成的测试或构建。尽快核对实际代码/产出是否满足每条验收要点。然后**只输出一行**结论，格式二选一：
- 通过：VERDICT: PASS
- 代码不符合要求：VERDICT: FAIL - <一句话说清差在哪、下一步该改什么>
- 验收环境不可用：VERDICT: ERROR - <一句话说明环境问题>`;
}

function renderDecisionAnswer(answer, questions) {
  const questionText = (Array.isArray(questions) ? questions : [])
    .map((question) => typeof question === 'string' ? question : question.text)
    .filter(Boolean)
    .map((question) => `- ${question}`)
    .join('\n');
  return `【用户对待确认问题的回答】\n${questionText || '(原问题见当前会话)'}\n\n【回答】\n${String(answer || '').trim()}\n\n请基于这个答案继续原子任务，不要重新开始或重复已完成的操作。`;
}

function buildWorkerCheckpoint(result, maxChars = 6000) {
  const text = String(result || '').trim();
  if (!text || text.length <= maxChars) return text;
  const headChars = Math.ceil(maxChars * 0.7);
  return `${text.slice(0, headChars)}\n…（暂停前输出中段已省略）…\n${text.slice(-(maxChars - headChars))}`;
}

// 编排驱动器：串行跑一个已确认 plan 的所有子任务。每个子任务优先续接自己的 session。
// 写子任务跑完追加 reviewer 验收，不过则最多返工一次并复验。
// 某子任务 needs_input / 报错 → 记 resumeFrom 暂停，返回后由外层(用户处理后)带 resumeFrom 再次调用续跑。
// orch: { projectId, project, background, subtasks:[...], review }  review!==false 时对写子任务做验收
// opts: { scheduler, signal, onStage, allowWrite, model, resumeFrom, onWorker }
//   onStage(evt, detail)：透传子任务内部进度(evt='worker')
//   onWorker(subtaskId, patch)：某 worker 状态变化时回调(外层落库 patchWorker)
// 返回 { status:'done'|'paused'|'aborted', resumeFrom, workers:[...] }
function runOrchestration(orch, opts = {}) {
  return withRequirementWorkspace(orch.project, opts, (options) => runOrchestrationInner(orch, options));
}

async function runOrchestrationInner(orch, opts) {
  const { scheduler = null, workspaceLease = null, signal = null, onStage = null, allowWrite = true, model = null, effort = null, multiAgentMode = null, engine = null, onWorker = null, resumeAnswer = null, taskContext = '', fixedWorkdir = null, ensureBuiltInBrowser = null } = opts;
  const { mcpServers = null, permissionMode = DEFAULT_PERMISSION_MODE } = opts;
  const subtasks = orch.subtasks || [];
  const startIdx = Math.max(0, Number(opts.resumeFrom) || 0);
  const upstreamSummaries = [];   // 已完成子任务的产出摘要，注入后续子任务
  const emit = (evt, detail) => { if (onStage) { try { onStage(evt, detail || {}); } catch (e) {} } };
  const setWorker = (id, patch) => { if (onWorker) { try { onWorker(id, patch); } catch (e) {} } };

  // 补齐已完成子任务(续跑时)的上游摘要：从 orch.workers 里已 done 的取 resultSummary
  for (let i = 0; i < startIdx; i++) {
    const w = (orch.workers || []).find((x) => String(x.subtaskId) === String(subtasks[i] && subtasks[i].id));
    if (w && w.resultSummary) upstreamSummaries.push(`[${subtasks[i].title}] ${w.resultSummary}`);
  }

  for (let i = startIdx; i < subtasks.length; i++) {
    if (signal && signal.aborted) return { status: 'aborted', resumeFrom: i };
    const st = subtasks[i];
    const previousWorker = (orch.workers || []).find((worker) => String(worker.subtaskId) === String(st.id)) || null;
    const answeringWorker = i === startIdx && previousWorker && previousWorker.status === 'needs_input';
    if (answeringWorker && !String(resumeAnswer || '').trim()) {
      return { status: 'paused', resumeFrom: i, reason: 'needs_input', questions: previousWorker.questions || [] };
    }
    emit('worker', { subtaskId: st.id, phase: 'start', index: i, total: subtasks.length, title: st.title });
    setWorker(st.id, {
      status: 'running',
      title: st.title,
      questions: [],
      ...(answeringWorker ? { answeredQuestions: previousWorker.questions || [] } : {}),
    });

    const directDispatch = { project: orch.project, projectId: orch.projectId, taskType: st.isWrite ? 'code' : 'query', isWrite: st.isWrite };
    const spec = renderSubtaskSpec(st, orch.background, upstreamSummaries);
    const workerCanResume = answeringWorker
      && previousWorker.sessionId
      && previousWorker.workdir
      && previousWorker.engine === engine;
    const workerMessage = answeringWorker ? renderDecisionAnswer(resumeAnswer, previousWorker.questions) : spec;
    const workerRecoveryContext = answeringWorker
      ? [
        spec,
        previousWorker.checkpoint ? `【暂停前已完成的进展】\n${previousWorker.checkpoint}` : '',
      ].filter(Boolean).join('\n\n')
      : spec;
    let r;
    try {
      r = await processMessage(workerMessage, {
        memoryRequest: renderSubtaskSpec(st),
        execute: true, allowWrite, directDispatch, scheduler, workspaceLease, signal, model, effort, multiAgentMode, engine, autoReview: false,
        mcpServers, permissionMode,
        fixedWorkdir,
        source: 'orchestrate',
        resumeSessionId: workerCanResume ? previousWorker.sessionId : null,
        lockedWorkdir: workerCanResume ? previousWorker.workdir || null : null,
        sessionContext: workerCanResume ? previousWorker.contextState || null : null,
        contextMode: resolveContextMode({
          resumeSessionId: workerCanResume ? previousWorker.sessionId : null,
          previousSessionId: answeringWorker ? previousWorker.sessionId : null,
        }),
        contextReason: answeringWorker && !workerCanResume ? 'worker_session_unavailable' : null,
        conversationContext: answeringWorker ? workerRecoveryContext : '',
        recoveryContext: workerRecoveryContext,
        taskContext,
        ensureBuiltInBrowser,
        onStage: (s, d) => emit('worker', { subtaskId: st.id, inner: { stage: s, detail: d } }),
      });
    } catch (e) {
      if (e && e.message === 'aborted') { setWorker(st.id, { status: 'aborted' }); return { status: 'aborted', resumeFrom: i }; }
      setWorker(st.id, { status: 'error', error: e.message });
      return { status: 'paused', resumeFrom: i, reason: e.message };
    }

    // 子任务要用户拍板 / 执行失败 → 暂停整个编排，记住从这一步续跑
    if (r.status === 'needs_input') {
      setWorker(st.id, {
        status: 'needs_input',
        questions: r.questions || [],
        sessionId: r.sessionId,
        workdir: r.workdir,
        engine,
        contextState: r.contextState || null,
        checkpoint: buildWorkerCheckpoint(r.result),
      });
      return { status: 'paused', resumeFrom: i, reason: 'needs_input', questions: r.questions || [] };
    }
    if (r.status === 'dispatch_error' || r.status === 'aborted') {
      setWorker(st.id, { status: r.status, error: r.reason });
      return { status: r.status === 'aborted' ? 'aborted' : 'paused', resumeFrom: i, reason: r.reason };
    }

    let implSummary = summarizeResult(r.result);
    let implementerSessionId = r.sessionId || null;
    let implementerWorkdir = r.workdir || null;
    let implementerContextState = r.contextState || null;
    setWorker(st.id, { status: 'reviewing', questions: [], sessionId: r.sessionId, workdir: r.workdir, resultSummary: implSummary, tokensUsed: r.tokensUsed, durationMs: r.durationMs, engine, contextState: r.contextState || null });

    // 验收 + 返工循环(仅写子任务、且未关闭验收)
    let passed = true;
    if (orch.review !== false && st.isWrite) {
      let round = 0;
      while (round < ORCHESTRATION_REVIEW_MAX_ROUNDS) {
        if (signal && signal.aborted) return { status: 'aborted', resumeFrom: i };
        round++;
        emit(TASK_STAGE.REVIEWING, { projectId: orch.projectId, subtaskId: st.id, round });
        emit('worker', { subtaskId: st.id, phase: 'review', round });
        let review;
        try {
          review = normalizeReviewResult(await runReviewWithRetry(
            renderReviewSpec(st, orch.background, implSummary),
            {
              execute: true,
              allowWrite: false,
              permissionMode: PERMISSION_MODE.READ_ONLY,
              directDispatch: { project: orch.project, projectId: orch.projectId, taskType: REVIEW_TASK_TYPE, isWrite: false },
              scheduler,
              workspaceLease,
              fixedWorkdir,
              signal,
              model: resolveReviewModel(engine, model),
              effort,
              engine,
              source: 'orchestrate-review',
              ensureBuiltInBrowser,
              onStage: (s, d) => emit('worker', { subtaskId: st.id, inner: { stage: s, detail: d }, review: true }),
            },
          ));
        } catch (e) {
          if (isAborted(e, signal)) return { status: 'aborted', resumeFrom: i };
          review = { status: REVIEW_STATUS.ERROR, passed: false, note: `验收操作失败：${e.message}` };
        }
        emit(TASK_STAGE.REVIEWED, { projectId: orch.projectId, subtaskId: st.id, round, ...review });
        setWorker(st.id, { reviewRounds: round, lastReview: review.note });
        if (review.status === REVIEW_STATUS.ERROR) {
          setWorker(st.id, { status: 'review_error', error: review.note });
          emit('worker', { subtaskId: st.id, phase: 'review_error', review });
          return { status: 'paused', resumeFrom: i, reason: review.note };
        }
        if (review.passed) { passed = true; break; }
        passed = false;
        if (round >= ORCHESTRATION_REVIEW_MAX_ROUNDS) break; // 初验和一次返工复验均未通过，停止自动返工
        // 带 review 意见返工重跑该子任务(fresh worker)
        emit(TASK_STAGE.REVIEW_FIXING, { projectId: orch.projectId, subtaskId: st.id, round, text: '子任务验收未通过，正在自动返工' });
        emit('worker', { subtaskId: st.id, phase: 'rework', round });
        setWorker(st.id, { status: 'running' });
        try {
          const reworkPrompt = `【上一轮验收未通过，请针对性修复】\n${review.note || '验收未通过'}`;
          const fix = await processMessage(reworkPrompt, {
            execute: true, allowWrite, directDispatch, scheduler, workspaceLease, signal, model, effort, multiAgentMode, engine, autoReview: false, source: 'orchestrate',
            mcpServers, permissionMode,
            fixedWorkdir,
            resumeSessionId: implementerSessionId,
            lockedWorkdir: implementerWorkdir,
            sessionContext: implementerContextState,
            contextMode: resolveContextMode({ resumeSessionId: implementerSessionId, previousSessionId: implementerSessionId }),
            conversationContext: `${spec}\n\n${reworkPrompt}`,
            recoveryContext: `${spec}\n\n${reworkPrompt}`,
            taskContext,
            ensureBuiltInBrowser,
            onStage: (s, d) => emit('worker', { subtaskId: st.id, inner: { stage: s, detail: d } }),
          });
          if (fix.status === 'needs_input') {
            setWorker(st.id, {
              status: 'needs_input',
              questions: fix.questions || [],
              sessionId: fix.sessionId,
              workdir: fix.workdir,
              engine,
              contextState: fix.contextState || null,
              checkpoint: buildWorkerCheckpoint(fix.result),
            });
            return { status: 'paused', resumeFrom: i, reason: 'needs_input', questions: fix.questions || [] };
          }
          if (fix.status !== 'executed') { setWorker(st.id, { status: 'paused', error: fix.reason }); return { status: 'paused', resumeFrom: i, reason: fix.reason }; }
          implSummary = summarizeResult(fix.result);
          implementerSessionId = fix.sessionId || implementerSessionId;
          implementerWorkdir = fix.workdir || implementerWorkdir;
          implementerContextState = fix.contextState || implementerContextState;
          setWorker(st.id, { status: 'reviewing', questions: [], sessionId: fix.sessionId, workdir: fix.workdir, resultSummary: implSummary, engine, contextState: fix.contextState || null });
        } catch (e) {
          if (e && e.message === 'aborted') return { status: 'aborted', resumeFrom: i };
          setWorker(st.id, { status: 'error', error: e.message });
          return { status: 'paused', resumeFrom: i, reason: e.message };
        }
      }
    }

    setWorker(st.id, { status: passed ? 'done' : 'review_failed', resultSummary: implSummary });
    emit('worker', { subtaskId: st.id, phase: 'done', passed });
    upstreamSummaries.push(`[${st.title}] ${implSummary}`);
  }
  return { status: 'done', resumeFrom: subtasks.length };
}

// 从 subAgent 输出里截一段摘要(去掉标记、压缩空白)，注入下游子任务作为上游产出。
function summarizeResult(text) {
  return String(text || '')
    .replace(/\[\[(MEMORY|SCREENSHOT|NEEDS_INPUT):[^\]]+\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

// 解析 reviewer 的一行结论 VERDICT: PASS / FAIL / ERROR - xxx
function parseVerdict(text) {
  const s = String(text || '');
  const m = s.match(/VERDICT:\s*(PASS|FAIL|ERROR)\s*(?:-\s*(.*))?/i);
  if (!m) return { pass: false, raw: s.slice(-200), note: '' };
  const verdict = m[1].toUpperCase();
  const status = verdict === 'PASS'
    ? REVIEW_STATUS.PASSED
    : (verdict === 'FAIL' ? REVIEW_STATUS.FAILED : REVIEW_STATUS.ERROR);
  return { status, pass: status === REVIEW_STATUS.PASSED, raw: (m[0] || '').slice(0, 300), note: (m[2] || '').trim() };
}
