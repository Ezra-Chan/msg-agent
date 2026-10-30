'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBrowserBridgeServer: createToolBridgeServer } = require('./browser/browser-bridge-server');
const { PERMISSION_MODE, normalizePermissionMode } = require('../lib/permissions');
const { GLOBAL_ASSISTANT_SERVER, GLOBAL_ASSISTANT_TOOL } = require('../lib/global-assistant-tools');

function canUseGlobalAssistant(conversation) {
  return !!conversation && (conversation.selfDev || conversation.globalEntry
    || normalizePermissionMode(conversation.permissionMode) === PERMISSION_MODE.FULL_ACCESS);
}

function createGlobalAssistantService({ getConversation, loadProjects, listConversations, dispatch, continueConversation, signal }) {
  const requests = new Map();
  return {
    async invokeAgent(method, args) {
      if (signal?.aborted) throw new Error('来源任务已停止，全局助理入口已失效');
      const conversation = getConversation();
      if (!canUseGlobalAssistant(conversation)) throw new Error('仅完全访问会话可调用全局助理');
      const projects = loadProjects().filter((project) => !project.selfDev);
      if (method === GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS) return {
        projects: projects.map((project) => ({
          id: project.id, name: project.name || project.label || project.id,
          description: project.description || '', path: project.path,
        })),
      };
      if (method === GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS) {
        if (typeof listConversations !== 'function') throw new Error('当前入口不支持查询已派发会话');
        return { conversations: listConversations() };
      }
      const creating = method === GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION;
      const continuing = method === GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION;
      if (!creating && !continuing) throw new Error('未知全局助理工具');
      const input = args?.[0];
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('参数必须为对象');
      for (const key of creating ? ['projectId', 'message', 'requestId'] : ['conversationId', 'message', 'requestId']) {
        if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error(`缺少 ${key}`);
      }
      if (input.context != null && typeof input.context !== 'string') throw new Error('context 必须为文本');
      if (input.message.length > 30000 || (input.context || '').length > 30000 || input.requestId.length > 128) throw new Error('委派参数过长');
      let project = null;
      let request;
      if (creating) {
        project = projects.find((item) => item.id === input.projectId.trim());
        if (!project) throw new Error('目标项目不存在，请先调用 list_projects');
        request = { projectId: project.id, message: input.message.trim(), context: (input.context || '').trim(), requestId: input.requestId.trim() };
      } else {
        if (typeof continueConversation !== 'function') throw new Error('当前入口不支持继续原会话');
        request = { conversationId: input.conversationId.trim(), message: input.message.trim(), context: (input.context || '').trim(), requestId: input.requestId.trim() };
      }
      const fingerprint = JSON.stringify({ method, request });
      const previous = requests.get(request.requestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new Error('requestId 已用于其他委派，请勿复用');
        return previous.result;
      }
      const result = Promise.resolve().then(() => {
        if (signal?.aborted || !canUseGlobalAssistant(getConversation())) throw new Error('来源会话授权已失效');
        return creating ? dispatch(conversation, project, request) : continueConversation(conversation, request);
      });
      requests.set(request.requestId, { fingerprint, result });
      try { return await result; }
      catch (error) { requests.delete(request.requestId); throw error; }
    },
  };
}

async function withGlobalAssistantBridge(options, run) {
  if (!canUseGlobalAssistant(options.getConversation())) return run({});
  options.signal?.throwIfAborted();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-global-'));
  const server = createToolBridgeServer(createGlobalAssistantService(options));
  try {
    const connection = await server.start();
    const connectionFile = path.join(directory, 'connection.json');
    fs.writeFileSync(connectionFile, JSON.stringify(connection), { mode: 0o600 });
    return await run({
      [GLOBAL_ASSISTANT_SERVER]: {
        type: 'stdio', command: process.execPath,
        args: [path.join(__dirname, 'global-assistant-client.js'), '--connection', connectionFile],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
    await server.stop();
  }
}

module.exports = { canUseGlobalAssistant, createGlobalAssistantService, withGlobalAssistantBridge };
