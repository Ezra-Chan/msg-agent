'use strict';
function callCurrentEngine(engine, prompt, opts) {
  return require('./dispatcher').callEngine(engine, prompt, opts);
}
const { rankProjects } = require('./text-retrieval');
const projectsStore = require('./projects-store');

const GLOBAL_ACTION = Object.freeze({
  REPLY: 'reply',
  MEMORY: 'memory',
  BOARD_QUERY: 'board_query',
  BOARD_ANALYSIS: 'board_analysis',
  BOARD_UPDATE: 'board_update',
  BOARD_UPDATE_AND_DISPATCH: 'board_update_and_dispatch',
  TASK_STATUS: 'task_status',
  COMPLETE_TODAY: 'complete_today',
  PROJECT_DISPATCH: 'project_dispatch',
  RESET_CONTEXT: 'reset_context',
  CLARIFY: 'clarify',
});

const GLOBAL_ACTIONS = new Set(Object.values(GLOBAL_ACTION));

// 优先读可写数据目录的注册表(打包后用户可编辑)，否则用包内基线
function loadRegistry() {
  return projectsStore.loadResolvedRegistry();
}

function loadProjects() {
  const data = loadRegistry();
  if (!Array.isArray(data.projects) || data.projects.length === 0) {
    throw new Error('projects.json 里没有任何项目，请先补充项目注册表');
  }
  return data.projects;
}

// 从模型输出里稳健地抠出 JSON 对象（容忍前后夹带文字或 ```json 代码块）
function extractJson(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('模型输出中找不到 JSON:\n' + text.slice(0, 300));
  return JSON.parse(candidate.slice(start, end + 1));
}

// 历史路由纠正样例(用户改投过的)注入提示，让路由带记忆、逐步收敛(C2)
function routingHints(message) {
  try {
    const hints = require('./memory').readRoutingHints(message);
    if (!hints || !hints.length) return '';
    return `\n【历史路由纠正(参考这些过往修正，避免重复路由错)】\n${hints.slice(0, 12).join('\n')}\n`;
  } catch (e) { return ''; }
}

function globalDecisionInstructions(conversationContext) {
  const context = String(conversationContext || '').trim();
  return `
【全局助理统一决策】
先理解用户此刻真正想要什么，再选择唯一 action。不要先套关键词规则，也不要把“出现了开发词”直接等同于项目任务。
- "reply":不需要进入任何已登记项目、由你直接处理的请求。既包括分析/解释/讨论/普通回答，也包括需要动手执行但与项目代码无关的任务：排查本机系统或软件设置、查看本地文件/日志/配置、执行一次性命令、写临时脚本、查资料等。选择后系统会给你完整工具直接执行，不要用一句模板话敷衍，也不要让用户补充项目名称。
- "memory":用户只是在要求长期记住经验、偏好或约定。
- "board_query":直接调用产品内置能力查询任务看板、日期范围或任务列表。
- "board_analysis":需要结合任务看板真实数据和源码解释字段来源、计算规则或异常原因。
- "board_update":直接调用产品内置能力写回允许修改的任务看板字段。
- "board_update_and_dispatch":用户明确要求先更新看板，再把同一任务分发到项目执行。
- "task_status":直接调用产品内置能力查询已分发项目会话的执行状态。
- "complete_today":直接调用产品内置能力批量分发今天开始的任务。
- "project_dispatch":只有明确要进入某个已登记项目读代码、改代码或操作该项目的业务系统时才选；能确定项目就填 projectId，不能确定就填 null（系统会再问用户）。
- "reset_context":用户明确要求清空或丢弃当前全局会话上下文。
- "clarify":确实缺少完成当前意图必需的信息；普通讨论和可直接回答的问题不能选它。

判断原则：
- 先判断这件事属于哪个已登记项目。与任何登记项目无关的请求（例如“查看下桌面壁纸为什么换不了”“看看这个文件为什么打不开”“帮我读下这个链接”）一律选 reply，即使需要执行命令或操作系统，也绝不能选 project_dispatch，更不能让用户补充项目名称。
- 不要因为消息里出现“修改”“处理”“完成”“查看”“排查”等词就机械要求确认项目；先区分用户是在讨论、询问，还是明确要求执行。
- 只有 action="project_dispatch" 且无法判断项目时，系统才询问目标项目；reply 永远不询问项目。
- 能直接回答就选 reply；能调用确定的内置能力就选对应 action；不要把这些消息错误分发到项目。
${context ? `\n【最近全局会话上下文】\n${context}\n` : ''}`;
}

