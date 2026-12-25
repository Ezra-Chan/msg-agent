'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-store-'));
process.env.MSG_AGENT_DATA = dataDir;
const store = require('../lib/store');
const { ASSISTANT_KIND } = require('../lib/global-assistant');
const {
  createTaskState,
  continueTask,
  recordDecision,
  applyTaskResult,
} = require('../lib/task-context');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('需求绑定在会话落盘、列表、分叉和清空后保持不变', () => {
  const extra = { initialProjectId: 'project-a', initialWorkdir: '/worktrees/requirement-a', requirementId: 'requirement-a', discussionOnly: true };
  const conversation = store.createConversation('需求讨论', extra);
  store.appendMessage(conversation.id, { role: 'user', text: '讨论方案' });
  const branch = store.branchConversation(conversation.id);
  for (const current of [store.getConversation(conversation.id), branch, store.clearConversation(conversation.id)]) {
    for (const [key, value] of Object.entries(extra)) assert.equal(current[key], value);
  }
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).requirementId, extra.requirementId);
});

test('创建会话时支持需求名称作为默认别名', () => {
  const conversation = store.createConversation(null, { alias: '  自营逆向分析  ' });
  assert.equal(conversation.alias, '自营逆向分析');
  assert.equal(store.getConversation(conversation.id).alias, '自营逆向分析');
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).alias, '自营逆向分析');
});

test('会话和索引以完整 JSON 落盘', () => {
  const conversation = store.createConversation('原子写测试');
  store.appendMessage(conversation.id, { role: 'user', text: 'hello' });

  const conversationFile = path.join(dataDir, 'conversations', `${conversation.id}.json`);
  const indexFile = path.join(dataDir, 'conversations', 'index.json');
  assert.equal(conversation.permissionMode, 'acceptEdits');
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(conversationFile, 'utf8')));
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(indexFile, 'utf8')));
  assert.deepEqual(
    fs.readdirSync(path.join(dataDir, 'conversations')).filter((file) => file.endsWith('.tmp')),
    [],
  );
});

test('项目会话的全局助理回执不覆盖原任务状态或手动完成锚点', () => {
  const conversation = store.createConversation('来源项目', { sourceConversationId: 'parent-a' });
  const task = store.appendMessage(conversation.id, { role: 'agent', status: 'needs_input', text: '需要确认接口' });
  const receipt = store.appendMessage(conversation.id, {
    role: 'agent', status: 'dispatched', assistantKind: ASSISTANT_KIND.DISPATCH,
    assistantData: { conversationId: 'target-b' },
  });
  assert.equal(store.getConversation(conversation.id).sourceConversationId, 'parent-a');
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).lastStatus, 'needs_input');
  store.setManualDone(conversation.id);
  assert.equal(store.getConversation(conversation.id).manualDoneAt, task.id);
  store.updateMessage(conversation.id, receipt.id, { status: 'dispatch_error' });
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).lastStatus, 'executed');
  const global = store.createConversation('全局', { globalEntry: true });
  store.appendMessage(global.id, { role: 'agent', status: 'dispatched', assistantKind: ASSISTANT_KIND.DISPATCH });
  assert.equal(store.listConversations().find((item) => item.id === global.id).lastStatus, 'dispatched');
});

test('用户消息保存选中的代码与行号，重新读取后仍可展示', () => {
  const conversation = store.createConversation('选区上下文测试');
  const editorContext = {
    path: 'src/demo.js', startLine: 3, endLine: 4,
    selectedText: 'const answer = 42;\nconsole.log(answer);',
  };
  const userMessage = store.appendMessage(conversation.id, {
    role: 'user', text: '解释这段代码', editorContext,
  });
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'conversations', `${conversation.id}.json`), 'utf8'));

  assert.deepEqual(userMessage.editorContext, editorContext);
  assert.deepEqual(saved.messages.find((entry) => entry.id === userMessage.id).editorContext, editorContext);
});

test('全局任务入口保持唯一并写入索引标记', () => {
  const legacy = store.createConversation('旧全局入口', {
    engine: 'codex',
    globalEntry: true,
    permissionMode: 'acceptEdits',
  });
  const first = store.getOrCreateGlobalConversation({ engine: 'codex' });
  const second = store.getOrCreateGlobalConversation({ engine: 'claude' });

  assert.equal(first.id, legacy.id);
  assert.equal(second.id, first.id);
  assert.equal(second.engine, 'codex');
  assert.equal(second.globalEntry, true);
  assert.equal(second.permissionMode, 'bypassPermissions');
  assert.equal(store.listConversations().find((item) => item.id === first.id).globalEntry, true);
});

