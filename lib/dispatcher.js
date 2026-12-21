'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { callClaude, usageToContextTokens } = require('./claude');
const { callCodebuddy } = require('./codebuddy');
const { callCodex, callCodexSteerable, compactCodex } = require('./codex');
const { callDeepSeek } = require('./deepseek');
const { callJoycode, callJoycodeSteerable, compactJoycode } = require('./joycode');
const { addUsage, normalizeModelUsage, usageBreakdown, usageTotal } = require('./token-usage');
const { ENGINE, ENGINE_LABELS, isCodexProtocolEngine, normalizeEngine } = require('./engines');
const { resolveModelRuntime, PROVIDER_PROTOCOL, MODEL_SOURCE } = require('./model-config');
const { startChatResponsesProxy, startResponsesChatProxy, startResponsesCompatibilityProxy, startChatCompatibilityProxy } = require('./responses-chat-proxy');
const { startAnthropicCompatibilityProxy } = require('./anthropic-compatibility-proxy');
const { startAnthropicChatProxy, startChatAnthropicProxy } = require('./anthropic-chat-proxy');
const { startJoyCodeGatewayProxy } = require('./joycode-gateway-proxy');
const { JOYCODE_AUTH_ERROR } = require('./joycode-gateway');
const { loadConfig } = require('../app/config');
const { getProviderApiKey } = require('../app/provider-secrets');
const headroom = require('./headroom');
const { DEFAULT_PERMISSION_MODE, PERMISSION_MODE, normalizePermissionMode } = require('./permissions');
const { looksLikeActionPreamble } = require('./task-completion');
const { loadRegistry } = require('./router');
const { audit } = require('./logger');
const { getBuiltInBrowserMcpServer } = require('./browser-mcp-config');
const { getBuiltInComputerUseMcpServer } = require('./computer-use-mcp-config');
const { DECO_SERVER_NAME, wantsDeco, getDecoMcpServer } = require('./deco-mcp-config');
const { GLOBAL_ASSISTANT_SERVER, globalAssistantHint } = require('./global-assistant-tools');
const { CONTEXT_MODE, PROMPT_POLICY_VERSION, resolveContextLayers } = require('./session-context');

// subAgent 一律走 --strict-mcp-config 隔离用户全局的 MCP(否则 6 个全局 server 全量加载，
// 光工具定义就吃掉起点约 19k token，是"没问几句上下文就满"的主因)。这里显式声明本项目真正要用的 server：
// - codegraph：本项目主推的查码工具(mcp__codegraph_*)，只 +3.6k，默认挂
// - msg-agent-browser：涉及浏览器操作时优先挂载
// - chrome-devtools：仅用户明确指定使用时挂载，不作为内置浏览器的自动回退
// - Deco：仅任务明确需要高保真/线上代码时挂载，配置从当前引擎自己的 MCP 配置读取
// JoySpace 文档读写不走 MCP，改用 webcli(浏览器登录态)，见下方 wantJoyspace 的引导与白名单。
const MCP_DEFS = {
  codegraph: { type: 'stdio', command: 'codegraph', args: ['serve', '--mcp'] },
  'chrome-devtools': { command: 'volta', args: ['run', '--node', '20.20.2', 'npx', '-y', 'chrome-devtools-mcp@latest'] },
};

const BROWSER_TASK_PATTERN = /截图|截屏|看效果|看看效果|预览|screenshot|效果图|验证|调试|debug|复现|控制台|报错|跑一下|试一下|测一下|chrome|浏览器|访问网页|打开网页|https?:\/\/|后台|网页|网站|站点|链接|localhost|dev\s*server|页面|界面|点击|按钮|菜单|跳转|路由|表单|输入框|弹窗|下拉|登录页|扫码/i;
const COMPUTER_USE_TASK_PATTERN = /(?:@computer\b|computer\s*use|电脑操作|操作(?:我的)?电脑|控制(?:我的)?(?:电脑|桌面)|桌面操作|操作(?:这个|当前)?(?:应用|app)|帮我(?:点|点击|操作)|点击(?:屏幕|桌面|应用)|自动化操作(?:应用|app)|在(?:微信|飞书|钉钉|Finder|访达|备忘录|日历|邮件客户端).{0,24}(?:发送|发消息|点击|输入|填写|新建|创建|删除|修改|查看|打开|操作))/i;
const DIRECT_CHROME_REQUEST_PATTERN = /(?:^|这次|本次|本任务|这个任务|该任务|请|务必|必须|我想|我要|要求)\s*(?:(?:使用|用|通过|改用|切换到|只用|仅用)\s*|指定\s*(?:使用|用|通过)?\s*)(?:chrome(?:[-\s]?devtools)?(?:\s*mcp)?|谷歌浏览器)(?=$|[\s，。！？；,]|打开|访问|调试|截图|截屏|验证|检查|操作|查看)/i;
const REJECT_CHROME_PATTERN = /(?:不要|别|禁止|无需|不准|不允许).{0,8}(?:使用|用|通过)?\s*(?:chrome(?:[-\s]?devtools)?(?:\s*mcp)?|谷歌浏览器)/i;
const JOYCODE_MAX_CONTEXT_FILES = 120;
const DISPATCH_TIMEOUT_MS = Object.freeze({
  READ_IDLE: 16 * 60 * 1000,
  WRITE_IDLE: 20 * 60 * 1000,
  READ_HARD_CAP: 2 * 60 * 60 * 1000,
  WRITE_HARD_CAP: 4 * 60 * 60 * 1000,
  REVIEW_ENGINE_IDLE: 3 * 60 * 1000,
  READ_ENGINE_IDLE: 6 * 60 * 1000,
  WRITE_ENGINE_IDLE: 10 * 60 * 1000,
  SCAFFOLD_ENGINE_IDLE: 20 * 60 * 1000,
});

function resolveEngineIdleTimeout({ timeoutMs, scaffold = false, taskType = '', isReadonly = false }) {
  if (timeoutMs) return timeoutMs;
  if (scaffold) return DISPATCH_TIMEOUT_MS.SCAFFOLD_ENGINE_IDLE;
  if (taskType === 'review') return DISPATCH_TIMEOUT_MS.REVIEW_ENGINE_IDLE;
  return isReadonly ? DISPATCH_TIMEOUT_MS.READ_ENGINE_IDLE : DISPATCH_TIMEOUT_MS.WRITE_ENGINE_IDLE;
}

function listJoyCodeFiles(root, relativePath, predicate, output) {
  const directory = path.join(root, relativePath);
  if (!fs.existsSync(directory) || output.length >= JOYCODE_MAX_CONTEXT_FILES) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (output.length >= JOYCODE_MAX_CONTEXT_FILES || entry.isSymbolicLink()) break;
    const childPath = path.posix.join(relativePath.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) listJoyCodeFiles(root, childPath, predicate, output);
    else if (entry.isFile() && predicate(childPath)) output.push(childPath);
  }
}

function buildJoyCodeHint(cwd) {
  const files = [];
  listJoyCodeFiles(cwd, '.joycode/rules', () => true, files);
  listJoyCodeFiles(cwd, '.joycode/skills', (filePath) => /(?:^|\/)SKILL\.md$/i.test(filePath), files);
  if (!files.length) return '';
  return `\n\n📚 【项目规则与技能】直接从项目的 .joycode 目录读取，不要复制或链接到 .claude/.codex：\n${files.map((filePath) => `- ${filePath}`).join('\n')}\n执行前先读取全部规则文件；技能只读取与当前任务匹配的 SKILL.md 及其明确引用的资源。`;
}

function getComputerUsePreference(taskType, taskDescription, force = false) {
  if (force) return 'msg-agent-computer';
  const text = `${String(taskDescription || '')} ${String(taskType || '')}`;
  return COMPUTER_USE_TASK_PATTERN.test(text) ? 'msg-agent-computer' : null;
}

function getBrowserMcpPreference(taskType, taskDescription) {
  const normalizedTaskType = String(taskType || '');
  const description = String(taskDescription || '');
  const clauses = description.split(/[。！？；，,\n]/);
  const explicitChromeRequest = clauses.some((clause) =>
    !REJECT_CHROME_PATTERN.test(clause) && DIRECT_CHROME_REQUEST_PATTERN.test(clause));

  if (explicitChromeRequest) return 'chrome-devtools';
  if (normalizedTaskType === 'code' || BROWSER_TASK_PATTERN.test(`${description} ${normalizedTaskType}`)) {
    return 'msg-agent-browser';
  }
  return null;
}

// 用户明确要操作"自己已登录的真实浏览器"时，才跳过本地开发的默认假设。
const REAL_BROWSER_PATTERN = /已登录|登录态|我的(?:浏览器|Chrome)|当前(?:浏览器|Chrome)|本机(?:浏览器|Chrome)|真实浏览器|正在用的(?:浏览器|Chrome)/i;
// 本地页面/开发服务：走内置浏览器（DOM ref），比操作真实 Chrome 更快也更隔离。
const LOCAL_DEV_BROWSER_PATTERN = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?|本地(?:服务|页面|地址|预览)|dev\s*server|\bvite\b|热更新/i;

// 浏览器访问默认走哪条路：
// - chrome：用户明确指定 Chrome DevTools
// - computer：真实网页（内网系统/已登录浏览器），用电脑操作读 AX 树 + ref，复用登录态
// - builtin：本地开发页面/验收，用内置浏览器 DOM ref
// 代码任务默认按本地页面处理；明确说要操作"已登录的 Chrome"时才改走 computer。
function getBrowserAccessPreference(taskType, taskDescription, options = {}) {
  const {
    computerUseEnabled = false,
    computerReady = false,
    builtinBrowserEnabled = true,
  } = options;
  const preference = getBrowserMcpPreference(taskType, taskDescription);
  if (!preference) return null;
  if (preference === 'chrome-devtools') return 'chrome';
  const text = `${String(taskDescription || '')} ${String(taskType || '')}`;
  const explicitRealBrowser = REAL_BROWSER_PATTERN.test(text);
  const localDev = !explicitRealBrowser
    && (String(taskType || '') === 'code' || LOCAL_DEV_BROWSER_PATTERN.test(text));
  if (computerUseEnabled && computerReady && !localDev) return 'computer';
  if (!builtinBrowserEnabled && !localDev) return 'chrome';
  return 'builtin';
}

// 检测"工具调用被当纯文本吐出后戛然而止"的退化输出。
// 上下文接近满时，claude 不再真正触发工具，而是把 <function_calls>...</invoke> 这类
// XML 调用标记当普通文本打印出来，然后本轮就结束了——任务其实没执行完、也没有真正的收尾回复。
// 特征：结尾残留 antml/function_calls/invoke/parameter 这类标记(可能未闭合)。命中即认为需要压缩后续跑。
function looksTruncatedByToolText(text) {
  const s = String(text || '').trimEnd();
  if (!s) return false;
  // 只看结尾一小段。退化的本质是"最后一个动作是打印工具调用标记，然后就没了"——
  // 所以只认【以标记结尾】这个信号：正常散文无论怎么讲解 <invoke>，都会用正常文字(句号/说明)收尾，
  // 不会恰好停在标记上。据此几乎零误伤。
  const tail = s.slice(-200);
  // 以 <invoke ...>、</invoke>、<parameter ...>、</parameter>、<function_calls>、</function_calls>
  // (含 antml: 前缀，开/闭标签均可)结尾 → 判为工具调用被吐成文本后中断
  return /<\/?(antml:)?(invoke|function_calls|parameter)\b[^>]*>\s*$/i.test(tail) ||
         /<(antml:)?(invoke|function_calls|parameter)\b[^>]*$/i.test(tail);  // 标签开了一半就断
}

// 流式实时检测:在 assistant 文本块里发现"成型的工具调用标记被当文本吐出"就返回 true。
// 比 looksTruncatedByToolText 更早、更宽松——不必等整轮结束、也不必在结尾:只要文本流里冒出
// <function_calls>/<invoke ...> 这类标记(退化的明确信号),就当场判定,好让上层立刻 abort 止损。
// 用完整开标签(要求有 > 或后跟属性)避免误伤"我会用 <invoke> 调用"这类正常讲解——那种通常成对闭合且被文字包围，
// 而退化是"独立吐出一个开标签就再没有正常收尾"。这里只认 function_calls 开标签或 invoke 开标签(带 name 属性最典型)。
function streamLooksDegraded(text) {
  const s = String(text || '');
  if (!s) return false;
  return /<(antml:)?function_calls>/i.test(s) ||
         /<(antml:)?invoke\b[^>]*name\s*=/i.test(s);
}