function buildPrompt(message, projects, opts = {}) {
  const list = projects.map((p) => {
    let s = `- id: ${p.id}\n  路径: ${p.path}\n  用途: ${p.description}\n  能力: ${(p.capabilities || []).join(', ') || '未知'}\n  关键词: ${(p.keywords || []).join(', ') || '无'}`;
    if (Array.isArray(p.branches) && p.branches.length) {
      s += '\n  ⚠️ 该项目一个分支=一个插件，需按需求切到对应分支：';
      for (const b of p.branches) {
        s += `\n    · 分支「${b.branch}」= ${b.plugin}（${b.description}）关键词: ${(b.keywords || []).join(', ')}`;
      }
    }
    if (Array.isArray(p.related) && p.related.length) {
      s += '\n  🔗 关联项目：' + p.related.map((r) => `${r.id}(${r.relation})`).join('；');
    }
    if (p.inactive) s += '\n  ⏸️ 已搁置/暂不开发';
    return s;
  }).join('\n');

  return `你是一个消息路由器。下面是可选的项目列表，以及一条收到的消息。
${opts.globalAssistant ? globalDecisionInstructions(opts.conversationContext) : ''}
【第一步:判断消息意图 intent】
${opts.globalAssistant ? `全局助理以 action 为主。action="memory" 时 intent="memory"；其余 action 统一填 intent="task"，让后续完整 AI 或内置能力继续处理。` : `先判断这条消息属于哪一类:
- "task":要 agent 去某个项目干活(改代码/查询/操作)。这是最常见的情况。
- "memory":用户在告诉 agent 一条要长期记住的经验/偏好/约定,本身不含要执行的任务。
  例如「记住我喜欢用 antd 组件」「以后单文件别超过 500 行」「别再自作主张提交代码」「XX 项目的接口在 yy 目录」。
- "chat":纯闲聊、打招呼、问 agent 状态/能力,既不要干活也不是要你记东西。
  例如「在吗」「你能干嘛」「今天累不累」。
只有 intent="task"(或新建应用)时才需要认真填 projectId/taskDescription 等执行字段;memory/chat 时那些可留 null。`}

【无匹配处理】
${opts.globalAssistant ? `- 与登记项目无关、需要你直接处理（含需要动手执行：本机系统/软件设置、本地文件与日志、一次性命令、临时脚本、查资料等）→ action="reply"、projectId=null，系统会给你完整工具在通用工作区执行。
- 确实要进入项目执行但无法确定项目 → action="project_dispatch"、projectId=null，系统再询问项目。
- 不属于任何项目的任务，不允许因为“要执行命令/操作外部系统”而改成 project_dispatch；也不允许根据动词或模糊关键词自动把 reply 改成 project_dispatch。` : `- 纯寒暄/问能力(在吗、你能干嘛、今天累不累)→ intent="chat",chatReply 给一句自然回复。
- 看起来要干活(读文档/看链接/查资料/写代码等),但在项目列表里找不到匹配项 → **保持 intent="task"、projectId=null**,照常填 taskDescription(把消息转写成明确指令)。系统会用一个带工具的通用会话去执行(能读文件/链接/JoySpace),别硬塞不相干的 projectId,也别退化成一句闲聊。`}

【项目列表】
${list}

【新建应用规则】
如果消息意图是「新建/创建一个全新的应用」(而不是改动上面已有的项目)：
- 新建【微前端子应用】→ scaffold 填 "micro-frontend"
- 新建【轻应用】→ scaffold 填 "light-app"
- 此时 projectId 填 null(因为是全新项目，还不在列表里)，intent 视为 "task"
${routingHints(message)}
【收到的消息】
${message}

【要求】
只输出一个 JSON 对象（不要任何多余文字、不要代码块标记），字段如下：
{
  "action": "全局助理必须填写：reply | memory | board_query | board_analysis | board_update | board_update_and_dispatch | task_status | complete_today | project_dispatch | reset_context | clarify；普通项目路由可填 null",
  "intent": "task | memory | chat（见第一步）",
  "memoryScope": "仅当 intent=memory：global(跨项目通用经验) | pref(用户个人偏好/口味) | project(某个项目专属经验,需同时填 projectId)；否则 null",
  "memoryText": "仅当 intent=memory：把用户的话提炼成一句适合长期存档的经验(去掉『记住』这类祈使词，写成陈述句)；否则 null",
  "chatReply": "仅当 intent=chat：用一句自然、简短的中文直接回复用户；否则 null",
  "projectId": "匹配到的项目 id；如果没有任何项目合适，填 null",
  "scaffold": "仅当意图是新建全新应用时填 micro-frontend 或 light-app；否则填 null",
  "targetBranch": "仅当该项目是分支即插件的库(有 branches)时，填需切到的分支名；否则填 null",
  "taskType": "code(改代码) | query(只读查询) | external(操作外部系统) | unknown",
  "taskDescription": "用一句话把这条消息转写成给子 agent 的明确任务指令",
  "isWrite": true/false,   // 是否涉及改文件/提交/发消息等写操作
  "relatedNote": "若目标项目有关联项目(🔗)，且本次改动可能影响到它(如改公共逻辑/后端)，用一句话提示需联动的项目和原因；否则填 null",
  "confidence": 0.0~1.0,   // 你对本次路由的把握
  "reason": "简要说明为什么这样路由"
}`;
}

