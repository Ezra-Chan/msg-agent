'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { canUseGlobalAssistant, createGlobalAssistantService, withGlobalAssistantBridge } = require('../app/global-assistant-bridge');
const { callTool } = require('../app/global-assistant-client');
const { GLOBAL_ASSISTANT_SERVER, GLOBAL_ASSISTANT_TOOL, globalAssistantHint } = require('../lib/global-assistant-tools');
const { PERMISSION_MODE, normalizePermissionMode, LEGACY_PERMISSION_MODE } = require('../lib/permissions');
const { PROJECT_BINDING_MODE } = require('../lib/conversation-project-binding');
const { ENGINE } = require('../lib/engines');
const { TASK_TYPE } = require('../lib/task-types');
const { ASSISTANT_KIND } = require('../lib/global-assistant');
const { createConversationForGlobalTask, buildGlobalDispatchExecutionMessage, buildPinnedProjectDispatch } = require('../lib/global-conversation');

const project = { id: 'project-b', path: '/tmp/project-b', description: '目标项目 B' };
const request = { projectId: project.id, message: '实现接口', context: 'A 项目需要返回 total 字段', requestId: 'api-total' };
const fullConversation = { id: 'source-a', title: 'A 项目需求', permissionMode: PERMISSION_MODE.FULL_ACCESS };

test('仅完全访问会话获得工具，调用时重新校验权限、任务存活和目标项目', async () => {
  for (const permissionMode of [undefined, PERMISSION_MODE.READ_ONLY, PERMISSION_MODE.WORKSPACE_WRITE]) {
    assert.equal(canUseGlobalAssistant({ permissionMode }), false);
    await withGlobalAssistantBridge({ getConversation: () => ({ permissionMode }) }, async (servers) => assert.deepEqual(servers, {}));
  }
  assert.equal(canUseGlobalAssistant({ selfDev: true }), true);
  assert.equal(canUseGlobalAssistant({ globalEntry: true }), true);
  let conversation = { ...fullConversation };
  const controller = new AbortController();
  const calls = [];
  const service = createGlobalAssistantService({
    getConversation: () => conversation,
    loadProjects: () => [project, { id: 'self', selfDev: true }],
    dispatch: (...args) => { calls.push(args); return { conversationId: 'child-b' }; },
    signal: controller.signal,
  });
  const list = await service.invokeAgent(GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS, []);
  assert.deepEqual(list.projects.map((item) => item.id), [project.id]);
  await assert.rejects(service.invokeAgent('delete_conversation', []), /未知/);
  for (const invalid of [{}, { ...request, projectId: 'missing' }, { ...request, projectId: 'self' }, { ...request, context: {} }, { ...request, message: ' ' }]) {
    await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [invalid]));
  }
  const results = await Promise.all([
    service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [request]),
    service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [request]),
  ]);
  assert.equal(calls.length, 1);
  assert.equal(results[0].conversationId, results[1].conversationId);
  assert.deepEqual(calls[0], [conversation, project, request]);
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [{ ...request, message: '其他任务' }]), /requestId/);
  conversation = { ...fullConversation, permissionMode: PERMISSION_MODE.READ_ONLY };
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [request]), /完全访问/);
  conversation = null;
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS, []), /完全访问/);
  conversation = fullConversation;
  controller.abort();
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [request]), /停止/);
});

test('全局助理可列出已派发会话并在原会话继续，禁止重复创建和串用 requestId', async () => {
  const continueCalls = [];
  const dispatchCalls = [];
  const service = createGlobalAssistantService({
    getConversation: () => fullConversation,
    loadProjects: () => [project],
    listConversations: () => [{ conversationId: 'child-b', title: 'B 任务', status: 'executed', running: false }],
    dispatch: (...args) => { dispatchCalls.push(args); return { conversationId: 'child-c' }; },
    continueConversation: (conversation, input) => {
      continueCalls.push([conversation, input]);
      return { conversationId: input.conversationId, status: 'dispatched' };
    },
  });
  const listed = await service.invokeAgent(GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS, []);
  assert.equal(listed.conversations[0].conversationId, 'child-b');
  const input = { conversationId: 'child-b', message: '继续补充接口字段', context: '沿用上次结论', requestId: 'continue-1' };
  const results = await Promise.all([
    service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, [input]),
    service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, [input]),
  ]);
  assert.equal(results[0].conversationId, 'child-b');
  assert.equal(results[1].conversationId, 'child-b');
  assert.equal(continueCalls.length, 1);
  assert.deepEqual(continueCalls[0], [fullConversation, input]);
  assert.equal(dispatchCalls.length, 0);
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, [{ ...input, message: '换个任务' }]), /requestId/);
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, [{ ...input, conversationId: '' }]), /缺少 conversationId/);
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, [{ ...input, context: {} }]), /context/);
  await service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, [{ ...request, requestId: 'shared-id' }]);
  await assert.rejects(service.invokeAgent(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, [{ conversationId: 'child-b', message: request.message, requestId: 'shared-id' }]), /requestId/);
});