// 生成一个 shouldStop 探针(供 callClaude 流式逐事件调用)。每轮需独立 new 一个(内含本轮文本累积状态)。
// 唯一触发 'degraded'：文本流里冒出成型工具标记(<function_calls>/<invoke ...>)——说明上下文写满、
// 工具调用被当纯文本吐出、任务戛然而止。第一时间返回原因，让 callClaude 当场 SIGKILL 优雅收尾，
// 上层据此自动输入「继续」让 agent 接着执行(不做预防式压缩)。
function makeStopProbe() {
  let curText = '';
  return (evt) => {
    if (!evt || evt.type !== 'assistant' || !evt.message) return null;
    const blocks = Array.isArray(evt.message.content) ? evt.message.content : [];
    for (const b of blocks) if (b && b.type === 'text' && b.text) curText += b.text;
    if (streamLooksDegraded(curText)) return 'degraded';
    return null;
  };
}


// 流式事件 → 前端进度的统一处理器。首轮与续跑共用，保证两者行为一致(实时 token / 任务清单 / 活动明细)。
function makeStreamHandler(todos, recentActs, onStage) {
  const pendingFileChanges = new Map();
  const usageByStep = new Map();
  let anonymousUsageCount = 0;
  let retryNoticeShown = false;
  return (evt) => {
    // 重试期间引擎在静默退避，没有任何事件产出。除了记进执行明细，还要往会话顶部挂提醒条，
    // 并在引擎重新开始干活时撤掉，否则用户只能看到任务长时间不动、以为卡死了。
    if (retryNoticeShown && hasAgentActivity(evt) && onStage) {
      retryNoticeShown = false;
      onStage('warn', { clear: true });
    }
    if (evt && evt.type === 'system' && evt.subtype === 'init' && evt.session_id && onStage) {
      onStage('session', { sessionId: evt.session_id });
      if (evt.engine === 'codex') onStage('activity', { kind: 'think', label: 'Codex 会话已启动' });
      return;
    }
    if (evt && evt.type === 'system' && evt.subtype === 'status' && evt.label && onStage) {
      onStage('activity', {
        kind: evt.kind || 'think',
        label: evt.label,
        files: Array.isArray(evt.files) ? evt.files : undefined,
        changeId: evt.changeId || undefined,
        transient: !!evt.transient,
        retry: !!evt.retry,
      });
      if (evt.retry) {
        retryNoticeShown = true;
        onStage('warn', { text: evt.label });
      }
      return;
    }
    if (evt && evt.type === 'assistant' && evt.message && evt.message.usage && onStage) {
      const u = evt.message.usage;
      const usageKey = evt.message.id || `anonymous:${anonymousUsageCount++}`;
      usageByStep.set(usageKey, u);
      const totalUsage = addUsage([...usageByStep.values()]);
      onStage('usage', {
        tokensUsed: usageTotal(totalUsage),
        tokenBreakdown: usageBreakdown(totalUsage),
      });
    }
    if (todos.apply(evt) && onStage) onStage('todos', { items: todos.items.slice() });
    const confirmedChanges = confirmFileChanges(evt, pendingFileChanges);
    if (onStage) {
      for (const change of confirmedChanges) {
        recentActs.push(change.label);
        if (recentActs.length > 5) recentActs.shift();
        onStage('activity', change);
      }
    }
    const acts = describeEvents(evt);
    if (onStage) {
      for (const act of acts) {
        if (act.kind === 'text') onStage('text', { text: act.label });
        else {
          // 完整思考内容单独下发，不跟着 activity 落库，避免每个任务都把大段
          // reasoning 写进会话文件；activity 里只留一行摘要。
          if (act.thinking) onStage('thinking', { text: act.thinking });
          recentActs.push(act.label);
          if (recentActs.length > 5) recentActs.shift();
          const { thinking, ...activity } = act;
          onStage('activity', activity);
        }
      }
    }
  };
}

function stripMemoryDates(text) {
  return String(text || '').replace(/^(\s*[-*]\s*)\(\d{4}-\d{2}-\d{2}\)\s*/gm, '$1');
}

function lineCount(text) {
  const value = String(text || '').replace(/\n$/, '');
  return value ? value.split('\n').length : 0;
}

function fileChangeActivity(toolUse) {
  const name = toolUse && toolUse.name;
  const input = toolUse && toolUse.input || {};
  if (!['Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(name)) return null;

  const filePath = String(input.file_path || input.notebook_path || input.path || '').trim();
  if (!filePath) return null;

  const edits = Array.isArray(input.edits) ? input.edits : [input];
  const additions = edits.reduce((sum, edit) => sum + lineCount(edit.new_string != null ? edit.new_string : edit.content), 0);
  const deletions = edits.reduce((sum, edit) => sum + lineCount(edit.old_string), 0);

  return {
    kind: 'file_change',
    label: `已编辑 ${path.basename(filePath)}`,
    files: [{ path: filePath, name: path.basename(filePath), kind: name === 'Write' ? 'add' : 'update', additions, deletions }],
    changeId: toolUse.id || null,
  };
}

function confirmFileChanges(evt, pendingFileChanges) {
  const content = evt && evt.message && Array.isArray(evt.message.content)
    ? evt.message.content
    : [];

  if (evt && evt.type === 'assistant') {
    for (const block of content) {
      if (!block || block.type !== 'tool_use' || !block.id) continue;
      const change = fileChangeActivity(block);
      if (change) pendingFileChanges.set(block.id, change);
    }
    return [];
  }

  if (!evt || evt.type !== 'user') return [];

  const confirmed = [];
  for (const block of content) {
    if (!block || block.type !== 'tool_result' || !block.tool_use_id) continue;
    const change = pendingFileChanges.get(block.tool_use_id);
    if (!change) continue;
    pendingFileChanges.delete(block.tool_use_id);
    if (block.is_error !== true && block.is_error !== 'true') confirmed.push(change);
  }
  return confirmed;
}

// 免得它跟续跑的输出拼在一起在界面上显示成一堆乱码 XML。
function stripTruncatedTail(text) {
  const s = String(text || '');
  // 从最后一个 <function_calls> 或 <invoke 开始的内容都视为残缺工具调用，截断掉
  const idxFc = s.search(/<(antml:)?function_calls>/i);
  const idxInv = s.search(/<(antml:)?invoke\b/i);
  const cands = [idxFc, idxInv].filter((i) => i >= 0);
  if (cands.length) return s.slice(0, Math.min(...cands)).trimEnd();
  return s.trimEnd();
}

// 清洗长上下文退化时蹦出的无意义占位词(如凭空出现的 "course"、"课件")。
// 保守清洗，只删几乎不可能是正文的形态，避免误删正常句子(比如任务本身在讲"课件系统")：
//  - 独占一行的 course / 课件(整行仅该词)
//  - 行内被空白包围的孤立英文词 course(词边界，不碰 coursework/discourse；中文"课件"因无词边界不做行内清洗)
function cleanDegradedWords(text) {
  let s = String(text || '');
  if (!s) return s;
  s = s.replace(/^[ \t]*(?:course|课件)[ \t]*\n?/gim, '');   // 独占一行(含该行换行一起删)
  s = s.replace(/(^|\s)course(?=\s|$)/gi, '$1');             // 行内孤立英文词，保留前导空白
  s = s.replace(/[ \t]{2,}/g, ' ');                          // 合并清洗后产生的连续空格
  s = s.replace(/\n{3,}/g, '\n\n');                          // 收敛连续空行
  return s.trimEnd();
}

// 把 claude stream-json 的一行事件转成给用户看的活动进度 {kind, label}。
// 返回空数组表示这条事件不用展示。kind: 'tool'（正在用某工具）| 'text'（agent 阶段性说话）
function describeEvents(evt) {
  if (!evt || !evt.type) return [];
  // assistant 消息：可能含 tool_use（正在调工具）或 text（阶段性回复）
  if (evt.type === 'assistant') {
    const content = (evt.message && evt.message.content) || [];
    const events = [];
    for (const c of content) {
      if (c.type === 'tool_use') {
        events.push({ kind: 'tool', label: toolLabel(c.name, c.input || {}) });
      }
      if (c.type === 'text' && c.text && c.text.trim()) {
        events.push({ kind: 'text', label: c.text.trim() });
      }
      // 思考过程：活动明细里只放一行摘要(避免撑爆时间线)，完整内容走独立的
      // thinking 事件实时下发，由前端展示成「思考过程」面板。
      if (c.type === 'thinking' && c.thinking && c.thinking.trim()) {
        const thinking = c.thinking.trim();
        events.push({ kind: 'think', label: `思考：${thinkingSummary(thinking)}`, thinking });
      }
    }
    return events;
  }
  return [];
}

// 思考内容可能很长(几百到几千字)，活动明细只取第一行有效文本做摘要。
function thinkingSummary(text) {
  const firstLine = String(text || '').split('\n').find((line) => line.trim()) || '';
  const compact = firstLine.trim().replace(/\s+/g, ' ');
  return compact.length > 60 ? `${compact.slice(0, 60)}…` : compact;
}

// 任务清单跟踪器：累积 subAgent 的 TaskCreate/TaskUpdate(或一次性 TodoWrite)，维护完整清单。
// 用法：const tt = makeTodoTracker(); tt.apply(evt) 返回 true 表示清单有变化，tt.items 取当前清单。
function makeTodoTracker() {
  const items = [];       // { id, subject, status }  status: pending|in_progress|completed
  let seq = 0;
  return {
    items,
    apply(evt) {
      if (!evt || evt.type !== 'assistant') return false;
      const content = (evt.message && evt.message.content) || [];
      let changed = false;
      for (const c of content) {
        if (c.type !== 'tool_use') continue;
        const inp = c.input || {};
        if (c.name === 'TaskCreate') {
          seq += 1;
          items.push({ id: String(seq), subject: inp.subject || inp.description || `任务${seq}`, status: 'pending' });
          changed = true;
        } else if (c.name === 'TaskUpdate') {
          const it = items.find((x) => x.id === String(inp.taskId));
          if (it) {
            if (inp.status && inp.status !== 'deleted') it.status = inp.status;
            if (inp.status === 'deleted') { const i = items.indexOf(it); if (i >= 0) items.splice(i, 1); }
            if (inp.subject) it.subject = inp.subject;
            changed = true;
          }
        } else if (c.name === 'TodoWrite' && Array.isArray(inp.todos)) {
          // 一次性 todos 数组：整表覆盖
          items.length = 0;
          for (const t of inp.todos) items.push({ id: String(items.length + 1), subject: t.content || t.subject || '', status: t.status || 'pending' });
          changed = true;
        }
      }
      return changed;
    },
  };
}

// 工具名 + 关键参数 → 一句中文进度，如 "编辑 renderer.js"、"执行 npm test"
function toolLabel(name, input) {
  const base = (p) => { try { return String(p).split('/').filter(Boolean).pop() || p; } catch (e) { return p; } };
  switch (name) {
    case 'Read': return `读取 ${base(input.file_path || input.path || '')}`;
    case 'Edit': return `编辑 ${base(input.file_path || '')}`;
    case 'Write': return `写入 ${base(input.file_path || '')}`;
    case 'NotebookEdit': return `编辑 ${base(input.notebook_path || '')}`;
    case 'Bash': {
      const cmd = String(input.command || '').replace(/\s+/g, ' ').trim();
      return `执行 ${cmd}`;
    }
    case 'Grep': return `搜索 “${String(input.pattern || '')}”`;
    case 'Glob': return `查找 ${String(input.pattern || '')}`;
    case 'Task': return `启动子 agent`;
    case 'WebFetch': return `抓取网页`;
    case 'WebSearch': return `联网搜索 “${String(input.query || '')}”`;
    case 'TaskCreate': return `新增任务`;
    case 'TaskUpdate': return `更新任务状态`;
    case 'TodoWrite': return `更新任务清单`;
    default: return `调用 ${name}`;
  }
}

const CODEX_RETRY_BASE_DELAY_MS = 5000;
const CODEX_RETRY_MAX_DELAY_MS = 60000;

function codexRetryKind(error) {
  const status = Number(error && (error.statusCode || error.status));
  const text = [error && error.code, error && error.message].filter(Boolean).join(' ');
  if (status === 429 || /\b429\b|too many requests|rate[_ -]?limit|concurren(?:cy|t)|限流|并发限制|请求过多/i.test(text)) {
    return 'throttled';
  }
  if ([408, 425, 500, 502, 503, 504].includes(status)
    || /\b(?:408|425|500|502|503|504|TIMEOUT)\b|request timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|temporarily unavailable|server overloaded|stream disconnected before completion|stream closed before response\.completed|currently experiencing high demand|maximum usage size allowed during peak load|provisioned throughput/i.test(text)) {
    return 'transient';
  }
  return null;
}

function codexRetryDelay(error) {
  const explicitDelay = Number(error && error.retryAfterMs);
  if (Number.isFinite(explicitDelay) && explicitDelay > 0) {
    return Math.min(explicitDelay, CODEX_RETRY_MAX_DELAY_MS);
  }
  const explicitSeconds = Number(error && error.retryAfter);
  if (Number.isFinite(explicitSeconds) && explicitSeconds > 0) {
    return Math.min(explicitSeconds * 1000, CODEX_RETRY_MAX_DELAY_MS);
  }
  const message = String(error && error.message || '');
  const match = message.match(/retry[_ -]?after[^\d]*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?)?/i);
  if (match) {
    const value = Number(match[1]);
    const delay = /^m/i.test(match[2] || '') ? value : value * 1000;
    return Math.min(Math.max(delay, 0), CODEX_RETRY_MAX_DELAY_MS);
  }
  return CODEX_RETRY_BASE_DELAY_MS;
}

function waitForCodexRetry(delayMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(done, delayMs);
    function done() {
      if (signal) signal.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new Error('aborted'));
    }
    if (signal) signal.addEventListener('abort', abort, { once: true });
  });
}