function normalizeGlobalDecision(decision = {}) {
  const action = GLOBAL_ACTIONS.has(decision.action)
    ? decision.action
    : decision.intent === 'memory'
      ? GLOBAL_ACTION.MEMORY
      : GLOBAL_ACTION.REPLY;

  if ([GLOBAL_ACTION.REPLY, GLOBAL_ACTION.CLARIFY].includes(action)) {
    return {
      intent: 'task',
      projectId: null,
      project: null,
      action,
      taskType: 'query',
      isWrite: false,
    };
  }
  if (action === GLOBAL_ACTION.MEMORY) {
    const project = decision.memoryScope === 'project' ? decision.project : null;
    return { ...decision, action, intent: 'memory', projectId: project?.id || null, project: project || null, isWrite: false };
  }
  return { ...decision, action, intent: 'task' };
}

async function route(message, opts = {}) {
  const projects = loadProjects();
  const candidates = opts.project ? [opts.project] : rankProjects(message, projects);
  const prompt = buildPrompt(message, candidates, opts);
  const { result, isError } = await callCurrentEngine(opts.engine, prompt, {
    model: opts.model || null,
    effort: opts.effort || null,
    jsonOutput: true,
    permissionMode: 'plan',   // 路由本身只读，用 plan 模式禁止任何写动作
    timeoutMs: opts.timeoutMs,
    signal: opts.signal || null,   // 透传打断信号：路由阶段按 esc/停止能立即 SIGKILL
  });
  if (isError) throw new Error(`路由模型执行失败：${result || '模型服务未返回错误详情'}`);
  if (!String(result || '').trim()) throw new Error('路由模型未返回内容，请检查模型服务');
  const decision = extractJson(result);

  // 校验 projectId 合法性
  const matched = decision.projectId
    ? projects.find((p) => p.id === decision.projectId)
    : null;
  decision.project = matched || null;
  if (decision.projectId && !matched) {
    decision._warning = `模型返回的 projectId "${decision.projectId}" 不在注册表中`;
    decision.projectId = null;
  }

  // 新建应用：附上对应脚手架规则
  if (decision.scaffold) {
    const reg = loadRegistry();
    const rule = reg.scaffolding && reg.scaffolding[decision.scaffold];
    decision.scaffoldRule = rule || null;
    if (!rule) decision._warning = `未知的 scaffold 类型 "${decision.scaffold}"`;
  }
  return opts.globalAssistant ? normalizeGlobalDecision(decision) : decision;
}

