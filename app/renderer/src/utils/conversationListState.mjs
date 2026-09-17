export function isInboxConversation(conversation) {
  return !!conversation && !conversation.selfDev && !conversation.globalEntry;
}

export function isGlobalAssistantProcessing({ conversations, currentConversation, runningByConv, pendingByConv, liveProgress }) {
  const globalConversation = (conversations || []).find((conversation) => conversation.globalEntry)
    || (currentConversation?.globalEntry ? currentConversation : null);
  if (!globalConversation) return false;
  return !!runningByConv?.[globalConversation.id]
    || !!pendingByConv?.[globalConversation.id]
    || Object.values(liveProgress || {}).some((task) => task.convId === globalConversation.id);
}