const MAX_RETRY_ATTEMPTS = 5;
const RETRY_REASON_MAX_LENGTH = 140;

function truncateRetryReason(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > RETRY_REASON_MAX_LENGTH
    ? `${text.slice(0, RETRY_REASON_MAX_LENGTH - 1)}…`
    : text;
}

// 重试不能只报「临时请求错误」：把引擎/网关返回的具体原因压成一行，重试提示和最终失败都要带上，
// 用户才能判断是网关 500、限流，还是本地网络/超时。
function retryErrorReason(error, gatewayError) {
  const raw = String(error && error.message || '').replace(/\s+/g, ' ').trim();
  const statusMatch = raw.match(/(?:unexpected status|http(?: status)?|status(?:Code)?[=: ])\s*(\d{3})/i)
    || raw.match(/\b(408|425|429|5\d{2})\b/);
  const ownStatus = Number(error && (error.statusCode || error.status))
    || (statusMatch ? Number(statusMatch[1]) : 0)
    || 0;
  const statusCode = ownStatus || Number(gatewayError && gatewayError.statusCode) || 0;
  const gatewayish = !!gatewayError && (
    ownStatus >= 500
    || /high demand|overloaded|temporarily unavailable|stream disconnected|stream closed|server error/i.test(raw)
  );
  if (gatewayish) {
    const message = String(gatewayError.message || '').replace(/\s+/g, ' ').trim();
    const withStatus = statusCode && !new RegExp(`\\b${statusCode}\\b`).test(message)
      ? `HTTP ${statusCode} ${message}`
      : message;
    return truncateRetryReason(withStatus || `HTTP ${statusCode}`);
  }
  if (raw) return truncateRetryReason(raw);
  return statusCode ? `HTTP ${statusCode}` : '';
}

function lastGatewayErrorFrom(opts) {
  try {
    return typeof opts.getGatewayError === 'function' ? opts.getGatewayError() : null;
  } catch (_) {
    return null;
  }
}

function attachRetryReason(error, opts) {
  const reason = retryErrorReason(error, lastGatewayErrorFrom(opts));
  const message = String(error && error.message || '').trim();
  if (!reason || message.includes(reason)) return error;
  try {
    error.message = `${message ? `${message}；` : ''}具体原因：${reason}`;
  } catch (_) {}
  return error;
}

// 重试提示：所有引擎(含 DSH)、所有网关模型共用。retry:true 让 makeStreamHandler 在写入
// 执行明细之外，再往会话顶部挂一条提醒条——重试期间引擎是静默等待的，不显式告知用户会以为卡死。
function emitRetryNotice(opts, { engine, retryKind, delayMs, attempt, sessionId, error }) {
  if (!opts.onEvent) return;
  const cause = retryKind === 'throttled' ? '限流或并发限制' : '临时请求错误';
  const reason = retryErrorReason(error, lastGatewayErrorFrom(opts));
  try {
    opts.onEvent({
      type: 'system',
      subtype: 'status',
      engine,
      kind: 'think',
      retry: true,
      label: `${ENGINE_LABELS[engine] || engine} 遇到${cause}${reason ? `（${reason}）` : ''}，${Math.ceil(delayMs / 1000)} 秒后自动继续（第 ${attempt}/${MAX_RETRY_ATTEMPTS} 次重试）`,
      session_id: sessionId || null,
    });
  } catch (_) {}
}

// 统一引擎入口：按 engine 分流到各 CLI，返回同构结果对象。
// claude 走 permissionMode + allowedTools/disallowedTools + mcpConfig 白名单那套；
// codex 走 --sandbox 档位，并把 mcpConfig 转为运行时配置。二者的 onEvent/shouldStop/
// resume/signal/空闲超时语义一致，故上层(dispatchInner)无需为引擎分叉。
function shouldUseCodexAppServer(opts = {}) {
  return Boolean(opts.jsonOutput) || typeof opts.onSteerReady === 'function' || Boolean(opts.mcpConfig);
}

async function callClaudeStyleWithRetry(engine, prompt, opts = {}) {
  const normalizedEngine = normalizeEngine(engine);
  const callFn = normalizedEngine === ENGINE.CODEBUDDY ? callCodebuddy : callClaude;
  const engineLabel = ENGINE_LABELS[normalizedEngine] || normalizedEngine;
  let resumeSessionId = opts.resumeSessionId || null;
  let retryPrompt = prompt;
  let attempt = 0;
  while (true) {
    let sawAgentActivity = false;
    let latestSessionId = resumeSessionId;
    try {
      const result = await callFn(retryPrompt, {
        ...opts,
        resumeSessionId,
        onEvent: (event) => {
          if (hasAgentActivity(event)) sawAgentActivity = true;
          if (event?.session_id) latestSessionId = event.session_id;
          opts.onEvent?.(event);
        },
      });
      if (!result || !result.isError) return result;
      const error = new Error(`${engineLabel} 执行失败: ${String(result.result || result.raw || '').slice(-1000)}`);
      if (!codexRetryKind(error)) return result;
      latestSessionId = result.sessionId || latestSessionId;
      if (sawAgentActivity && !latestSessionId) return result;
      throw error;
    } catch (error) {
      const retryKind = codexRetryKind(error);
      const transientRetryDisabled = typeof opts.disableTransientRetry === 'function'
        ? opts.disableTransientRetry()
        : opts.disableTransientRetry;
      if (!retryKind || transientRetryDisabled || (sawAgentActivity && !latestSessionId)) throw error;
      if (sawAgentActivity) attempt = 0;
      attempt += 1;
      if (attempt > MAX_RETRY_ATTEMPTS) throw attachRetryReason(error, opts);
      resumeSessionId = latestSessionId;
      retryPrompt = resumeSessionId
        ? `刚才的请求因临时错误中断。请继续完成原始任务，不要重复已经完成的操作。\n\n${prompt}`
        : prompt;
      const delayMs = codexRetryDelay(error, attempt);
      emitRetryNotice(opts, {
        engine: normalizedEngine, retryKind, delayMs, attempt, sessionId: resumeSessionId, error,
      });
      await waitForCodexRetry(delayMs, opts.signal || null);
    }
  }
}

function callClaudeWithRetry(prompt, opts = {}) {
  return callClaudeStyleWithRetry(ENGINE.CLAUDE, prompt, opts);
}

function assertEngineEnabled(engine, env = process.env) {
  const normalizedEngine = normalizeEngine(engine);
  if (normalizedEngine === ENGINE.JOYCODE && env.MSG_AGENT_DISABLE_JOYCODE === '1') {
    throw new Error(env.MSG_AGENT_JOYCODE_DISABLED_REASON || 'JoyCode 当前平台暂不支持');
  }
  return normalizedEngine;
}

async function callEngineResolved(engine, prompt, opts = {}) {
  const normalizedEngine = assertEngineEnabled(engine);
  const resolvedModel = opts.model || null;
  if (isCodexProtocolEngine(normalizedEngine)) {
    const isJoycode = normalizedEngine === ENGINE.JOYCODE;
    const engineLabel = ENGINE_LABELS[normalizedEngine] || normalizedEngine;
    let resumeSessionId = opts.resumeSessionId || null;
    if (opts.compact) {
      if (!resumeSessionId) throw new Error('缺少待压缩的会话 ID');
      const compactFn = isJoycode ? compactJoycode : compactCodex;
      return compactFn(resumeSessionId, {
        cwd: opts.cwd,
        model: resolvedModel,
        inputTokenLimit: opts.inputTokenLimit || null,
        provider: opts.provider || null,
        signal: opts.signal || null,
        timeoutMs: opts.timeoutMs,
        permissionMode: opts.permissionMode,
        threadPermissionMode: opts.threadPermissionMode,
        mcpConfig: opts.mcpConfig || null,
      });
    }
    const steerable = shouldUseCodexAppServer(opts);
    const runCodex = isJoycode
      ? (steerable ? callJoycodeSteerable : callJoycode)
      : (steerable ? callCodexSteerable : callCodex);
    let retryPrompt = prompt;
    let attempt = 0;
    while (true) {
      let sawAgentActivity = false;
      try {
        const result = await runCodex(retryPrompt, {
          cwd: opts.cwd,
        model: resolvedModel,
        inputTokenLimit: opts.inputTokenLimit || null,
        effort: opts.effort || null,
        multiAgentMode: opts.multiAgentMode || null,
        provider: opts.provider || null,
          onEvent: (event) => {
            if (hasAgentActivity(event)) sawAgentActivity = true;
            opts.onEvent?.(event);
          },
          shouldStop: opts.shouldStop || null,
          resumeSessionId,
          signal: opts.signal || null,
          timeoutMs: opts.timeoutMs,
          addDirs: opts.addDirs || [],
          mcpConfig: opts.mcpConfig || null,
          permissionMode: opts.permissionMode,
          threadPermissionMode: opts.threadPermissionMode,
          onSteerReady: opts.onSteerReady || null,
        });
        if (!result || !result.isError) return result;
        const resultError = new Error(`${engineLabel} 执行失败: ${String(result.result || result.raw || '').slice(-1000)}`);
        if (!codexRetryKind(resultError)) return result;
        resultError.sessionId = result.sessionId || resumeSessionId;
        resultError.partialResult = result.result || '';
        resultError.hadToolActivity = result.hadToolActivity;
        throw resultError;
      } catch (error) {
        const retryKind = codexRetryKind(error);
        if (!retryKind) throw error;
        const transientRetryDisabled = typeof opts.disableTransientRetry === 'function'
          ? opts.disableTransientRetry()
          : opts.disableTransientRetry;
        if (transientRetryDisabled) throw error;
        if (sawAgentActivity) attempt = 0;
        attempt += 1;
        if (attempt > MAX_RETRY_ATTEMPTS) throw attachRetryReason(error, opts);

        if (error.sessionId) resumeSessionId = error.sessionId;
        if (!resumeSessionId && (error.hadToolActivity || String(error.partialResult || '').trim())) throw error;
        if (resumeSessionId) {
          retryPrompt = `刚才的执行因临时请求错误中断。请继续完成下面的原始任务，不要重复已经完成的操作。\n\n${prompt}`;
        }
        const delayMs = codexRetryDelay(error, attempt);
        emitRetryNotice(opts, {
          engine: normalizedEngine, retryKind, delayMs, attempt, sessionId: resumeSessionId, error,
        });
        await waitForCodexRetry(delayMs, opts.signal || null);
      }
    }
  }
  if (normalizedEngine === ENGINE.DEEPSEEK) {
    let attempt = 0;
    let resumeSessionId = opts.resumeSessionId;
    let retryPrompt = prompt;
    while (true) {
      let sawAgentActivity = false;
      try {
        return await callDeepSeek(retryPrompt, {
          ...opts,
          resumeSessionId,
          model: resolvedModel,
          onEvent: (event) => {
            if (hasAgentActivity(event)) sawAgentActivity = true;
            opts.onEvent?.(event);
          },
        });
      } catch (error) {
        const retryKind = codexRetryKind(error);
        const transientRetryDisabled = typeof opts.disableTransientRetry === 'function'
          ? opts.disableTransientRetry()
          : opts.disableTransientRetry;
        if (!retryKind || transientRetryDisabled) throw error;
        if (error.sessionId) resumeSessionId = error.sessionId;
        if (!resumeSessionId && (error.hadToolActivity || String(error.partialResult || '').trim())) throw error;
        if (sawAgentActivity) attempt = 0;
        attempt += 1;
        if (attempt > MAX_RETRY_ATTEMPTS) throw attachRetryReason(error, opts);
        if (resumeSessionId) retryPrompt = `刚才的执行因临时请求错误中断。请根据已保存的工具结果继续完成原始任务，不要重复已经完成的操作。\n\n${prompt}`;
        const delayMs = codexRetryDelay(error, attempt);
        emitRetryNotice(opts, { engine: normalizedEngine, retryKind, delayMs, attempt, sessionId: resumeSessionId, error });
        await waitForCodexRetry(delayMs, opts.signal || null);
      }
    }
  }
  if (normalizedEngine === ENGINE.CODEBUDDY) {
    return callClaudeStyleWithRetry(ENGINE.CODEBUDDY, prompt, { ...opts, model: resolvedModel });
  }
  return callClaudeWithRetry(prompt, { ...opts, model: resolvedModel });
}

function hasAgentActivity(event) {
  if (!event || typeof event !== 'object') return false;
  if (event.type === 'assistant') return true;
  return event.type === 'system' && event.kind === 'tool';
}