// 从整段聊天记录抽取多个真实任务(过滤闲聊)。返回任务字符串数组。
async function extractTasks(chatLog, opts = {}) {
  const prompt = `下面是一段聊天记录(可能多人、多话题、含寒暄闲聊)。请从中抽取出所有真正需要处理的「开发/查询任务」，过滤掉闲聊、确认、表情等无关内容。

【聊天记录】
${chatLog}

【要求】
只输出一个 JSON 数组(不要多余文字、不要代码块标记)，每个元素是一句独立、完整、可执行的任务描述(把上下文补全，不要用"那个""它"等指代)。没有任何任务则输出 []。
示例：["修复观星台首页打不开的问题", "有数项目导出报表功能报错，排查原因"]`;

  const { result } = await callCurrentEngine(opts.engine, prompt, {
    model: opts.model || null,
    effort: opts.effort || null,
    jsonOutput: true,
    permissionMode: 'plan',
    timeoutMs: opts.timeoutMs,
    signal: opts.signal || null,
  });
  // 抠出 JSON 数组
  const fence = result.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cand = fence ? fence[1] : result;
  const s = cand.indexOf('['); const e = cand.lastIndexOf(']');
  if (s === -1 || e === -1) return [];
  try {
    const arr = JSON.parse(cand.slice(s, e + 1));
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
  } catch (err) { return []; }
}

