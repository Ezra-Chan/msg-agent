'use strict';

const { WORKSPACE_MODE } = require('./conversation-project-binding');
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

function createConversationForGlobalTask(store, entryConversation, message, decision, resolveProjectWorkdir) {
  const extra = {
    engine: entryConversation.engine || null,
    model: entryConversation.model || null,
    effort: entryConversation.effort || null,
    multiAgentMode: entryConversation.multiAgentMode || null,
    permissionMode: PERMISSION_MODE.FULL_ACCESS,
    originConversationId: entryConversation.id,
  };

  if (isRoutableProjectDecision(decision)) {
    const pinned = pinConversationToProject(extra, decision.projectId, resolveProjectWorkdir);
    pinned.initialWorkdir ||= decision.project.path || null;
  }

  return store.createConversation(store.autoTitle(message), extra);
}

module.exports = {
  GLOBAL_ROUTE_CONFIDENCE,
  buildPinnedProjectDispatch,
  createConversationForGlobalTask,
  isGlobalConversation,
  isRoutableProjectDecision,
  pinConversationToProject,
};