test('真实 HTTP、stdio MCP 和 DSH 命令行共用委派入口，结束和异常均清理凭证', async () => {
  const calls = [];
  const options = {
    getConversation: () => fullConversation, loadProjects: () => [project],
    dispatch: (...args) => { calls.push(args); return { conversationId: 'child-b' }; },
  };
  let connectionFile;
  let connection;
  await withGlobalAssistantBridge(options, async (servers) => {
    const server = servers[GLOBAL_ASSISTANT_SERVER];
    connectionFile = server.args[2];
    connection = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
    if (process.platform !== 'win32') assert.equal(fs.statSync(connectionFile).mode & 0o777, 0o600);
    await assert.rejects(callTool({ ...connection, token: 'wrong' }, GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS), /未授权/);
    const listed = await promisify(execFile)(server.command, [...server.args, GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS], { env: { ...process.env, ...server.env } });
    assert.equal(JSON.parse(listed.stdout).projects[0].id, project.id);
    const cli = spawn(server.command, [...server.args, GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION], { env: { ...process.env, ...server.env } });
    let output = '';
    cli.stdout.on('data', (chunk) => { output += chunk; });
    cli.stdin.end(JSON.stringify(request));
    await new Promise((resolve, reject) => { cli.once('error', reject); cli.once('close', (code) => code ? reject(new Error(`CLI ${code}`)) : resolve()); });
    assert.equal(JSON.parse(output).conversationId, 'child-b');
    const mcp = spawn(server.command, server.args, { env: { ...process.env, ...server.env } });
    let mcpOutput = '';
    mcp.stdout.on('data', (chunk) => { mcpOutput += chunk; });
    mcp.stdin.end([
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, arguments: request } },
    ].map((message) => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n');
    await new Promise((resolve, reject) => { mcp.once('error', reject); mcp.once('close', (code) => code ? reject(new Error(`MCP ${code}`)) : resolve()); });
    const messages = mcpOutput.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(messages.find((message) => message.id === 1).result.serverInfo.name, GLOBAL_ASSISTANT_SERVER);
    assert.equal(messages.find((message) => message.id === 2).result.tools.length, 4);
    assert.equal(JSON.parse(messages.find((message) => message.id === 3).result.content[0].text).conversationId, 'child-b');
    assert.equal(calls.length, 1);
    assert.match(globalAssistantHint(server), /DSH/);
    const hinted = globalAssistantHint(server, 'darwin', [{
      conversationId: 'conv-b', title: 'B 任务', projectName: '目标项目 B', status: 'executed', running: false,
    }]);
    assert.match(hinted, /本轮已派发的项目会话/);
    assert.match(hinted, /B 任务（conv-b）· 目标项目 B · 已完成/);
    assert.match(hinted, /不需要用户再报会话 ID/);
    assert.doesNotMatch(globalAssistantHint(server), /本轮已派发的项目会话/);
  });
  assert.equal(fs.existsSync(connectionFile), false);
  await assert.rejects(callTool(connection, GLOBAL_ASSISTANT_TOOL.LIST_PROJECTS));
  await assert.rejects(withGlobalAssistantBridge(options, async (servers) => {
    connectionFile = servers[GLOBAL_ASSISTANT_SERVER].args[2];
    throw new Error('执行失败');
  }), /执行失败/);
  assert.equal(fs.existsSync(connectionFile), false);
});

