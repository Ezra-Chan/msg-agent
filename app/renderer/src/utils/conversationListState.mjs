// 会话列表里可见的条目：排除自开发会话与全局助理入口。状态徽标计数按这个口径。
export function isListedConversation(conversation) {
  return !!conversation && !conversation.selfDev && !conversation.globalEntry;
}

// 收件箱条目：关联了需求的会话归到侧栏「需求」树下，不再散落在项目分组里。
export function isInboxConversation(conversation) {
  return isListedConversation(conversation) && !conversation.requirementId;
}

export function isGlobalAssistantProcessing({ conversations, currentConversation, runningByConv, pendingByConv, liveProgress }) {
  const globalConversation = (conversations || []).find((conversation) => conversation.globalEntry)
    || (currentConversation?.globalEntry ? currentConversation : null);
  if (!globalConversation) return false;
  return !!runningByConv?.[globalConversation.id]
    || !!pendingByConv?.[globalConversation.id]
    || Object.values(liveProgress || {}).some((task) => task.convId === globalConversation.id);
}