// 把一个大任务拆成有先后、共享背景、可独立验收的子任务(编排模式用)。
// 与 extractTasks 不同：extractTasks 是从嘈杂聊天里抽 N 个"互相独立"的任务；这里是把"一个"大任务
// 拆成有依赖顺序、共享同一背景的子任务，每个自带要求清单/验收要点，供 fresh worker 独立执行。
// ctx: { projectId, projectLabel, memory }  —— 项目上下文，注入 prompt 帮拆分更贴合项目
// 返回: { background, subtasks: [{ id, title, goal, files[], requirements[], acceptance[], dependsOn[], isWrite }] }
async function planSubtasks(message, ctx = {}, opts = {}) {
  const memoryBlock = ctx.memory ? `\n【该项目已有记忆(约定/坑/结构，供拆分参考)】\n${String(ctx.memory).slice(0, 2000)}\n` : '';
  const projLine = ctx.projectLabel ? `目标项目：${ctx.projectLabel}${ctx.projectId ? `(${ctx.projectId})` : ''}\n` : '';
  const prompt = `你是一个开发任务拆分器。把下面这个较大的开发任务，拆成若干个「可独立验收」的子任务，供多个互不共享上下文的执行 agent 逐个完成。

${projLine}${memoryBlock}
【要拆分的任务】
${message}

【拆分原则】
- 拆成 3~8 个子任务。太粗(无法独立验收)或太碎(执行 agent 缺上下文)都不好。
- 子任务之间可以有先后依赖(dependsOn 填前置子任务的 id)。有共享背景的信息放到 background 里。
- 每个执行 agent 看不到本对话、看不到彼此、看不到原始需求——所以 background 和每个子任务的 goal/requirements 必须自包含，把该子任务需要知道的都写清，别用"上一步""那个"等指代。
- requirements 是需求项级的：每条要能独立核对通过或未通过，不要笼统。
- acceptance 是验收要点：一个只读 reviewer 会照它逐条核对该子任务是否做对(编译过≠做对)。
- isWrite：该子任务是否涉及改文件/写操作(纯查询/调研为 false)。

【要求】
只输出一个 JSON 对象(不要多余文字、不要代码块标记)，结构：
{
  "background": "所有子任务共享的背景：整体目标、涉及的技术栈/模块、关键约束。执行 agent 靠这段理解全局。",
  "subtasks": [
    {
      "id": "1",
      "title": "一句话标题",
      "goal": "这个子任务要达成的结果(从行为/结果角度，1-3句)",
      "files": ["预计涉及的文件或模块路径(已知的都列)"],
      "requirements": ["需求项级要求1(可独立验收)", "要求2"],
      "acceptance": ["验收要点1(reviewer 照此核对)", "要点2"],
      "dependsOn": ["前置子任务的 id，无则空数组"],
      "isWrite": true
    }
  ]
}`;

  const { result } = await callCurrentEngine(opts.engine, prompt, {
    model: opts.model || null,
    effort: opts.effort || null,
    jsonOutput: true,
    permissionMode: 'plan',
    timeoutMs: opts.timeoutMs || 180000,
    signal: opts.signal || null,
  });
  const parsed = extractJson(result);
  const subtasks = Array.isArray(parsed.subtasks) ? parsed.subtasks : [];
  // 规整：补 id、保证数组字段是数组、isWrite 转布尔
  const norm = subtasks.map((st, i) => ({
    id: String(st.id != null ? st.id : i + 1),
    title: String(st.title || st.goal || `子任务${i + 1}`).trim(),
    goal: String(st.goal || st.title || '').trim(),
    files: Array.isArray(st.files) ? st.files.filter(Boolean).map(String) : [],
    requirements: Array.isArray(st.requirements) ? st.requirements.filter(Boolean).map(String) : [],
    acceptance: Array.isArray(st.acceptance) ? st.acceptance.filter(Boolean).map(String) : [],
    dependsOn: Array.isArray(st.dependsOn) ? st.dependsOn.filter(Boolean).map(String) : [],
    isWrite: st.isWrite !== false,   // 默认按写处理(更安全，会走验收)
  }));
  return { background: String(parsed.background || '').trim(), subtasks: norm };
}


// 用于父会话续发消息时——默认沿用当前项目，只有命中别的项目关键词才重新路由。
// 保守策略：命中项目中文名(【xxx】)或某条 keyword(长度≥2)才算，返回命中的项目 id；否则 null。
function matchOtherProject(message, currentProjectId) {
  const text = String(message || '');
  if (!text.trim()) return null;
  const projects = loadProjects();
  for (const p of projects) {
    if (p.id === currentProjectId) continue;
    const names = [];
    const m = String(p.description || '').match(/^【([^】]+)】/);
    if (m) names.push(m[1]);
    for (const k of (p.keywords || [])) {
      const kw = String(k || '').trim();
      if (kw.length >= 2) names.push(kw);
    }
    for (const n of names) {
      if (!n || !text.includes(n)) continue;
      // 仅当"明确要切到该项目"才算命中,避免顺带提到别项目名(如"跳超星门店首页")被误判为切项目。
      // 切换句式:切到/去/换成/到 XX、在 XX 上/里、XX 项目/那边。否则视为只是描述里提到,不切。
      const switchRe = new RegExp('(切换?到|切到|转到|去|换成?到?|跳到|在)\\s*[「"\']?' + escapeReg(n) + '|' + escapeReg(n) + '\\s*(项目|那边|上|里|系统|仓库)');
      if (switchRe.test(text)) return p.id;
    }
  }
  return null;
}

function escapeReg(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

module.exports = {
  GLOBAL_ACTION,
  buildPrompt,
  extractTasks,
  loadProjects,
  loadRegistry,
  matchOtherProject,
  normalizeGlobalDecision,
  planSubtasks,
  route,
};