test('通过真实主进程分发函数异步创建 B 会话，保留 A 绑定，两处回执同步并跨轮去重', { timeout: 5000 }, async () => {
  const conversations = new Map();
  const createConversation = (title, extra = {}) => {
    const conversation = { id: `conv-${conversations.size}`, title, messages: [], ...extra };
    conversations.set(conversation.id, conversation);
    return conversation;
  };
  const source = createConversation('A 项目', { ...fullConversation, id: 'conv-0', initialProjectId: 'project-a', initialWorkdir: '/tmp/project-a' });
  const global = createConversation('全局助理', { globalEntry: true });
  const store = {
    createConversation, autoTitle: (message) => message,
    getConversation: (id) => conversations.get(id),
    updateMessage: (convId, msgId, patch) => Object.assign(conversations.get(convId).messages.find((message) => message.id === msgId), patch),
  };
  const executionCalls = [];
  let finish;
  const sourceCode = fs.readFileSync('app/main.js', 'utf8');
  const functions = sourceCode.slice(sourceCode.indexOf('async function dispatchFromGlobal('), sourceCode.indexOf('async function handleGlobalMessage('));
  const context = {
    store, createHash, ASSISTANT_KIND, TASK_TYPE, createConversationForGlobalTask,
    buildGlobalDispatchExecutionMessage, buildPinnedProjectDispatch, console,
    getGlobalConversation: () => global, resolveProjectWorkdir: () => ({ cwd: project.path }),
    loadConfig: () => ({ defaultEngine: ENGINE.CODEX, defaultModel: 'model-b' }),
    normalizeReasoningEffort: () => 'high', send: () => {},
    require: () => ({ loadProjects: () => [project] }),
    withGlobalAssistantBridge,
    appendGlobalExchange: (entry, message, channel, reply, kind, data) => {
      const record = { id: `message-${entry.messages.length}`, role: 'agent', assistantKind: kind, assistantData: data };
      entry.messages.push(record);
      return { convId: entry.id, msgId: record.id };
    },
    handleMessage: (...args) => { executionCalls.push(args); return new Promise((resolve) => { finish = resolve; }); },
  };
  vm.runInNewContext(`${functions}\nthis.run = withConversationGlobalAssistant;`, context);
  const invoke = (input = request) => context.run(source, null, async (servers) => {
    const connection = JSON.parse(fs.readFileSync(servers[GLOBAL_ASSISTANT_SERVER].args[2], 'utf8'));
    return callTool(connection, GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, input);
  });
  const result = await invoke();
  assert.equal(result.status, 'dispatched');
  const child = conversations.get(result.conversationId);
  assert.equal(child.initialProjectId, project.id);
  assert.equal(child.initialWorkdir, project.path);
  assert.equal(child.originConversationId, global.id);
  assert.equal(child.sourceConversationId, source.id);
  assert.equal(child.permissionMode, PERMISSION_MODE.FULL_ACCESS);
  assert.equal(child.engine, ENGINE.CODEX);
  assert.equal(source.initialProjectId, 'project-a');
  assert.equal(source.initialWorkdir, '/tmp/project-a');
  assert.match(executionCalls[0][5].executionMessage, /total 字段/);
  assert.equal(source.messages[0].assistantKind, ASSISTANT_KIND.DISPATCH);
  assert.equal((await invoke()).conversationId, child.id);
  assert.equal(executionCalls.length, 1);
  finish({ status: 'executed', result: '接口实现完成' });
  await new Promise((resolve) => setImmediate(resolve));
  for (const entry of [source, global]) {
    assert.equal(entry.messages[0].assistantData.status, 'executed');
    assert.equal(entry.messages[0].assistantData.resultSummary, '接口实现完成');
  }
  global.messages = [];
  assert.equal((await invoke()).conversationId, child.id);
  assert.equal(executionCalls.length, 1);
  await assert.rejects(invoke({ ...request, message: '其他任务' }), /requestId/);
  context.console = { warn: () => {} };
  context.handleMessage = async () => { throw new Error('引擎不可用'); };
  const failed = await invoke({ ...request, requestId: 'another-task' });
  assert.ok(failed.conversationId);
  await new Promise((resolve) => setImmediate(resolve));
  for (const entry of [source, global]) {
    assert.equal(entry.messages.at(-1).assistantData.status, 'dispatch_error');
    assert.equal(entry.messages.at(-1).assistantData.resultSummary, '引擎不可用');
  }
});