test('外部渠道消息保留来源和远程投递 ID', () => {
  const conversation = store.createConversation('外部消息');
  const message = store.appendMessage(conversation.id, {
    role: 'user',
    text: '继续执行',
    source: 'joyanywhere',
    remoteDeliveryId: 'mobile-1',
  });
  const saved = store.getConversation(conversation.id).messages.find((item) => item.id === message.id);
  assert.equal(saved.source, 'joyanywhere');
  assert.equal(saved.remoteDeliveryId, 'mobile-1');
});

test('会话持续目标支持设置和清除', () => {
  const conversation = store.createConversation('持续目标测试');
  const updated = store.setConversationGoal(conversation.id, '完成消息中心重构');
  assert.equal(updated.goal, '完成消息中心重构');
  assert.equal(store.getConversation(conversation.id).goal, '完成消息中心重构');

  store.setConversationGoal(conversation.id, null);
  assert.equal(store.getConversation(conversation.id).goal, null);
});

test('会话置顶状态支持设置和清除', () => {
  const conversation = store.createConversation('置顶测试');

  assert.equal(store.setPinned(conversation.id, true), true);
  assert.equal(store.getConversation(conversation.id).pinned, true);
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).pinned, true);

  assert.equal(store.setPinned(conversation.id, false), true);
  assert.equal(store.getConversation(conversation.id).pinned, undefined);
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).pinned, false);
});

test('任务状态和 session 上下文指纹会持久化', () => {
  const conversation = store.createConversation('上下文状态');
  store.setActiveTask(conversation.id, { version: 1, id: 'task-1', originalRequest: '保留原始需求' });
  store.updateProjectSession(
    conversation.id,
    'project-a',
    'session-a',
    '/tmp/project-a',
    'codex',
    'workspace-write',
    'bridge-v1',
    { policyVersion: 'policy-v1', memoryHash: 'memory-v1' },
    'GPT-6-Astra-joybuilder',
  );

  const saved = store.getConversation(conversation.id);
  assert.equal(saved.activeTask.originalRequest, '保留原始需求');
  assert.equal(saved.projectSessions['project-a'].contextState.policyVersion, 'policy-v1');
  assert.equal(saved.projectSessions['project-a'].model, 'GPT-6-Astra-joybuilder');

  store.updateProjectSession(conversation.id, 'project-a', 'session-a', '/tmp/project-a', 'codex', 'workspace-write', 'bridge-v1');
  assert.equal(store.getProjectSession(conversation.id, 'project-a').contextState.memoryHash, 'memory-v1');
  assert.equal(store.getProjectSession(conversation.id, 'project-a').model, 'GPT-6-Astra-joybuilder');
  store.updateProjectSession(conversation.id, 'project-a', 'session-b', '/tmp/project-a', 'codex', 'workspace-write', 'bridge-v1');
  assert.equal(store.getProjectSession(conversation.id, 'project-a').contextState, null);
  assert.equal(store.getProjectSession(conversation.id, 'project-a').model, undefined);
});