function canFallbackFromHeadroom({ error, result, sawAgentActivity, signal }) {
  if (sawAgentActivity || signal?.aborted) return false;
  if (/^aborted$/i.test(String(error?.message || ''))) return false;
  if (String(error?.partialResult || '').trim()) return false;
  return !!error || !!result?.isError;
}

async function callEngine(engine, prompt, opts = {}) {
  const normalizedEngine = assertEngineEnabled(engine);
  const config = loadConfig();
  const runtime = resolveModelRuntime(config, normalizedEngine, opts.model);
  let provider = normalizedEngine === ENGINE.CODEBUDDY ? null : (opts.provider || runtime.provider);
  let codexConfig = null;
  const proxies = [];
  let headroomSession = null;
  let gatewayErrorCount = 0;
  let reportGatewayError = null;
  let lastGatewayError = null;

  if (provider) {
    const configuredProviders = opts.provider
      ? [opts.provider]
      : (runtime.providers?.length ? runtime.providers : [provider]);
    let failoverCandidates = [];
    try {
      const electron = require('electron');
      failoverCandidates = configuredProviders.map((candidate) => ({
        ...candidate,
        apiKey: getProviderApiKey(candidate.id, electron.safeStorage),
      }));
    } catch (_) {}
    if (!failoverCandidates.length) failoverCandidates = [{ ...provider, apiKey: '' }];
    if (config.jdGateway?.autoFailover === false) failoverCandidates = failoverCandidates.slice(0, 1);
    let apiKey = failoverCandidates[0]?.apiKey || '';
    provider = {
      ...provider,
      apiKey,
      autoFailover: config.jdGateway?.autoFailover !== false,
      failoverCandidates,
    };
    // JoyCode 网关 provider：用本地代理替代直连
    if (provider.source === MODEL_SOURCE.JOYCODE_GATEWAY) {
      const gatewayModels = (config.joycodeGateway?.modelCount > 0
        ? config.jdGateway?.authorizedModels?.filter((m) => m.source === MODEL_SOURCE.JOYCODE_GATEWAY).map((m) => m.target)
        : []);
      const gatewayAdapter = await startJoyCodeGatewayProxy({
        models: gatewayModels,
        onError: (error) => {
          gatewayErrorCount += 1;
          lastGatewayError = {
            statusCode: error.statusCode || null,
            message: error.publicMessage || error.message || '',
            at: Date.now(),
          };
          if (error.code === JOYCODE_AUTH_ERROR.CODE) reportGatewayError?.(error);
          else if (gatewayErrorCount >= 2) reportGatewayError?.(new Error(error.publicMessage || error.message));
        },
      });
      proxies.push(gatewayAdapter);
      apiKey = gatewayAdapter.apiKey;
      const gatewayProtocol = normalizedEngine === ENGINE.CLAUDE && /^claude(?:[-\s]|$)/i.test(runtime.model || '')
        ? PROVIDER_PROTOCOL.ANTHROPIC
        : runtime.profile?.protocol || provider.protocol;
      provider = {
        ...provider,
        baseUrl: gatewayAdapter.baseUrl,
        apiKey,
        protocol: gatewayProtocol,
        requiresOpenAIAuth: false,
        autoFailover: false,
        failoverCandidates: [{
          ...provider,
          baseUrl: gatewayAdapter.baseUrl,
          apiKey,
          protocol: gatewayProtocol,
          requiresOpenAIAuth: false,
        }],
      };
    }
    if (isCodexProtocolEngine(normalizedEngine)) {
      codexConfig = {
        id: provider.id,
        label: provider.label,
        baseUrl: provider.baseUrl,
        requiresOpenAIAuth: provider.requiresOpenAIAuth,
        ephemeralAuth: provider.source === MODEL_SOURCE.JOYCODE_GATEWAY,
        apiKey,
      };
    }
    const localProvider = (adapter, protocol) => ({
      id: `adapter-${provider.id || normalizedEngine}`,
      label: provider.label || provider.id || normalizedEngine,
      baseUrl: adapter.baseUrl,
      protocol,
      autoFailover: false,
    });
    if (normalizedEngine === ENGINE.CLAUDE) {
      if (provider.protocol === PROVIDER_PROTOCOL.ANTHROPIC) {
        if (provider.source !== MODEL_SOURCE.JOYCODE_GATEWAY) {
          const adapter = await startAnthropicCompatibilityProxy(provider, apiKey);
          proxies.push(adapter);
          provider = { ...provider, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey };
        }
      } else if (provider.protocol === PROVIDER_PROTOCOL.OPENAI_CHAT) {
        const adapter = await startAnthropicChatProxy(provider, apiKey);
        proxies.push(adapter);
        provider = { ...provider, protocol: PROVIDER_PROTOCOL.ANTHROPIC, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey };
      } else if (provider.protocol === PROVIDER_PROTOCOL.OPENAI_RESPONSES) {
        const responsesAdapter = await startChatResponsesProxy(provider, apiKey);
        proxies.push(responsesAdapter);
        const anthropicAdapter = await startAnthropicChatProxy(
          localProvider(responsesAdapter, PROVIDER_PROTOCOL.OPENAI_CHAT),
          responsesAdapter.apiKey,
        );
        proxies.push(anthropicAdapter);
        provider = { ...provider, protocol: PROVIDER_PROTOCOL.ANTHROPIC, baseUrl: anthropicAdapter.baseUrl, apiKey: anthropicAdapter.apiKey };
      }
    } else if (isCodexProtocolEngine(normalizedEngine)) {
      if (provider.protocol === PROVIDER_PROTOCOL.ANTHROPIC) {
        const anthropicAdapter = await startChatAnthropicProxy(provider, apiKey);
        proxies.push(anthropicAdapter);
        const responsesAdapter = await startResponsesChatProxy(
          localProvider(anthropicAdapter, PROVIDER_PROTOCOL.OPENAI_CHAT),
          anthropicAdapter.apiKey,
        );
        proxies.push(responsesAdapter);
        provider = { ...provider, protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES, baseUrl: responsesAdapter.baseUrl, apiKey: responsesAdapter.apiKey };
      } else if (provider.protocol === PROVIDER_PROTOCOL.OPENAI_CHAT) {
        const adapter = await startResponsesChatProxy(provider, apiKey);
        proxies.push(adapter);
        provider = { ...provider, protocol: PROVIDER_PROTOCOL.OPENAI_RESPONSES, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey };
      } else if (provider.protocol === PROVIDER_PROTOCOL.OPENAI_RESPONSES) {
        const adapter = await startResponsesCompatibilityProxy(provider, apiKey);
        proxies.push(adapter);
        provider = { ...provider, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey };
      }
    } else if (normalizedEngine === ENGINE.DEEPSEEK) {
      if (provider.protocol === PROVIDER_PROTOCOL.ANTHROPIC) {
        const adapter = await startChatAnthropicProxy(provider, apiKey);
        proxies.push(adapter);
        provider = { ...provider, protocol: PROVIDER_PROTOCOL.OPENAI_CHAT, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey, autoFailover: false, failoverCandidates: undefined };
      } else if (provider.protocol === PROVIDER_PROTOCOL.OPENAI_RESPONSES) {
        const adapter = await startChatResponsesProxy(provider, apiKey);
        proxies.push(adapter);
        provider = { ...provider, protocol: PROVIDER_PROTOCOL.OPENAI_CHAT, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey, autoFailover: false, failoverCandidates: undefined };
      }
      const adapter = await startChatCompatibilityProxy(provider, provider.apiKey || apiKey);
      proxies.push(adapter);
      provider = { ...provider, baseUrl: adapter.baseUrl, apiKey: adapter.apiKey };
    }
    // 直连本地代理的 token 是每个任务临时生成的，降级直连时改用进程 env_key，
    // 避免多个并发任务把不同的 localToken 写进同一个共享钥匙串账号。
    if (isCodexProtocolEngine(normalizedEngine) && proxies.length > 0) {
      provider = { ...provider, ephemeralAuth: true };
    }
  }

  const directProvider = provider;

  if (config.headroom?.enabled
    && normalizedEngine !== ENGINE.DEEPSEEK
    && normalizedEngine !== ENGINE.CODEBUDDY
    && provider?.source !== MODEL_SOURCE.JOYCODE_GATEWAY) {
    try {
      headroomSession = await headroom.acquire(config.headroom, {
        engine: normalizedEngine,
        upstreamUrl: provider?.baseUrl || (normalizedEngine === ENGINE.CLAUDE
          ? process.env.ANTHROPIC_BASE_URL || ''
          : process.env.OPENAI_BASE_URL || ''),
      });
      if (headroomSession) {
        provider = {
          ...(provider || {}),
          id: `headroom-${provider?.id || normalizedEngine}`,
          label: `Headroom · ${provider?.label || normalizedEngine}`,
          protocol: normalizedEngine === ENGINE.CLAUDE
            ? PROVIDER_PROTOCOL.ANTHROPIC
            : PROVIDER_PROTOCOL.OPENAI_RESPONSES,
          baseUrl: headroomSession.baseUrl,
          apiKey: provider?.apiKey || (isCodexProtocolEngine(normalizedEngine) ? process.env.OPENAI_API_KEY || '' : ''),
          requiresOpenAIAuth: isCodexProtocolEngine(normalizedEngine) && !provider && !process.env.OPENAI_API_KEY,
          enableToolSearch: normalizedEngine === ENGINE.CLAUDE,
        };
        if (isCodexProtocolEngine(normalizedEngine)) {
          codexConfig = {
            id: provider.id,
            label: provider.label,
            baseUrl: provider.baseUrl,
            requiresOpenAIAuth: provider.requiresOpenAIAuth,
            apiKey: codexConfig?.apiKey || provider.apiKey || '',
          };
        }
      }
    } catch (error) {
      console.warn(`[headroom] 启动失败，已降级为直连：${error.message}`);
    }
  }

  let result;
  try {
    if (provider && codexConfig) provider = { ...provider, codexConfig };
    let sawHeadroomActivity = false;
    const headroomOptions = headroomSession ? {
      ...opts,
      disableTransientRetry: () => !sawHeadroomActivity,
      onEvent: (event) => {
        if (hasAgentActivity(event)) sawHeadroomActivity = true;
        opts.onEvent?.(event);
      },
      onSteerReady: typeof opts.onSteerReady === 'function' ? (send) => opts.onSteerReady(
        typeof send === 'function' ? (message) => {
          sawHeadroomActivity = true;
          return send(message);
        } : send,
      ) : null,
    } : opts;

    let headroomError = null;
    try {
      result = await callEngineResolved(normalizedEngine, prompt, {
        ...headroomOptions,
        model: runtime.model,
        inputTokenLimit: opts.inputTokenLimit || runtime.profile?.inputTokenLimit || null,
        provider,
        getGatewayError: () => (lastGatewayError && Date.now() - lastGatewayError.at < 2 * 60 * 1000 ? lastGatewayError : null),
        subscribeUpstreamError: normalizedEngine === ENGINE.CLAUDE && provider?.source === MODEL_SOURCE.JOYCODE_GATEWAY
          ? (handler) => {
            reportGatewayError = handler;
            return () => { if (reportGatewayError === handler) reportGatewayError = null; };
          }
          : null,
      });
    } catch (error) {
      headroomError = error;
    }

    if (headroomSession && canFallbackFromHeadroom({
      error: headroomError,
      result,
      sawAgentActivity: sawHeadroomActivity,
      signal: opts.signal,
    })) {
      const reason = headroomError?.message || result?.result || '请求失败';
      console.warn(`[headroom] 请求失败，已降级为直连：${String(reason).slice(-1000)}`);
      await headroomSession.discard();
      headroomSession = null;
      opts.onEvent?.({
        type: 'system',
        subtype: 'status',
        engine: normalizedEngine,
        kind: 'think',
        label: 'Headroom 请求失败，已自动切换为直连',
      });
      result = await callEngineResolved(normalizedEngine, prompt, {
        ...opts,
        model: runtime.model,
        inputTokenLimit: opts.inputTokenLimit || runtime.profile?.inputTokenLimit || null,
        provider: directProvider,
      });
    } else if (headroomError) {
      throw headroomError;
    }
  } finally {
    if (headroomSession) await headroomSession.close();
    for (const adapter of [...proxies].reverse()) await adapter.close();
  }

  const modelUsage = result && result.modelUsage && typeof result.modelUsage === 'object'
    ? Object.entries(result.modelUsage)
    : [];
  const usageEntries = modelUsage.length
    ? modelUsage.map(([model, usage]) => ({ model, usage: normalizeModelUsage(usage) }))
    : [{ model: runtime.model || null, usage: result && result.usage }];
  for (const entry of usageEntries) {
    const tokenBreakdown = usageBreakdown(entry.usage);
    const tokensUsed = usageTotal(entry.usage);
    if (!tokenBreakdown || !tokensUsed) continue;
    audit('model_usage', {
      engine: normalizedEngine,
      model: entry.model,
      tokensUsed,
      tokenBreakdown,
    });
  }
  return result;
}

