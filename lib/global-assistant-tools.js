'use strict';

const GLOBAL_ASSISTANT_SERVER = 'msg-agent-global-assistant';
const GLOBAL_ASSISTANT_TOOL = Object.freeze({
  LIST_PROJECTS: 'list_projects',
  LIST_CONVERSATIONS: 'list_conversations',
  CREATE_CONVERSATION: 'create_conversation',
  CONTINUE_CONVERSATION: 'continue_conversation',
});
const GLOBAL_ASSISTANT_TOOLS = [
  {
    name: GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS,
    description: '通过全局助理列出可创建会话的项目，先查询真实项目 ID，不要猜测路径。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS,
    description: '列出全局助理派发过的项目会话及状态，用于继续、修改或重试原任务；先查真实会话 ID，不要凭记忆猜。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION,
    description: '通过全局助理在指定项目创建独立会话并启动任务，立即返回会话 ID，不等待任务完成。同一委派重试必须复用 requestId。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'list_projects 返回的项目 ID' },
        message: { type: 'string', description: '交给目标项目的具体任务、边界和验收标准' },
        context: { type: 'string', description: '完成该任务必要的背景、接口约定和已确认结论，不包含密钥或无关历史' },
        requestId: { type: 'string', description: '本次委派的唯一标识；同一任务重试保持不变' },
      },
      required: ['projectId', 'message', 'requestId'],
      additionalProperties: false,
    },
  },
  {
    name: GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION,
    description: '在已派发的项目会话中追加消息并继续执行，用于继续、修改或重试原任务，不重复创建会话。目标会话执行中会被拒绝。',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string', description: 'list_conversations 返回的会话 ID' },
        message: { type: 'string', description: '本次要继续、修改或重试的具体要求' },
        context: { type: 'string', description: '必要的补充背景，不包含密钥或无关历史' },
        requestId: { type: 'string', description: '本次继续操作的唯一标识；同一操作重试保持不变' },
      },
      required: ['conversationId', 'message', 'requestId'],
      additionalProperties: false,
    },
  },
];

const DISPATCH_STATUS_LABELS = Object.freeze({
  running: '执行中',
  needs_input: '等待你确认',
  executed: '已完成',
  dispatch_error: '执行失败',
  aborted: '已停止',
});

function dispatchedConversationHint(conversations) {
  const items = (Array.isArray(conversations) ? conversations : [])
    .filter((item) => item && item.conversationId)
    .slice(0, 10);
  if (!items.length) return '';
  const lines = items.map((item) => {
    const title = String(item.title || '未命名任务').replace(/\s+/g, ' ').slice(0, 40);
    const status = item.running ? DISPATCH_STATUS_LABELS.running : (DISPATCH_STATUS_LABELS[item.status] || item.status || '等待执行');
    const project = item.projectName || item.projectId || '未知项目';
    return `- ${title}（${item.conversationId}）· ${project} · ${status}`;
  });
  return `\n【本轮已派发的项目会话（可直接继续）】
${lines.join('\n')}
上面这些会话不需要用户再报会话 ID。用户这条消息如果是在补充、修改、继续或重试其中某个已派发任务，直接对唯一匹配的会话调用 ${GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION}，不要新建会话；有多个候选或对不上时，先向用户确认是哪一个。`;
}

function globalAssistantHint(server, platform = process.platform, conversations = []) {
  if (!server) return '';
  const quote = (value) => platform === 'win32'
    ? `'${String(value).replace(/'/g, "''")}'`
    : `'${String(value).replace(/'/g, "'\\''")}'`;
  const command = [server.command, ...server.args].map(quote).join(' ');
  const cli = platform === 'win32'
    ? `$env:ELECTRON_RUN_AS_NODE='1'; & ${command}`
    : `ELECTRON_RUN_AS_NODE=1 ${command}`;
  const tools = [
    GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS,
    GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS,
    GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION,
    GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION,
  ].join('、');
  return `\n\n【全局助理跨项目委派（仅本轮有效）】
本会话为完全访问，可调用 ${GLOBAL_ASSISTANT_SERVER} 的 ${tools}。
当完成用户需求确实需要另一个项目配合时，先查询项目，再创建该项目的新会话；传入明确任务和必要上下文，不要自行切换当前工作区去修改另一项目。不要扩大用户授权范围；项目不明确时先问用户。
用户要接着已派发的任务继续、修改或重试时，不用等用户报会话 ID：先看下方已派发会话列表，能唯一对上就直接用 ${GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION} 把新要求追加到该会话；列表为空或对不上时再调用 ${GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS} 定位。目标不唯一或原会话正在执行时先说明情况，不要猜，也不要重复创建会话。${dispatchedConversationHint(conversations)}
新会话独立执行，创建或继续成功不等于任务完成；返回的会话 ID 应告知用户。同一委派重试复用 requestId，勿重复创建或来回委派同一任务。
若引擎不支持 MCP（例如 DSH），使用终端调用同一能力：
列出项目：${cli} ${GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS}
列出已派发会话：${cli} ${GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS}
创建会话：${cli} ${GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION} '<JSON 参数，字段为 projectId、message、context、requestId>'
继续会话：${cli} ${GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION} '<JSON 参数，字段为 conversationId、message、context、requestId>'
参数也可通过标准输入传入 JSON，避免 shell 转义问题。只使用本轮入口，历史入口已失效。`;
}

module.exports = { GLOBAL_ASSISTANT_SERVER, GLOBAL_ASSISTANT_TOOL, GLOBAL_ASSISTANT_TOOLS, globalAssistantHint };