test('从历史消息分支时任务状态只保留分叉点前的内容', () => {
  const conversation = store.createConversation('任务状态分支');
  const initial = store.appendMessage(conversation.id, {
    id: 'user-initial',
    role: 'user',
    text: '实现上下文恢复。必须保留原始需求。',
    ts: 1,
  });
  let task = createTaskState({
    id: 'task-branch',
    requestMessageId: initial.id,
    rawRequest: initial.text,
    ts: 1,
  });

  const firstResult = store.appendMessage(conversation.id, {
    id: 'agent-first',
    role: 'agent',
    status: 'done',
    projectId: 'msg-agent',
    workdir: '/tmp/msg-agent',
    sessionId: 'session-first',
    result: '已完成基础分析',
    ts: 2,
  });
  task = applyTaskResult(task, {
    status: firstResult.status,
    projectId: firstResult.projectId,
    workdir: firstResult.workdir,
    sessionId: firstResult.sessionId,
    result: firstResult.result,
    messageId: firstResult.id,
    ts: 2,
  });

  const branchPoint = store.appendMessage(conversation.id, {
    id: 'user-branch-point',
    role: 'user',
    text: '只修改分叉逻辑，不要改其他功能。',
    ts: 3,
  });
  task = continueTask(task, {
    id: task.id,
    requestMessageId: branchPoint.id,
    rawRequest: branchPoint.text,
    ts: 3,
  });

  const question = store.appendMessage(conversation.id, {
    id: 'agent-question',
    role: 'agent',
    status: 'needs_input',
    questions: [{ id: 'question-1', text: '是否继续？' }],
    result: '等待确认',
    ts: 4,
  });
  task = applyTaskResult(task, {
    status: question.status,
    questions: question.questions,
    result: question.result,
    messageId: question.id,
    ts: 4,
  });

  const answer = store.appendMessage(conversation.id, {
    id: 'user-answer',
    role: 'user',
    text: '继续',
    replyToMessageId: question.id,
    questionId: 'question-1',
    ts: 5,
  });
  task = continueTask(task, {
    id: task.id,
    requestMessageId: answer.id,
    rawRequest: answer.text,
    kind: 'decision',
    ts: 5,
  });
  task = recordDecision(task, {
    replyToMessageId: question.id,
    questionId: 'question-1',
    question: '是否继续？',
    answer: answer.text,
    ts: 5,
  });

  const futureResult = store.appendMessage(conversation.id, {
    id: 'agent-future',
    role: 'agent',
    status: 'done',
    result: '分叉点后的未来进展',
    ts: 6,
  });
  task = applyTaskResult(task, {
    status: futureResult.status,
    result: futureResult.result,
    messageId: futureResult.id,
    ts: 6,
  });
  const futureRequest = store.appendMessage(conversation.id, {
    id: 'user-future',
    role: 'user',
    text: '后续需求：禁止保留旧实现。',
    ts: 7,
  });
  task = continueTask(task, {
    id: task.id,
    requestMessageId: futureRequest.id,
    rawRequest: futureRequest.text,
    ts: 7,
  });
  store.setActiveTask(conversation.id, task);

  const branch = store.branchConversation(conversation.id, branchPoint.id);
  assert.deepEqual(branch.messages.map((message) => message.id), [initial.id, firstResult.id, branchPoint.id]);
  assert.deepEqual(branch.activeTask.requests.map((request) => request.messageId), [initial.id, branchPoint.id]);
  assert.deepEqual(branch.activeTask.constraints, ['必须保留原始需求。', '只修改分叉逻辑，不要改其他功能。']);
  assert.deepEqual(branch.activeTask.decisions, []);
  assert.equal(branch.activeTask.status, 'active');
  assert.equal(branch.activeTask.progressSummary, '已完成基础分析');
  assert.doesNotMatch(JSON.stringify(branch.activeTask), /未来进展|禁止保留旧实现/);

  const decisionBranch = store.branchConversation(conversation.id, answer.id);
  assert.equal(decisionBranch.activeTask.decisions.length, 1);
  assert.equal(decisionBranch.activeTask.decisions[0].answer, '继续');
  assert.doesNotMatch(JSON.stringify(decisionBranch.activeTask), /未来进展|禁止保留旧实现/);
});

test('新会话保存默认引擎和自定义模型', () => {
  const conversation = store.createConversation('自定义模型测试', {
    engine: 'codex',
    model: 'GPT-5.6-Sol-joybuilder',
    effort: 'high',
    multiAgentMode: 'ultra',
  });
  const saved = store.getConversation(conversation.id);

  assert.equal(saved.engine, 'codex');
  assert.equal(saved.model, 'GPT-5.6-Sol-joybuilder');
  assert.equal(saved.effort, 'high');
  assert.equal(saved.multiAgentMode, 'ultra');

  const branch = store.branchConversation(conversation.id);
  assert.equal(branch.effort, 'high');
  assert.equal(branch.multiAgentMode, 'ultra');
});

test('分支会话继承用户选定的项目和固定目录', () => {
  const conversation = store.createConversation('固定项目测试', {
    initialProjectId: 'project-a',
    initialProjectIds: ['project-a', 'project-b'],
    initialWorkspace: 'backup',
    initialWorkdir: '/tmp/project-a-backup',
  });

  const branch = store.branchConversation(conversation.id);

  assert.equal(branch.initialProjectId, 'project-a');
  assert.deepEqual(branch.initialProjectIds, ['project-a', 'project-b']);
  assert.equal(branch.initialWorkspace, 'backup');
  assert.equal(branch.initialWorkdir, '/tmp/project-a-backup');
});

test('多选项目的会话摘要和分叉保留完整项目集合', () => {
  const conversation = store.createConversation('多项目测试', {
    initialProjectId: 'project-a',
    initialProjectIds: ['project-a', 'project-b', 'project-c'],
  });
  const summary = store.listConversations().find((item) => item.id === conversation.id);

  assert.deepEqual(summary.initialProjectIds, ['project-a', 'project-b', 'project-c']);
  assert.deepEqual(summary.projects, ['project-a', 'project-b', 'project-c']);
  assert.deepEqual(store.branchConversation(conversation.id).initialProjectIds, ['project-a', 'project-b', 'project-c']);
});