// 在目录里跑一条命令，返回 {code, stdout, stderr}
// 双重超时：execFile 自带 timeout + Promise 兜底(防子进程 hang 导致回调不触发)
function run(cmd, args, cwd, timeoutMs = 120000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => { if (!settled) { settled = true; resolve(r); } };
    const child = execFile(cmd, args, { cwd, timeout: timeoutMs, env: process.env }, (err, stdout, stderr) => {
      finish({ code: err ? (err.code || 1) : 0, stdout: stdout || '', stderr: stderr || '' });
    });
    // 兜底：超时后强杀并返回，防止永久挂起
    const hard = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {}
      finish({ code: 124, stdout: '', stderr: `命令超时被强杀(${timeoutMs + 5000}ms): ${cmd}` });
    }, timeoutMs + 5000);
    hard.unref && hard.unref();
  });
}

// 执行前准备工作区：按需切分支 + sync codegraph 索引。
// 返回 { steps: [...], hasCodegraph }。若遇到未提交改动等风险，抛错中止。
// workdir 覆盖 project.path（用于 backup 副本目录）
// onStep(text)：每完成一步实时上报（用于 UI 分阶段进度）
async function prepareWorkspace(project, decision, workdir, onStep) {
  const cwd = workdir || project.path;
  if (project.requirement) {
    if (project.discussionOnly) return { steps: [], hasCodegraph: false };
    require('./requirement-workspaces').verifyWorkspace(project.requirement, cwd);
    const entries = project.requirement.workspaces?.length ? project.requirement.workspaces : [project.requirement];
    if (decision.targetBranch && !entries.some((item) => item.branch === decision.targetBranch)) throw new Error('目标分支与需求绑定不一致');
  }
  const steps = [];
  const pushStep = (text) => { steps.push(text); if (onStep) { try { onStep(text); } catch (e) {} } };

  // 1. 需要切分支（仅 front-utils 这类分支即插件的库）
  if (decision.targetBranch && !project.requirement) {
    const cur = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    const curBranch = cur.stdout.trim();
    if (curBranch === decision.targetBranch) {
      pushStep(`已在目标分支「${decision.targetBranch}」，无需切换`);
    } else {
      // 有未提交改动就中止，绝不硬切/stash（用户选择：中止提醒）
      const st = await run('git', ['status', '--porcelain'], cwd);
      if (st.stdout.trim()) {
        throw new Error(
          `目标项目有未提交改动，为避免切分支冲突已中止。\n` +
          `  项目: ${cwd}\n  当前分支: ${curBranch} → 需切到: ${decision.targetBranch}\n` +
          `  请先手动提交或 stash 这些改动，再重试：\n${st.stdout.trim().split('\n').map(l => '    ' + l).join('\n')}`
        );
      }
      const co = await run('git', ['checkout', decision.targetBranch], cwd);
      if (co.code !== 0) {
        throw new Error(`切换分支失败: git checkout ${decision.targetBranch}\n${co.stderr.trim()}`);
      }
      pushStep(`已从「${curBranch}」切换到「${decision.targetBranch}」`);
    }
  }

  // 2. sync codegraph 索引（让图谱对齐当前工作区文件；分支切换后尤其必要）
  const hasCodegraph = fs.existsSync(path.join(cwd, '.codegraph'));
  if (hasCodegraph) {
    const sync = await run('codegraph', ['sync', cwd, '--quiet'], cwd, 90000);
    if (sync.code === 0) {
      pushStep('codegraph 索引已同步到当前文件状态');
    } else {
      // sync 失败不阻断任务，只降级提示（图谱可能略旧）
      pushStep(`⚠️ codegraph sync 失败(不阻断任务，图谱可能略旧): ${sync.stderr.trim().slice(0, 120)}`);
    }
  }

  return { steps, hasCodegraph };
}

// 读取全局/仓库记忆并拼成提示。embedding 检索是启动前的主要耗时，调用方应尽早启动、
// 与 prepareWorkspace 并行执行；耗时写入 audit 日志，便于排查“为什么还没拉起 codex”。
async function loadMemoryHints(project, workdir, currentRequest, opts, onStage) {
  const startedAt = Date.now();
  let globalMemoryHint = '';
  let projectMemoryHint = '';
  let hitCount = 0;
  let projectMarkHint = '[[MEMORY: 一句话]]（或加类别 [[MEMORY:坑| 一句话]]）';
  try {
    const M = require('./memory');
    const repositoryScopes = M.repositoryMemoryScopes(project, workdir, [opts.memoryFile]);
    const scopes = M.relevantRepositoryScopes(repositoryScopes, opts.memoryRequest || currentRequest);
    if (repositoryScopes.length > 1) {
      projectMarkHint = `[[MEMORY:仓库:仓库名| 一句话]]，按实际改动分开记录；可选仓库：${repositoryScopes.map((item) => item.name).join('、')}。无法确定归属时不要写`;
    } else if (!scopes.length) {
      projectMarkHint = '仅在实际改动的 Git 仓库可确认时使用 [[MEMORY:仓库:仓库名| 一句话]]，否则不记录项目记忆';
    }
    const memoryContext = await M.readMemoryContextHybrid(null, currentRequest, scopes);
    hitCount = memoryContext.hits.length;
    const glob = stripMemoryDates(memoryContext.global);
    if (glob) globalMemoryHint = `\n\n🌐 全局经验(跨项目通用，供参考)：\n${glob}`;
    const mem = stripMemoryDates(memoryContext.project);
    const memoryLabel = repositoryScopes.length > 1 && scopes.length === 1 ? scopes[0].name : (project.requirement || repositoryScopes.length > 1 ? '相关仓库' : '本项目');
    if (mem) projectMemoryHint = `\n\n📌 ${memoryLabel}历史记忆(过往任务积累的约定/坑/待办/需求↔分支，供参考)：\n${mem}`;
    else if (!opts.scaffold && scopes.length) projectMemoryHint = `\n\n本轮未命中仓库历史记忆。完成任务后，可按实际仓库记录有用的技术栈、启动/构建方式或关键约定。`;
    if (memoryContext.hits.length && onStage) {
      onStage('memory_hit', {
        count: memoryContext.hits.length,
        items: memoryContext.hits.map((item) => ({ scope: item.scope, line: item.line, score: item.score })),
      });
    }
  } catch (e) {
    // 记忆检索失败不阻断任务，但要留下具体原因，避免“启动慢/没记忆”被静默吞掉。
    audit('dispatch_memory_failed', { project: project.id, error: e && e.message ? e.message : String(e) });
  }
  const memoryHint = `${globalMemoryHint}${projectMemoryHint}`;
  const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
  return {
    memoryHint,
    globalMemoryHint,
    projectMemoryHint,
    projectMarkHint,
    globalMemoryHash: hash(globalMemoryHint),
    projectMemoryHash: hash(projectMemoryHint),
    hitCount,
    durationMs: Date.now() - startedAt,
  };
}