test('全局助理直接在原派发会话继续，不新建会话，并保留分发卡状态回写', { timeout: 5000 }, async () => {
  const conversations = new Map();
  const createConversation = (title, extra = {}) => {
    const conversation = { id: `conv-${conversations.size}`, title, messages: [], updatedAt: Date.now(), ...extra };
    conversations.set(conversation.id, conversation);
    return conversation;
  };
  const source = createConversation('A 项目', { ...fullConversation, id: 'conv-0', initialProjectId: 'project-a', initialWorkdir: '/tmp/project-a' });
  const global = createConversation('全局助理', { globalEntry: true });
  const target = createConversation('B 任务', {
    originConversationId: global.id,
    initialProjectId: project.id,
    initialWorkspace: 'main',
    initialWorkdir: project.path,
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
  });
  const store = {
    createConversation,
    autoTitle: (message) => message,
    getConversation: (id) => conversations.get(id),
    updateMessage: (convId, msgId, patch) => Object.assign(conversations.get(convId).messages.find((message) => message.id === msgId), patch),
    listConversations: () => [...conversations.values()].map((conversation) => ({
      id: conversation.id, title: conversation.title, globalEntry: !!conversation.globalEntry,
      lastStatus: conversation.id === target.id ? 'executed' : null, lastProject: conversation.initialProjectId || null,
      updatedAt: conversation.updatedAt,
    })),
  };
  const executionCalls = [];
  const running = new Map();
  global.messages.push({
    id: 'dispatch-b', role: 'agent', assistantKind: ASSISTANT_KIND.DISPATCH,
    assistantData: {
      conversationId: target.id, projectId: project.id, projectName: '目标项目 B',
      title: target.title, dispatchedAt: new Date().toISOString(), status: 'executed',
    },
  });
  const sourceCode = fs.readFileSync('app/main.js', 'utf8');
  const functions = sourceCode.slice(sourceCode.indexOf('async function dispatchFromGlobal('), sourceCode.indexOf('async function handleGlobalMessage('));
  const context = {
    store, createHash, ASSISTANT_KIND, TASK_TYPE, createConversationForGlobalTask,
    buildGlobalDispatchExecutionMessage, buildPinnedProjectDispatch, console,
    getGlobalConversation: () => global, resolveProjectWorkdir: () => ({ cwd: project.path }),
    loadConfig: () => ({ defaultEngine: ENGINE.CODEX, defaultModel: 'model-b' }),
    normalizeReasoningEffort: () => 'high', send: () => {}, running,
    require: () => ({ loadProjects: () => [project] }),
    withGlobalAssistantBridge,
    appendGlobalExchange: (entry, message, channel, reply, kind, data) => {
      const record = { id: `message-${entry.messages.length}`, role: 'agent', assistantKind: kind, assistantData: data };
      entry.messages.push(record);
      return { convId: entry.id, msgId: record.id };
    },
    handleMessage: (...args) => { executionCalls.push(args); return new Promise(() => {}); },
  };
  vm.runInNewContext(`${functions}\nthis.run = withConversationGlobalAssistant;`, context);
  const invoke = (tool, input) => context.run(source, null, async (servers) => {
    const connection = JSON.parse(fs.readFileSync(servers[GLOBAL_ASSISTANT_SERVER].args[2], 'utf8'));
    return callTool(connection, tool, input);
  });
  const listed = await invoke(GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS);
  assert.equal(listed.conversations.length, 1);
  assert.equal(listed.conversations[0].conversationId, target.id);
  assert.equal(listed.conversations[0].running, false);
  const input = { conversationId: target.id, message: '补充 total 字段', context: '沿用上次接口约定', requestId: 'continue-b' };
  const result = await invoke(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, input);
  assert.equal(result.status, 'dispatched');
  assert.equal(result.conversationId, target.id);
  assert.equal(result.continued, true);
  assert.equal(conversations.size, 3);
  assert.equal(executionCalls.length, 1);
  assert.equal(executionCalls[0][2], target.id);
  assert.match(executionCalls[0][5].executionMessage, /补充 total 字段/);
  for (const entry of [source, global]) {
    const record = entry.messages.at(-1);
    assert.equal(record.assistantKind, ASSISTANT_KIND.DISPATCH);
    assert.equal(record.assistantData.conversationId, target.id);
    assert.equal(record.assistantData.continued, true);
  }
  assert.equal((await invoke(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, input)).conversationId, target.id);
  assert.equal(executionCalls.length, 1);
  running.set('busy', { convId: target.id });
  assert.equal((await invoke(GLOBAL_ASSISTANT_TOOL.LIST_CONVERSATIONS)).conversations[0].running, true);
  await assert.rejects(invoke(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, { ...input, requestId: 'continue-busy' }), /正在执行/);
  running.clear();
  await assert.rejects(invoke(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, { conversationId: source.id, message: '继续', requestId: 'continue-source' }), /只能继续/);
  await assert.rejects(invoke(GLOBAL_ASSISTANT_TOOL.CONTINUE_CONVERSATION, { conversationId: 'missing', message: '继续', requestId: 'continue-missing' }), /不存在/);
});