test('会话分组自定义名持久化，空值恢复默认', () => {
  const groupId = 'projects:["project-a","project-b"]';
  assert.equal(store.setConversationGroupName(groupId, '  联合排查  '), '联合排查');
  assert.equal(store.listConversationGroupNames()[groupId], '联合排查');

  assert.equal(store.setConversationGroupName(groupId, '   '), '');
  assert.equal(store.listConversationGroupNames()[groupId], undefined);
  assert.throws(() => store.setConversationGroupName('', '无效'), /分组不存在/);
});

test('导入的外部 Session 元数据随会话持久化', () => {
  const importedSession = {
    engine: 'codex',
    sessionId: 'external-session',
    source: 'cli',
    importedAt: 123,
  };
  const conversation = store.createConversation('外部会话', { importedSession });

  assert.deepEqual(store.getConversation(conversation.id).importedSession, importedSession);

  store.clearConversation(conversation.id);
  assert.equal(store.getConversation(conversation.id).importedSession, null);
});

test('上下文压缩摘要随会话持久化，清空会话时移除', () => {
  const conversation = store.createConversation('压缩摘要');
  store.appendMessage(conversation.id, { role: 'user', id: 'm-context-1', text: '第一轮需求' });

  const compaction = store.setContextCompaction(conversation.id, {
    summary: '已完成第一轮改造',
    throughMessageId: 'm-context-1',
    coveredMessageIds: ['m-context-1'],
    before: 12000,
  });
  assert.equal(compaction.summary, '已完成第一轮改造');
  assert.deepEqual(compaction.coveredMessageIds, ['m-context-1']);
  assert.equal(store.getConversation(conversation.id).contextCompaction.throughMessageId, 'm-context-1');

  store.clearConversation(conversation.id);
  assert.equal(store.getConversation(conversation.id).contextCompaction, undefined);
});

test('DSH 摘要压缩使原生会话失效，下一轮按摘要重建且不影响其他引擎', () => {
  const conversation = store.createConversation('DSH 压缩');
  conversation.sessionEngine = 'deepseek';
  conversation.sessionId = 'root-session';
  store.saveConversation(conversation);
  store.updateProjectSession(conversation.id, 'dsh-project', 'dsh-session', '/tmp/dsh', 'deepseek');
  store.updateProjectSession(conversation.id, 'codex-project', 'codex-session', '/tmp/codex', 'codex');
  store.setContextCompaction(conversation.id, { summary: '完成第一步' });
  const saved = store.getConversation(conversation.id);
  assert.equal(saved.sessionId, null);
  assert.equal(saved.projectSessions['dsh-project'].sessionId, null);
  assert.equal(saved.projectSessions['dsh-project'].workdir, '/tmp/dsh');
  assert.equal(saved.projectSessions['codex-project'].sessionId, 'codex-session');
});

test('分支只保留覆盖消息都还在的压缩摘要', () => {
  const conversation = store.createConversation('压缩摘要分支');
  store.appendMessage(conversation.id, { role: 'user', id: 'm-compact-1', text: '第一轮' });
  store.appendMessage(conversation.id, { role: 'agent', id: 'm-compact-2', text: '第一轮结果' });
  store.appendMessage(conversation.id, { role: 'user', id: 'm-compact-3', text: '第二轮' });
  store.setContextCompaction(conversation.id, {
    summary: '前两轮摘要',
    throughMessageId: 'm-compact-2',
    coveredMessageIds: ['m-compact-1', 'm-compact-2'],
  });

  const kept = store.branchConversation(conversation.id, 'm-compact-3');
  assert.equal(kept.contextCompaction.summary, '前两轮摘要');

  const dropped = store.branchConversation(conversation.id, 'm-compact-1');
  assert.equal(dropped.contextCompaction, undefined);
});

test('会话别名写入会话和索引，空值可清除', () => {
  const conversation = store.createConversation('自动生成标题');

  assert.equal(store.setAlias(conversation.id, ' 修复登录页白屏 '), '修复登录页白屏');
  assert.equal(store.getConversation(conversation.id).alias, '修复登录页白屏');
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).alias, '修复登录页白屏');

  assert.equal(store.setAlias(conversation.id, '  '), '');
  assert.equal(store.getConversation(conversation.id).alias, undefined);
  assert.equal(store.listConversations().find((item) => item.id === conversation.id).alias, '');
});

test('重命名失败时清理临时文件且不留下半文件', () => {
  const renameSync = fs.renameSync;
  fs.renameSync = () => { throw new Error('rename failed'); };

  try {
    assert.throws(() => store.createConversation('失败测试'), /rename failed/);
  } finally {
    fs.renameSync = renameSync;
  }

  assert.deepEqual(
    fs.readdirSync(path.join(dataDir, 'conversations')).filter((file) => file.endsWith('.tmp')),
    [],
  );
});
