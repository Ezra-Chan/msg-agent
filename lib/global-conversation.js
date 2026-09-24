'use strict';

const { WORKSPACE_MODE } = require('./conversation-project-binding');
const { buildConversationContext } = require('./conversation-context');
const { PERMISSION_MODE } = require('./permissions');

const GLOBAL_ROUTE_CONFIDENCE = 0.7;
const NON_PROJECT_INTENTS = new Set(['chat', 'memory']);

function isGlobalConversation(conversation) {
  return conversation?.globalEntry === true;
}

function isRoutableProjectDecision(decision) {
  return !!decision
    && !NON_PROJECT_INTENTS.has(decision.intent)
    && !!decision.projectId
    && !!decision.project
    && !decision.project.selfDev
    && (typeof decision.confidence !== 'number' || decision.confidence >= GLOBAL_ROUTE_CONFIDENCE);
}

function buildPinnedProjectDispatch(project, message, followUpTaskType, routedDecision = null) {
  return {
    taskType: followUpTaskType,
    taskDescription: message,
    isWrite: true,
    confidence: 1,
    ...(routedDecision || {}),
    project,
    projectId: project.id,
  };
}

function pinConversationToProject(conversation, projectId, resolveProjectWorkdir) {
  const resolved = resolveProjectWorkdir(projectId, WORKSPACE_MODE.MAIN);
  conversation.initialProjectId = projectId;
  conversation.initialWorkspace = WORKSPACE_MODE.MAIN;
  conversation.initialWorkdir = resolved?.cwd || null;
  return conversation;
}

function buildGlobalDispatchExecutionMessage(message, entryConversation) {
  const context = buildConversationContext(entryConversation?.messages);
  if (!context) return message;
  return `${message}\n\n【全局会话相关历史】\n${context}`;
}

function createConversationForGlobalTask(
  store,
  entryConversation,
  message,
  decision,
  resolveProjectWorkdir,
  defaults = {},
) {
  const extra = {
    engine: defaults.engine || null,
    model: defaults.model || null,
    effort: defaults.effort || null,
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
    originConversationId: entryConversation.id,
  };

  if (decision?.projectId && decision.project && !decision.project.selfDev) {
    const pinned = pinConversationToProject(extra, decision.projectId, resolveProjectWorkdir);
    pinned.initialWorkdir ||= decision.project.path || null;
  }

  return store.createConversation(store.autoTitle(message), extra);
}

module.exports = {
  GLOBAL_ROUTE_CONFIDENCE,
  buildGlobalDispatchExecutionMessage,
  buildPinnedProjectDispatch,
  createConversationForGlobalTask,
  isGlobalConversation,
  isRoutableProjectDecision,
  pinConversationToProject,
};
