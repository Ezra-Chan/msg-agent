export const GENERAL_CONVERSATION_GROUP = '__general__';

function uniqueStrings(values) {
  return [...new Set((values || []).map((value) => String(value || '').trim()).filter(Boolean))];
}

export function conversationProjects(conversation) {
  if (Array.isArray(conversation?.projects) && conversation.projects.length) return conversation.projects;
  return conversation?.lastProject ? [conversation.lastProject] : [];
}

export function conversationGroupProjectIds(conversation) {
  const initialProjectIds = uniqueStrings(conversation?.initialProjectIds);
  if (initialProjectIds.length) return initialProjectIds;
  if (conversation?.initialProjectId) return [conversation.initialProjectId];
  return conversationProjects(conversation).slice(0, 1);
}

export function buildConversationGroup(conversation, {
  requirementTitle,
  projectName = (projectId) => projectId,
  projectFolder = (projectId) => projectId,
  groupNames = {},
} = {}) {
  if (requirementTitle) {
    return {
      id: `requirement:${conversation.requirementId}`,
      requirementId: conversation.requirementId,
      name: requirementTitle,
      folder: '需求',
      kind: 'requirement',
      conversations: [],
    };
  }

  const projectIds = conversationGroupProjectIds(conversation);
  const defaultName = projectIds.length
    ? projectIds.map((projectId) => projectName(projectId)).join('、')
    : '通用会话';
  const id = projectIds.length > 1
    ? `projects:${JSON.stringify(projectIds)}`
    : (projectIds[0] || GENERAL_CONVERSATION_GROUP);
  const customName = String(groupNames[id] || '').trim();
  return {
    id,
    projectId: projectIds[0] || null,
    projectIds,
    name: customName || defaultName,
    defaultName,
    folder: projectIds.length > 1
      ? projectIds.map((projectId) => projectFolder(projectId)).join('、')
      : (projectIds[0] ? projectFolder(projectIds[0]) : ''),
    kind: 'project',
    conversations: [],
  };
}