test('手动验收自动修复挂载会话桥接，保留分发卡并在退出时清理', async (context) => {
  for (const permissionMode of Object.values(PERMISSION_MODE)) {
    for (const outcome of ['success', 'error', 'abort']) {
      await context.test(`${permissionMode} / ${outcome}`, async () => {
        let saved = {
          ...fullConversation, permissionMode, engine: ENGINE.CLAUDE,
          messages: [
            { id: 'user', role: 'user', text: request.message },
            { id: 'task', role: 'agent', status: 'executed', projectId: project.id, result: '原始结果' },
          ],
        };
        const running = new Map();
        const handlers = new Map();
        let connectionFile;
        const updateMessage = (convId, msgId, patch) => Object.assign(saved.messages.find((message) => message.id === msgId), patch);
        const main = fs.readFileSync('app/main.js', 'utf8');
        vm.runInNewContext(main.slice(main.indexOf("ipcMain.handle('task:runReview'"), main.indexOf("ipcMain.handle('task:listRunning'")), {
          ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
          store: {
            getConversation: () => structuredClone(saved), getProjectSession: () => null,
            updateMessage, appendStage() {}, updateProjectSession() {},
            saveConversation: (conversation) => { saved = structuredClone(conversation); },
          },
          running, AbortController, PERMISSION_MODE, normalizePermissionMode, LEGACY_PERMISSION_MODE,
          PROJECT_BINDING_MODE, projectBindingMode: () => null,
          bindRequirement: (conversation, target) => target,
          require: () => ({ loadProjects: () => [project] }),
          send() {}, canResumeSession: () => false, isCodexProtocolEngine: () => false,
          normalizeReasoningEffort: () => null, normalizeMultiAgentMode: () => null,
          buildConversationContext: () => '', buildTaskAnchor: () => '', getScheduler: () => null,
          withConversationGlobalAssistant: (conversation, signal, run) => withGlobalAssistantBridge({
            getConversation: () => saved, signal, loadProjects: () => [project],
            dispatch: () => {
              saved.messages.push({ id: 'receipt', role: 'agent', assistantKind: ASSISTANT_KIND.DISPATCH });
              return { conversationId: 'child' };
            },
          }, run),
          runLightReview: async (options) => {
            assert.equal(options.signal, running.get('review-task').abortController.signal);
            assert.equal(options.permissionMode, permissionMode);
            const server = options.mcpServers?.[GLOBAL_ASSISTANT_SERVER];
            assert.equal(!!server, permissionMode === PERMISSION_MODE.FULL_ACCESS);
            if (server) {
              connectionFile = server.args[2];
              const connection = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
              await callTool(connection, GLOBAL_ASSISTANT_TOOL.CREATE_CONVERSATION, request);
            }
            if (outcome === 'abort') running.get('review-task').abortController.abort();
            if (outcome !== 'success') throw new Error('修复已中止');
            return { status: 'passed', passed: true, repair: { status: 'executed', sessionId: 'repaired-session', result: '修复完成' } };
          },
        });
        const result = await handlers.get('task:runReview')(null, saved.id, 'task');
        assert.equal(result.ok, true);
        assert.equal(result.review.status, outcome === 'success' ? 'passed' : 'error', result.review.note);
        if (outcome === 'error') assert.match(result.review.note, /修复已中止/);
        assert.equal(running.size, 0);
        if (connectionFile) {
          assert.equal(fs.existsSync(connectionFile), false);
          assert.ok(saved.messages.some((message) => message.id === 'receipt'));
        }
        if (outcome === 'success') assert.equal(saved.messages.find((message) => message.id === 'task').result, '修复完成');
        if (outcome === 'abort') assert.equal(result.review.aborted, true);
      });
    }
  }
});