// 在目标项目目录里拉起 subAgent 执行任务（内部实现，无总超时）
// decision: route() 的返回；opts: { permissionMode, timeoutMs, scaffold, workdir }
async function dispatchInner(decision, opts = {}) {
  const permissionMode = decision.project?.discussionOnly ? PERMISSION_MODE.READ_ONLY : normalizePermissionMode(opts.permissionMode, DEFAULT_PERMISSION_MODE);
  const assistantServer = permissionMode === PERMISSION_MODE.FULL_ACCESS ? opts.mcpServers?.[GLOBAL_ASSISTANT_SERVER] : null;
  const delegationHint = globalAssistantHint(assistantServer, process.platform, opts.dispatchedConversations);
  // 新建应用(脚手架)分支：在 createIn 目录执行创建命令，不走现有项目那套准备流程
  if (opts.scaffold && decision.scaffoldRule) {
    const r = decision.scaffoldRule;
    if (!fs.existsSync(r.createIn)) throw new Error(`脚手架目标目录不存在: ${r.createIn}`);
    const prompt = `${decision.taskDescription}

请用脚手架创建这个新应用：
- 在目录 ${r.createIn} 下创建
- 执行命令：${r.command}
- 参考文档：${r.doc}（可用 WebFetch 读取文档了解 create 的交互参数）

按文档完成创建流程，创建后简要说明生成了什么、目录名是什么。涉及京东内外部系统操作时优先使用 o2。${delegationHint}`;
    const scaffoldStage = typeof opts.onStage === 'function' ? opts.onStage : null;
    const res = await callEngine(opts.engine, prompt, {
    cwd: r.createIn,
    model: opts.model || null,
    effort: opts.effort || null,
    multiAgentMode: opts.multiAgentMode || null,
    mcpConfig: assistantServer ? JSON.stringify({ mcpServers: { [GLOBAL_ASSISTANT_SERVER]: assistantServer } }) : null,
    streamJson: true,
      onEvent: scaffoldStage ? (evt) => {
        for (const act of describeEvents(evt)) scaffoldStage('activity', act);
      } : null,
      permissionMode: normalizePermissionMode(opts.permissionMode),
      signal: opts.signal || null,
      timeoutMs: resolveEngineIdleTimeout({ timeoutMs: opts.timeoutMs, scaffold: true }),
    });
    return {
      scaffold: decision.scaffold,
      cwd: r.createIn,
      permissionMode: normalizePermissionMode(opts.permissionMode),
      output: cleanDegradedWords(res.result),
      sessionId: res.sessionId,
      isError: res.isError,
    };
  }

  const project = decision.project;
  if (!project) throw new Error('没有匹配到项目，无法调度');
  // 实际工作目录：opts.workdir(backup 副本) 优先，否则用项目主目录
  const workdir = opts.workdir || project.path;
  if (!fs.existsSync(workdir)) {
    throw new Error(`工作目录不存在: ${workdir}`);
  }

  // 执行前准备：切分支(按需) + sync 索引。有风险会在此抛错中止。
  const rawOnStage = typeof opts.onStage === 'function' ? opts.onStage : null;
  let engineStartedAt = 0;
  let engineSessionReported = false;
  const onStage = rawOnStage ? (stage, detail) => {
    if (stage === 'session' && engineStartedAt && !engineSessionReported) {
      engineSessionReported = true;
      audit('engine_session_started', {
        project: project.id,
        engine: opts.engine,
        startMs: Date.now() - engineStartedAt,
        resumed: !!opts.resumeSessionId,
      });
    }
    rawOnStage(stage, detail);
  } : null;
  const currentRequest = decision.originalRequest || decision.taskDescription;
  // 记忆检索(embedding 约 1-3s)与工作区准备互不依赖，并行执行，避免串行累加启动耗时。
  const startedAt = Date.now();
  const memoryHintsPromise = loadMemoryHints(project, workdir, currentRequest, opts, onStage);
  const prep = await prepareWorkspace(project, decision, workdir, (step) => {
    if (onStage) onStage('preparing', { step });
  });
  const prepDurationMs = Date.now() - startedAt;

  // 权限策略由会话设置决定，不随任务分类改变：
  // - 只读：只读工具白名单（含 codegraph MCP）
  // - 工作区写入：允许改文件，危险 Bash 仍禁；完全访问不附加黑名单
  const READONLY_ALLOWED = [
    'Read', 'Grep', 'Glob',
    'mcp__codegraph',                 // 通配放行整个 codegraph server（只读）
    'Bash(git status:*)', 'Bash(git log:*)', 'Bash(git diff:*)', 'Bash(git branch:*)',
    'Bash(ls:*)', 'Bash(cat:*)', 'Bash(grep:*)', 'Bash(find:*)', 'Bash(wc:*)',
    'Bash(node -c:*)', 'Bash(node --check:*)',   // 只读：语法自查
    'Bash(codegraph:*)',
  ];
  const WRITE_DISALLOWED = [
    'Bash(rm:*)', 'Bash(git push:*)', 'Bash(git reset:*)', 'Bash(git checkout:*)',
  ];
  // 合并任务：放行 checkout/merge/push(用户已确认要合并到预发)，但仍禁 rm/reset
  const MERGE_DISALLOWED = [
    'Bash(rm:*)', 'Bash(git reset:*)',
  ];

  const allowMerge = !!opts.allowMerge && !project.requirement;
  // 权限只取会话设置；任务分类仅用于分支提示和空闲超时。
  const threadPermissionMode = permissionMode;
  const isReadonly = permissionMode === PERMISSION_MODE.READ_ONLY;
  const isWriteTask = !!decision.isWrite || allowMerge;
  const bypass = permissionMode === PERMISSION_MODE.FULL_ACCESS;
  const taskType = String(decision.taskType || '');
  const descText = String(decision.taskDescription || '') + ' ' + taskType;
  const wantDeco = wantsDeco(`${descText} ${String(decision.originalRequest || '')}`);
  const decoMcp = wantDeco ? getDecoMcpServer(opts.engine, { cwd: workdir }) : null;
  // codegraph:只在"看/改代码"(taskType=code 改代码 / query 只读查代码)时挂;纯操作外部系统(external)不挂。
  const wantCodegraph = taskType === 'code' || taskType === 'query';
  // 桌面操作与网页操作分开：明确要操作电脑/应用时不再自动挂内置浏览器，避免两个 MCP 抢同一任务。
  const computerUseRequested = getComputerUsePreference(taskType, decision.taskDescription, opts.forceComputerUse === true);
  const browserMcpPreference = getBrowserMcpPreference(taskType, decision.taskDescription);
  const browserTaskRequested = BROWSER_TASK_PATTERN.test(String(decision.taskDescription || ''));
  const builtInBrowserEnabled = loadConfig().builtInBrowserEnabled !== false;
  const computerUseEnabled = loadConfig().computerUse?.enabled === true;
  // 浏览器访问默认：本地页面用内置浏览器（DOM ref），真实网页用电脑操作（AX ref、复用登录态）。
  // 已明确是桌面应用任务（含 /computer）时不再判断浏览器通道，避免两套提示互相干扰。
  const browserAccess = computerUseRequested ? null : getBrowserAccessPreference(taskType, decision.taskDescription, {
    computerUseEnabled,
    computerReady: computerUseEnabled && !!getBuiltInComputerUseMcpServer(),
    builtinBrowserEnabled: builtInBrowserEnabled,
  });
  const wantChrome = !computerUseRequested && (browserAccess === 'chrome'
    || (browserAccess === 'builtin' && browserTaskRequested && !builtInBrowserEnabled));
  const builtInBrowserMcp = !computerUseRequested && browserMcpPreference === 'msg-agent-browser' && builtInBrowserEnabled && !wantChrome
    ? getBuiltInBrowserMcpServer({ allowInactive: true })
    : null;
  // 真实网页任务即使没有明确说“电脑操作”，也挂上电脑操作 MCP 作为浏览器主通道。
  const needComputerMcp = !!computerUseRequested || browserAccess === 'computer';
  const builtInComputerUseMcp = needComputerMcp && computerUseEnabled
    ? getBuiltInComputerUseMcpServer()
    : null;
  // wantShot 是更窄的"明确要截图/看效果"判断:触发对应浏览器的截图引导提示。
  const wantShot = /截图|截屏|看效果|看看效果|预览|screenshot|效果图/i.test(descText);
  // joyspace:消息里带 joyspace 链接(joyspace.jd.com)或明确要读写 joyspace/京空间文档时,引导用 webcli(见下方 joyspaceHint)。
  const wantJoyspace = /joyspace\.jd\.com|joyspace|京空间/i.test(descText);
  // MCP 挂载(strict 模式下只有这里声明的才生效)。各自按场景挂 + 调用方显式传入的(优先级最高,覆盖同名)。
  const mcpServers = {
    ...(wantCodegraph ? { codegraph: MCP_DEFS.codegraph } : {}),
    ...(decoMcp ? { [DECO_SERVER_NAME]: decoMcp } : {}),
    ...(wantChrome ? { 'chrome-devtools': MCP_DEFS['chrome-devtools'] } : {}),
    ...(builtInBrowserMcp ? { 'msg-agent-browser': builtInBrowserMcp } : {}),
    ...(builtInComputerUseMcp ? { 'msg-agent-computer': builtInComputerUseMcp } : {}),
    ...(opts.mcpServers || {}),
  };
  if (!bypass) delete mcpServers[GLOBAL_ASSISTANT_SERVER];
  const mcpConfig = Object.keys(mcpServers).length ? JSON.stringify({ mcpServers }) : null;
  // 只读白名单:基础 + 各 MCP 按场景 + 调用方额外工具。
  // 写模式 allowedTools=[] 表示"全放行走黑名单",绝不能往里 push(否则退化成只允许这几个)。
  const allowedTools = isReadonly
    ? [...READONLY_ALLOWED,
       ...(wantCodegraph ? ['mcp__codegraph'] : []),
       ...(decoMcp ? [`mcp__${DECO_SERVER_NAME}`] : []),
       ...(wantChrome ? ['mcp__chrome-devtools'] : []),
       ...(builtInBrowserMcp ? ['mcp__msg-agent-browser'] : []),
       ...(builtInComputerUseMcp ? ['mcp__msg-agent-computer'] : []),
       // JoySpace 走 webcli(浏览器登录态);open 用于登录失效时打开登录页让用户登录。
       ...(wantJoyspace ? ['WebFetch', 'Bash(webcli:*)', 'Bash(open:*)'] : []),
       ...(opts.extraReadonlyTools || [])]
    : [];
  // bypass 放行一切；合并任务用精简黑名单(仅禁 rm/reset)；否则写任务禁 rm/push/reset/checkout
  const disallowedTools = (isReadonly || bypass) ? [] : (allowMerge ? MERGE_DISALLOWED : WRITE_DISALLOWED);
  const contextMode = opts.contextMode || (opts.resumeSessionId ? CONTEXT_MODE.RESUME : CONTEXT_MODE.BOOTSTRAP);
  const previousContextState = opts.sessionContext || {};

  // 分支已由 dispatcher 切好，subAgent 无需再切；仅在切了分支时告知它当前在哪个分支
  const branchHint = project.requirement
    ? (project.discussionOnly ? `\n【需求：${project.requirement.title}】本会话仅讨论方案，不修改文件或切换分支。` : `\n【需求：${project.requirement.title}】仅在当前工作目录工作。各仓库已绑定分支：${(project.requirement.workspaces?.length ? project.requirement.workspaces : [project.requirement]).map((item) => `${item.name || item.repoPath || '当前仓库'}=${item.branch}`).join('、')}。不要切换、新建分支，或改动其他工作区。`)
    : decision.targetBranch
    ? `\n\n（工作区已切到分支「${decision.targetBranch}」，请勿再切分支。）`
    : '';

  // 新建分支纪律(始终注入)：基于 origin/master 最新提交创建，但禁止跟踪远端 master
  const newBranchHint = `\n\n【新建分支纪律】如果本任务需要新建分支(创建版本分支/切新分支)：`
    + `必须先 \`git fetch origin\`，再基于 \`origin/master\` 最新提交创建分支，但严禁把新分支的 upstream/跟踪分支设为 \`origin/master\`。`
    + `唯一允许的创建命令是 \`git checkout --no-track -b <名字> origin/master\`，其中 \`--no-track\` 不得省略。`
    + `创建后必须确认新分支没有 upstream；若误关联，立即执行 \`git branch --unset-upstream\`。不要从当前分支或本地可能落后的 master 切。`
    + `分支命名：需求用 \`feature/需求概述\`、bug 修复用 \`fix/缺陷概述\`，名字只描述本分支目标、不要拼来源分支名。`;

  // 合并任务纪律(用户已确认合并到预发)：分支名从对话/项目记忆判断，受控执行、每步可停
  let devHint = '';
  if (allowMerge) {
    devHint = `\n\n【合并到预发（用户已确认要合并）】功能分支与预发分支名请从本次对话或「本项目历史记忆」判断；若判断不出，用 [[NEEDS_INPUT: 请告诉我要把哪个功能分支合并到哪个预发分支]] 停下问我。确认分支后按顺序执行，任一步骤出问题都停下用 [[NEEDS_INPUT: ...]] 问我，不要自行决断：\n`
      + `1. git checkout <预发分支>（切到预发分支）\n`
      + `2. git merge <功能分支>（合并功能分支）\n`
      + `3. 若有冲突：不要自动解决，用 [[NEEDS_INPUT: 合并 <功能分支> 到 <预发分支> 有冲突，冲突文件：<列出>，请问如何解决]] 停下等我；\n`
      + `4. 若无冲突：先不要 push，用 [[NEEDS_INPUT: 已合并到 <预发分支> 无冲突，确认推送到 origin/<预发分支> 部署预发吗？]] 停下等我确认；\n`
      + `5. 我确认后你才 git push origin <预发分支>。`;
  }

  const codegraphHint = prep.hasCodegraph
    ? '\n\n💡 本项目已建 codegraph 代码图谱且已同步到最新：排查/定位代码时优先用 codegraph 工具(codegraph_context 查任务相关代码、codegraph_trace 追调用链、codegraph_impact 评估改动影响)，比 grep/逐个读文件更快更准。'
    : '';

  // 若项目有 runAccess 规则 / platform 平台，透传说明给 subAgent
  let runAccessHint = '';
  let platformHint = '';
  const joyCodeHint = buildJoyCodeHint(workdir);
  try {
    const reg = loadRegistry();
    if (project.runAccess && project.runAccess.type) {
      const note = (reg.runAccessTypes && reg.runAccessTypes[project.runAccess.type]) || '';
      if (note) runAccessHint = `\n\n🌐 本项目运行/浏览器验证时的访问规则：${note}`;
    }
    if (project.platform && reg.platforms && reg.platforms[project.platform]) {
      const p = reg.platforms[project.platform];
      const points = (p.keyPoints || []).map((x) => `  - ${x}`).join('\n');
      platformHint = `\n\n🛠️ 本项目基于 ${p.name} 平台开发：${p.summary}\n关键规范：\n${points}`;
    }
  } catch (e) { /* 读注册表失败则跳过提示 */ }

  // 持久化记忆：全局经验 + 本项目知识拼进提示；项目无记忆时提示 subAgent 摸底(E1 冷启动)
  // 上面已与工作区准备并行启动，这里只等待结果。
  const {
    memoryHint,
    globalMemoryHint,
    projectMemoryHint,
    projectMarkHint,
    globalMemoryHash,
    projectMemoryHash,
    hitCount: memoryHitCount,
    durationMs: memoryDurationMs,
  } = await memoryHintsPromise;
  const memoryHash = crypto.createHash('sha256').update(memoryHint).digest('hex').slice(0, 16);
  audit('dispatch_prepare', {
    project: project.id,
    engine: opts.engine || null,
    codegraph: !!prep.hasCodegraph,
    prepMs: prepDurationMs,
    memoryMs: memoryDurationMs,
    memoryHits: memoryHitCount,
    overlapped: memoryDurationMs < prepDurationMs,
  });

  // 需求↔分支自主管理(仅写任务且未由上层切分支时)：让 subAgent 从记忆识别/记录需求所在分支，并自主切换
  let reqBranchHint = '';
  if (isWriteTask && !isReadonly && !decision.targetBranch && !project.requirement) {
    reqBranchHint = `\n\n【需求↔分支(自主管理)】本项目可能同时开发多个需求，各自在不同功能分支上：\n`
      + `1. 同一项目会话内追加原需求的任务，默认沿用当前分支和已有改动（含已暂存与未暂存），不要仅因工作区不干净要求暂存、清理或再次确认。\n`
      + `2. 若用户明确要求切换分支，或「本项目历史记忆」里的需求↔分支映射与当前分支不同，先 git status 确认工作区干净再切换；工作区不干净时不要切分支或自动暂存，用 [[NEEDS_INPUT: 说清情况]] 停下问我。确定需求对应分支后用 [[MEMORY:需求| YY 需求对应分支 feature/xxx]] 记录。\n`
      + `3. 若用户明确开启另一个独立需求、却无法判断目标分支，或本次所需文件在当前分支不存在且无法确认正确分支，用 [[NEEDS_INPUT: 说清情况]] 停下问我。`;
  }

  // 附件：把用户选的文件路径列进 prompt，父目录授权给 subAgent(--add-dir)
  // attachments: [{ name, path, size }]（已由上层复制到数据目录副本）
  const attachments = Array.isArray(opts.attachments) ? opts.attachments : [];
  let attachmentHint = '';
  const attachDirs = [];
  if (attachments.length) {
    const lines = attachments.map((a) => `  - ${a.path}`).join('\n');
    attachmentHint = `\n\n📎 用户随本次消息提供了以下文件(图片可直接查看，文本/代码可读取内容)，请结合它们完成任务：\n${lines}`;
    for (const a of attachments) {
      const dir = path.dirname(a.path);
      if (!attachDirs.includes(dir)) attachDirs.push(dir);
    }
  }

  // 浏览器访问方式：本地页面走内置浏览器 DOM ref；真实网页（内网系统/已登录浏览器）走电脑操作 AX ref。
  // 明确禁止用 webcli/o2 的截图识别来浏览网页——每步一张图，几分钟才走一步。
  let browserAccessHint = '';
  if (browserAccess === 'computer' && builtInComputerUseMcp) {
    browserAccessHint = `\n\n🌐 【浏览器访问】本次要访问真实网页：默认用 msg-agent-computer 操作本机已登录的 Chrome（list_apps → get_app_state interactive 拿 ref → click/set_value），复用你现有的登录态和页面。不要用 webcli / o2 的截图识别方式浏览网页（一步一张图，很慢），也不要用 AppleScript/osascript 驱动浏览器。只有目标是本地 dev server / localhost 时才改用内置浏览器 msg-agent-browser。`;
  } else if (browserAccess === 'builtin' && builtInBrowserMcp) {
    browserAccessHint = `\n\n🌐 【浏览器访问】用 msg-agent-browser 操作内置浏览器：browser_list_tabs → browser_get_page_snapshot 拿 ref → browser_click/browser_fill/browser_press_key；页面状态用快照、控制台日志和网络请求判断，不要每一步都截图。不要用 webcli / o2 的截图识别方式浏览网页，也不要用 AppleScript/osascript 驱动浏览器。内置浏览器没有目标站点登录态时，若电脑操作已开启，改用 msg-agent-computer 操作本机 Chrome；未开启就用 [[NEEDS_INPUT: 目标站点需要登录态，是否开启电脑操作来操作本机 Chrome？]] 让用户确认，不要退回 webcli 截图。`;
  }
  let decoHint = '';
  if (wantDeco && decoMcp) {
    decoHint = `\n\n🎨 【Deco 高保真代码】本次任务需要 Deco 能力，已挂载 Deco MCP（server: ${DECO_SERVER_NAME}）。请直接调用 Deco 工具获取高保真/线上代码；不要再声称没有 Deco 工具，也不要用 o2/webcli 猜测或替代。`;
  } else if (wantDeco) {
    const engineLabel = ENGINE_LABELS[normalizeEngine(opts.engine)] || opts.engine;
    decoHint = `\n\n🎨 【Deco 高保真代码】本次任务需要 Deco，但当前引擎 ${engineLabel} 没有可用的 Deco MCP 配置或被禁用。不要假装已经取到 Deco 代码，也不要用 o2/webcli 替代；用 [[NEEDS_INPUT: 当前 ${engineLabel} 会话没有 Deco MCP，是否切换到已登录 Deco 的 Codex/Claude 引擎，或先在引擎配置中启用 Deco？]] 停下问我。`;
  }
  // 截图指令(仅 wantShot):跟随浏览器 MCP 选择，不再自动回退 chrome-devtools。
  let shotHint = '';
  if (wantShot && wantChrome) {
    shotHint = `\n\n📸 【用户要看效果截图】请用 chrome-devtools 工具截取页面效果图：
1. 找到本地已运行的 dev server：优先用户消息里给的端口/URL${runAccessHint ? '(或上面的访问规则)' : ''}；没给就探测常见端口(http://localhost 的 8000/8001/8002/8003/8004、vite 项目 3000/3001/3002、超星默认 8081),用 chrome-devtools 打开能访问的那个。
2. 【重要】不要为截图去装依赖或启动大项目的 dev server(太慢);若探测不到任何在跑的服务,就不截图,直接在结果里说明"未探测到本地服务,请先启动 dev server 或告诉我端口",不要卡住。
3. 导航到与本次改动相关的页面 → 用 wait_for 等页面就绪(networkidle)→ take_screenshot 存为绝对路径的 png 文件。
4. 每截一张,单独用一行输出标记:[[SCREENSHOT:/绝对路径/xxx.png]]。截图仅本地查看，不会自动上传 JoySpace。可截多张(如改动前后/不同页面)。`;
  }
  if (wantShot && browserAccess === 'computer' && builtInComputerUseMcp) {
    shotHint = `\n\n📸 【用户要看效果截图】用 msg-agent-computer 截取真实浏览器/应用画面：
1. 先 list_apps 找到目标浏览器，get_app_state（interactive:true）确认当前页面。
2. 需要视觉验收时再调用 screenshot，不要每一步都截图，更不要靠截图找坐标。
3. 把截图工具返回的 [[SCREENSHOT:...]] 标记原样放进最终结果。`;
  }
  // JoySpace 读写指令(仅 wantJoyspace):统一走 webcli(浏览器登录态),不用任何 MCP。
  if (wantShot && browserAccess === 'builtin' && builtInBrowserMcp) {
    shotHint = `\n\n📸 【用户要看效果截图】请使用 msg-agent-browser 工具操作当前浏览器标签页：
1. 先用 browser_list_tabs 确认当前页面；首次调用会自动打开内置浏览器，不要因为窗口尚未打开而跳过验证。
2. 如果验收的是 msg-agent 产品自身，msg-agent://app 只是当前运行中的实例，不会自动加载工作区的新代码。仅在确认当前实例从本次工作区启动、前端热更新已生效且主进程改动已重启后，才用 browser_open 打开 msg-agent://app 截图；否则不要把旧页面当作改造后效果，说明无法访问本次改动后的版本。
3. 用 browser_get_page_snapshot、browser_get_console_logs 和 browser_get_requests 验证页面状态。
4. 用 browser_take_screenshot 截取关键页面，并把工具返回的 [[SCREENSHOT:...]] 标记原样放进最终结果。`;
  }
  if (wantShot && !computerUseRequested && !wantChrome && !builtInBrowserMcp) {
    shotHint = `\n\n📸 【用户要看效果截图】默认使用内置浏览器，但当前内置浏览器未打开。请告知用户先打开内置浏览器，不要自行改用 chrome-devtools；仅当用户明确指定 Chrome 时才能使用 chrome-devtools。`;
  }

  let computerUseHint = '';
  if (builtInComputerUseMcp) {
    computerUseHint = `\n\n🖱️ 【电脑操作】使用 msg-agent-computer 工具操作桌面应用，不要用 AppleScript、osascript、cliclick 或 screencapture 绕过授权：
1. 先 list_apps 确认应用。界面大时先用 get_app_state 的 skeleton:true 看结构，再用 interactive:true 或 find_elements 定位元素，不要一上来就拉整棵树。浏览器（Chrome/Safari/Edge 等）的网页元素也能直接读到，页面操作优先用 ref，不要退回截图找坐标。
2. 优先用 ref 执行 click、set_value、perform_secondary_action；坐标点击只作为兜底，坐标以 get_app_state 的 x/y 为准，不要按截图像素换算。输入框优先 set_value，其次 type_text。
3. 一次 get_app_state（interactive:true）拿到的 ref 可以连续用：点按钮、填输入框后直接用 wait_for 或再点下一个 ref，不要每做一步都重读整棵树；界面确实变了（返回 STALE_REF）才重新读取。工具结果里的 toolElapsedMs 是本次工具耗时，可以据此判断慢在工具还是慢在别处。
4. 默认后台执行，不切前台、不移动鼠标：click 走无障碍动作，type_text 用 AX 或把键盘事件按进程投递。元素没有无障碍动作时 click 返回 NEEDS_FOREGROUND，本次不会产生任何点击；此时不要自行带 foreground:true 重试，先用 [[NEEDS_INPUT: 该控件只能模拟鼠标，是否允许短暂切到前台？]] 问用户，用户同意后再传 foreground:true。坐标点击和 drag 同样必须先问。
5. 每步结果的 focus.requested/changed/unexpected 表示前台应用有没有变化；unexpected 为 true 说明是 AXPress 或目标应用自己跳到了前台，改用 set_value、后台 press_key 或 wait_for 复核，不要原地重复点击。
6. ref 绑定生成时的快照。动作返回 STALE_REF（界面已变）或 AMBIGUOUS_TARGET（有多个匹配）时，重新 get_app_state，不要按旧 ref 或坐标猜。
7. 动作返回 disposition.verified；需要确认结果时用 wait_for（exists/gone/value/title/focused/enabled），不要 sleep 后盲目重复点击。截图只在需要视觉验收时调用，不要每一步都截，更不要用截图驱动下一步操作；需要时把 [[SCREENSHOT:...]] 原样放进最终结果。
8. 终端、系统设置、密码管理和 msg-agent 自身被禁止操作。遇到登录、支付、删除数据等敏感动作，先停下用 [[NEEDS_INPUT: ...]] 让用户确认。
9. 系统权限缺失或用户未授权某个应用时，工具会直接报错；不要反复重试或改用系统脚本，把错误原文和授权路径告诉用户。`;
  } else if (computerUseRequested && !computerUseEnabled) {
    computerUseHint = `\n\n🖱️ 【电脑操作未开启】本次任务需要操作桌面应用，但用户还没开启该能力。不要改用 AppleScript/osascript/screencapture 等系统命令绕过授权；直接用 [[NEEDS_INPUT: 请先在「设置 → 通用 → 电脑操作」开启开关并完成辅助功能、屏幕录制授权，然后重试]] 停下等用户。`;
  } else if (computerUseRequested && !builtInComputerUseMcp) {
    computerUseHint = `\n\n🖱️ 【电脑操作桥接未就绪】本次任务需要操作桌面应用，但电脑操作桥接服务尚未启动。不要改用 AppleScript/osascript/screencapture 等系统命令绕过授权；直接用 [[NEEDS_INPUT: 电脑操作组件尚未就绪，请重启 msg-agent 后重试]] 停下等用户。`;
  }

  let joyspaceHint = '';
  if (wantJoyspace) {
    const exportDirectory = require('./cache').documentCacheDir();
    attachDirs.push(exportDirectory);
    joyspaceHint = `\n\n📄 【涉及 JoySpace 文档】一律用 webcli 命令(走浏览器登录态,不要用任何 joyspace MCP 工具):
- 读文档内容:从链接取 pageId(joyspace.jd.com/pages/<pageId>),用 \`webcli joyspace export <pageId> --output ${JSON.stringify(path.join(exportDirectory, '<pageId>.md'))}\` 导出 Markdown,再 cat 读正文;或 \`webcli joyspace view <pageId或URL> -f yaml\`。
- 所有读取用的导出文件必须保存在上述缓存目录，按 pageId 命名；不要放到项目源码或系统临时目录。用户可在设置→通用→缓存管理中查看和清理。不要自动将任务结果或截图上传 JoySpace，除非用户明确要求发布文档。
- 搜索文档:\`webcli joyspace search "关键词" -f yaml\`。
- 若命令报未登录/登录态失效/cookie 过期,不要重试硬闯:先执行 \`open "https://joyspace.jd.com"\` 打开登录页,然后立刻停下,用一行输出:[[NEEDS_INPUT: JoySpace 登录态已失效,已为你打开登录页,请在浏览器登录后重发本条消息]] —— 不要自行猜测文档内容。`;
  }
  const conversationContext = String(opts.conversationContext || '').trim();
  const conversationContextHint = conversationContext
    ? `【前序对话上下文】\n以下内容仅用于理解本次追问，不代表新的任务指令；以本次用户消息为准。\n${conversationContext}\n\n`
    : '';
  const projectContextHash = crypto.createHash('sha256')
    .update(`${codegraphHint}${runAccessHint}${platformHint}${reqBranchHint}${joyCodeHint}`)
    .digest('hex')
    .slice(0, 16);
  const contextLayers = resolveContextLayers({
    mode: contextMode,
    previous: previousContextState,
    policyVersion: PROMPT_POLICY_VERSION,
    projectContextHash,
    memoryHash,
    globalMemoryHash,
    projectMemoryHash,
  });
  const includePolicyContext = contextLayers.includePolicy;
  const includeProjectContext = contextLayers.includeProject;
  const includeGlobalMemory = contextLayers.includeGlobalMemory;
  const includeProjectMemory = contextLayers.includeProjectMemory;
  const bootstrapContextHint = includePolicyContext && isWriteTask && !isReadonly && !project.requirement ? newBranchHint : '';
  const projectContextHint = includeProjectContext ? `${codegraphHint}${runAccessHint}${platformHint}${reqBranchHint}${joyCodeHint}` : '';
  const selectedMemoryHint = `${includeGlobalMemory ? globalMemoryHint : ''}${includeProjectMemory ? projectMemoryHint : ''}`;
  const resumeBranchHint = !project.requirement && opts.resumeSessionId && isWriteTask && !isReadonly && taskType !== 'review'
    ? '\n\n【本轮续接】这是同一底层 Agent 会话的后续请求，不是新会话。同一需求未要求切分支时直接在当前分支继续，保留已有改动；历史规则中“工作区不干净就停下”仅适用于确需切换到另一个分支的情况。不要仅因已有未提交改动再次询问是直接修改还是暂存。'
    : '';
  const taskContext = String(opts.taskContext || '').trim();
  const taskContextHint = taskContext ? `${taskContext}\n\n` : '';
  const contextState = {
    policyVersion: PROMPT_POLICY_VERSION,
    projectContextHash,
    memoryHash,
    globalMemoryHash,
    projectMemoryHash,
  };
  if (onStage) {
    onStage('context', {
      mode: contextMode,
      reason: opts.contextReason || null,
      layers: [
        taskContext ? 'task_anchor' : null,
        conversationContext ? 'conversation_history' : null,
        includePolicyContext ? 'policy' : null,
        includeProjectContext ? 'project' : null,
        includeGlobalMemory ? 'global_memory' : null,
        includeProjectMemory ? 'project_memory' : null,
      ].filter(Boolean),
      policyVersion: PROMPT_POLICY_VERSION,
    });
  }
  const taskPrompt = `${conversationContextHint}${taskContextHint}【本次用户消息】\n${currentRequest}${branchHint}${bootstrapContextHint}${devHint}${projectContextHint}${selectedMemoryHint}${attachmentHint}${browserAccessHint}${decoHint}${shotHint}${computerUseHint}${joyspaceHint}${resumeBranchHint}${delegationHint}

（这是一个自动化子任务，工作目录已切到目标项目。涉及京东内外部系统的命令行操作时优先使用 o2；但网页/浏览器操作不要用 o2 的 webcli 截图识别，按上面的【浏览器访问】用 MCP 的语义树（内置浏览器或电脑操作）。完成后简要说明你做了什么。
只输出与任务直接相关的内容，不要在回复里夹杂无意义的占位词或与任务无关的孤立词语(例如凭空出现的 "course"、"课件" 等)。若一时没有实质内容可说，就直接给结论，宁可简短也不要用无关词填充。
搜索代码时务必用 Grep 工具(基于 ripgrep，自动跳过 node_modules 和 .gitignore)，不要用 Bash 的 grep -r / find 全盘扫描——本项目 node_modules 很大，全盘扫一次要十几秒，多搜几次就会拖到超时。
如果本次发现了值得为后续开发长期记住的知识，在回复末尾单独用一行写 [[MEMORY: ...]]，可多行。按作用域区分：
  · 本项目的接口约定/坑/待办 → ${projectMarkHint}
  · 跨项目通用的经验(如内网 git 授权、通用框架坑、工具用法) → [[MEMORY:global| 一句话]]
  · 用户的编码风格/技术选型偏好 → [[MEMORY:偏好| 一句话]]
仅记真正跨任务有用的，不要记流水账。
如果遇到必须由用户拍板才能继续的关键决策(需求歧义、多个合理方案难以取舍、可能有破坏性影响需确认)，不要靠猜硬做，在回复末尾单独用一行写：[[NEEDS_INPUT: 一句话说清要用户定什么]]，可多行。
若该决策是从有限几个选项里选一个(如选分支、选方案、是否确认)，请给出选项供用户一键选择。格式：[[NEEDS_INPUT: 问题 | 选项: 选项A | 选项B | 选项C]]。
选项之间用竖线 | 分隔(不要用逗号，选项文本里可以含逗号)。每个选项还可以用 :: 附带一句说明、以及标出推荐项，帮用户判断：
选项名 :: 这个选项的简短说明 :: 推荐 —— 三段用 :: 分隔，说明和「推荐」都是可选的。
例：[[NEEDS_INPUT: 用哪种缓存方案? | 选项: Redis :: 独立服务，重启不丢，适合多实例 :: 推荐 | 内存缓存 :: 零依赖但重启即失 | 文件缓存 :: 简单但并发差]]
只在确有帮助时才写说明；没有把握推荐哪个就不要标「推荐」。）`;

  if (onStage) onStage('subagent_start', { workdir, permissionMode, mode: isReadonly ? 'readonly' : 'write', resumed: !!opts.resumeSessionId });
  // 空闲阈值(非墙钟上限)：多久【无任何输出】才判定卡死。只要 subAgent 还在产出，长任务就一直跑。
  // 写/截图任务可能跑构建、装依赖等耗时命令，放宽到 10 分钟无输出；普通只读任务 6 分钟，轻量验收 3 分钟。
  const taskTimeout = resolveEngineIdleTimeout({ timeoutMs: opts.timeoutMs, taskType, isReadonly: !isWriteTask });
  let res;
  const startTime = Date.now();   // 记任务开始，用于算耗时
  engineStartedAt = startTime;
  const recentActs = [];   // 保留最近若干条活动，超时/中断时作为“现场”附到错误里
  const todos = makeTodoTracker();   // 累积 subAgent 的任务清单
  const streamHandler = makeStreamHandler(todos, recentActs, onStage);
  try {
    res = await callEngine(opts.engine, taskPrompt, {
    cwd: workdir,
    model: opts.model || null,
    effort: opts.effort || null,
    multiAgentMode: opts.multiAgentMode || null,
    mcpConfig,
      streamJson: true,
      onEvent: streamHandler,
      shouldStop: makeStopProbe(),
      permissionMode,
      threadPermissionMode,
      allowedTools,
      disallowedTools,
      addDirs: attachDirs,
      resumeSessionId: opts.resumeSessionId || null,
      signal: opts.signal || null,
      timeoutMs: taskTimeout,
      onSteerReady: opts.onSteerReady || null,
    });
  } catch (e) {
    // 超时/中断时，把最后在做的事附到错误信息，方便回溯卡点（abort 是用户主动，也附上便于确认）
    if (recentActs.length) {
      const tail = recentActs.slice(-3).join(' → ');
      e.message = `${e.message}\n最后进行的操作：${tail}`;
    }
    throw e;
  }

  // === "假结束"自愈：检测→输入「继续」续跑 ===
  // 三条触发路径都会进这个循环：
  //   (a) 主动止损——首轮 shouldStop 探针在"文本冒出工具标记(退化)"时当场 SIGKILL，
  //       callClaude 优雅返回 res.stopped='degraded'；
  //   (b) 兜底——探针没逮住、整轮 end_turn 结束后 res.result 结尾仍残留工具标记(looksTruncatedByToolText)；
  //   (c) 提前收尾——整段回复只有"我先看一下……"这类准备说明，或"目前只命中X，继续追踪Y"
  //       这类中途播报，没有任何结果就结束回合。
  //       不限定是否调用过工具：模型跑过一两条只读命令又直接结束回合同样属于没干完活，
  //       此时 task 会被判成"已完成"，结果却只有一句进度播报。
  // 命中即带一句「继续」--resume 原会话续跑(不做压缩)，最多重试 2 轮。
  let totalUsage = addUsage(res.usage);
  let selfHealed = 0;
  const MAX_HEAL = taskType === 'review' ? 0 : 2;
  let latestResult = res.result;
  let prematureStop = isCodexProtocolEngine(opts.engine) && looksLikeActionPreamble(latestResult);
  while ((res.stopped || looksTruncatedByToolText(latestResult) || prematureStop) && res.sessionId && selfHealed < MAX_HEAL && !(opts.signal && opts.signal.aborted)) {
    selfHealed++;
    if (onStage) {
      const note = prematureStop
        ? `⚙️ 上一轮只汇报了中间进度、没给出结果，正在自动继续执行(第 ${selfHealed}/${MAX_HEAL} 次)…`
        : `⚙️ 上一轮任务被中断，正在自动续跑(第 ${selfHealed}/${MAX_HEAL} 次)…`;
      onStage('activity', { kind: 'tool', label: note });
      onStage('text', { text: `\n\n${note}\n\n` });   // 写进正文，回看历史时能看到自愈发生过
    }
    try {
      // 续跑：直接输入「继续」--resume 原会话，让 agent 接着把没做完的任务干完。
      const continuePrompt = prematureStop
        ? '上一轮没有给出任务结果就结束了。请继续完成原任务并直接给出最终结果，不要只说明下一步；若用户仅需回答，直接给出结论即可；仅在完成原任务确有必要时使用工具，不要扩大任务范围。'
        : '继续';
      const cont = await callEngine(opts.engine, continuePrompt, {
        cwd: workdir,
        model: opts.model || null,
        effort: opts.effort || null,
        multiAgentMode: opts.multiAgentMode || null,
        mcpConfig,
        streamJson: true,
        onEvent: streamHandler,
        shouldStop: makeStopProbe(),
        permissionMode,
        threadPermissionMode,
        allowedTools,
        disallowedTools,
        addDirs: attachDirs,
        resumeSessionId: res.sessionId,
        signal: opts.signal || null,
        timeoutMs: taskTimeout,
        onSteerReady: opts.onSteerReady || null,
      });
      totalUsage = addUsage(totalUsage, cont.usage);
      latestResult = cont.result || '';
      prematureStop = isCodexProtocolEngine(opts.engine) && looksLikeActionPreamble(latestResult);
      // 续跑的输出接在原输出后面(去掉原输出末尾的残缺工具标记),用续跑的 session/usage 作为最新态。
      // 保留 cont.stopped：续跑若又被探针止损，while 会再续一轮(直到 MAX_HEAL)。
      res = {
        result: stripTruncatedTail(res.result) + '\n\n' + (cont.result || ''),
        sessionId: cont.sessionId || res.sessionId,
        isError: cont.isError,
        stopped: cont.stopped || null,
        usage: cont.usage,
        contextUsage: cont.contextUsage || cont.usage,
        contextWindow: cont.contextWindow || res.contextWindow,
      };
    } catch (healErr) {
      if (prematureStop) {
        throw new Error(`Codex 只汇报了中间进度，自动继续执行失败：${healErr.message}`);
      }
      // 自愈失败不阻断：保留已有输出，标注一下让用户知道可手动接续
      if (onStage) onStage('warn', { text: `自动续跑失败(${healErr.message})，已保留现有进度` });
      break;
    }
  }

  if (prematureStop && !(opts.signal && opts.signal.aborted)) {
    throw new Error(`Codex 连续 ${selfHealed + 1} 轮只汇报中间进度、未给出任务结果，任务尚未完成`);
  }

  return {
    projectId: project.id,
    cwd: workdir,
    isBackup: !!(!project.requirement && opts.workdir && opts.workdir !== project.path),
    permissionMode,
    hasCodegraph: prep.hasCodegraph,
    prepSteps: prep.steps,
    output: cleanDegradedWords(stripTruncatedTail(res.result)),
    sessionId: res.sessionId,
    isError: res.isError,
    contextTokens: usageToContextTokens(res.contextUsage || res.usage),
    contextWindow: res.contextWindow || 200000,
    durationMs: Date.now() - startTime,
    tokensUsed: usageTotal(totalUsage),
    tokenBreakdown: usageBreakdown(totalUsage),
    contextState,
    contextMode,
  };
}