test('分发卡不冒充来源会话的最新执行轮，界面提供独立会话入口', () => {
  const main = fs.readFileSync('app/main.js', 'utf8');
  const chat = fs.readFileSync('app/renderer/src/components/Chat.jsx', 'utf8');
  assert.match(main, /findPendingQuestion\(conv\.globalEntry \? previousMessages : previousMessages\.filter\(\(item\) => !item\.assistantKind\), replyContext\)/);
  assert.match(main, /m\.role === 'agent' && \(conv\.globalEntry \|\| !m\.assistantKind\)/);
  assert.match(chat, /conv\?\.globalEntry \|\| m\.assistantKind\) return <GlobalAssistantMessage/);
  assert.match(chat, /item\.role === 'agent' && !item\.assistantKind && item\.status === 'executed'/);
  assert.ok(require('../lib/codex').CODEX_MCP_BRIDGE_VERSION >= 3);
});

for (const engine of Object.values(ENGINE)) {
  test(`${engine} 的新建/续接、只读和完全访问均正确注入委派能力`, async (context) => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-delegation-'));
    context.after(() => { test.mock.restoreAll(); delete require.cache[require.resolve('../lib/dispatcher')]; fs.rmSync(workdir, { recursive: true, force: true }); });
    const calls = [];
    const capture = async (prompt, options) => { calls.push({ prompt, options }); return { result: '任务完成', isError: false }; };
    const entries = {
      [ENGINE.CLAUDE]: ['claude', ['callClaude']],
      [ENGINE.CODEX]: ['codex', ['callCodex', 'callCodexSteerable']],
      [ENGINE.JOYCODE]: ['joycode', ['callJoycode', 'callJoycodeSteerable']],
      [ENGINE.DEEPSEEK]: ['deepseek', ['callDeepSeek']],
      [ENGINE.CODEBUDDY]: ['codebuddy', ['callCodebuddy']],
    };
    const [moduleName, names] = entries[engine];
    for (const name of names) test.mock.method(require(`../lib/${moduleName}`), name, capture);
    test.mock.method(require('../app/config'), 'loadConfig', () => ({ headroom: { enabled: false }, builtInBrowserEnabled: false }));
    test.mock.method(require('../lib/memory'), 'readMemoryContextHybrid', async () => ({ project: [], global: [], preference: [], hits: [] }));
    delete require.cache[require.resolve('../lib/dispatcher')];
    const { dispatch } = require('../lib/dispatcher');
    const mcpServers = { [GLOBAL_ASSISTANT_SERVER]: { command: process.execPath, args: ['/tmp/client.js', '--connection', '/tmp/connection.json'] } };
    const dispatchedConversations = [{ conversationId: 'conv-b', title: 'B 任务', projectName: '目标项目 B', status: 'executed', running: false }];
    for (const permissionMode of [PERMISSION_MODE.FULL_ACCESS, PERMISSION_MODE.READ_ONLY, PERMISSION_MODE.WORKSPACE_WRITE]) {
      for (const resumeSessionId of [null, 'existing-session']) {
        await dispatch({ project: { id: 'fixture', path: workdir }, taskType: TASK_TYPE.EXTERNAL, taskDescription: '处理跨项目任务' }, { engine, permissionMode, mcpServers, dispatchedConversations, resumeSessionId });
        const call = calls.at(-1);
        const allowed = permissionMode === PERMISSION_MODE.FULL_ACCESS;
        assert.equal(call.prompt.includes('【全局助理跨项目委派'), allowed);
        assert.equal(call.prompt.includes('B 任务（conv-b）'), allowed);
        if (engine !== ENGINE.DEEPSEEK) assert.equal(!!JSON.parse(call.options.mcpConfig || '{}').mcpServers?.[GLOBAL_ASSISTANT_SERVER], allowed);
      }
    }
  });
}