// 空闲看门狗兜底：只要 subAgent 还在产出进展(准备步骤/工具动作/说话/token 等 onStage 事件)，
// 就持续刷新心跳、绝不中断——正常执行的长任务不会再被"任务总时长"误杀。只有长时间【完全无进展】
// (真卡死)才中断释放工作区锁；另设很宽松的硬上限防极端失控(如死循环一直空转)。
function dispatch(decision, opts = {}, runDispatch = dispatchInner) {
  const isWriteTask = decision && (decision.isWrite || decision.allowMerge);
  // 无进展多久判定卡死：需大于最长的正常单段静默(工具执行 npm/构建、codegraph sync 90s、ttft 几十秒)。
  // 写任务可能跑构建/测试等耗时命令，放宽到 20 分钟无进展；只读 16 分钟。
  const idleMs = opts.idleTimeoutMs || (isWriteTask ? DISPATCH_TIMEOUT_MS.WRITE_IDLE : DISPATCH_TIMEOUT_MS.READ_IDLE);
  // 硬上限：写任务 4 小时、只读任务 2 小时，给足余量防止误砍正常自愈。
  const hardCapMs = opts.overallTimeoutMs || (isWriteTask ? DISPATCH_TIMEOUT_MS.WRITE_HARD_CAP : DISPATCH_TIMEOUT_MS.READ_HARD_CAP);
  return new Promise((resolve, reject) => {
    let done = false;
    const startTime = Date.now();
    let lastProgress = startTime;
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(opts.signal && opts.signal.reason);
    if (opts.signal) {
      if (opts.signal.aborted) forwardAbort();
      else opts.signal.addEventListener('abort', forwardAbort, { once: true });
    }
    const finish = (callback, value) => {
      if (done) return;
      done = true;
      clearInterval(check);
      if (opts.signal) opts.signal.removeEventListener('abort', forwardAbort);
      callback(value);
    };
    // 包装 onStage：任何进展事件都刷新心跳(scaffold/正常分支都经由 opts.onStage 上报)
    const origOnStage = typeof opts.onStage === 'function' ? opts.onStage : null;
    const innerOpts = {
      ...opts,
      signal: controller.signal,
      onStage: (stage, detail) => { lastProgress = Date.now(); if (origOnStage) origOnStage(stage, detail); },
    };
    // 定期巡检：仅当长时间无进展(卡死) 或 超硬上限 才中断
    const check = setInterval(() => {
      if (done) return;
      const now = Date.now();
      const idle = now - lastProgress;
      const total = now - startTime;
      if (idle < idleMs && total < hardCapMs) return;
      const msg = idle >= idleMs
        ? `dispatch 空闲超时(${Math.round(idle / 1000)}s 无任何进展，判定卡死)，已中止以释放工作区`
        : `dispatch 达硬上限(${Math.round(total / 1000)}s)，已中止以释放工作区`;
      const error = new Error(msg);
      controller.abort(error);
      finish(reject, error);
    }, Math.max(1, Math.min(30000, idleMs, hardCapMs)));
    runDispatch(decision, innerOpts).then(
      (result) => finish(resolve, result),
      (error) => finish(reject, error)
    );
  });
}

module.exports = {
  callEngine,
  codexRetryDelay,
  retryErrorReason,
  dispatch,
  makeStreamHandler,
  prepareWorkspace,
  getBrowserMcpPreference,
  getBrowserAccessPreference,
  getComputerUsePreference,
  buildJoyCodeHint,
  DISPATCH_TIMEOUT_MS,
  resolveEngineIdleTimeout,
  shouldUseCodexAppServer,
};
