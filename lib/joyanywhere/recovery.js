'use strict';

const { DELIVERY_RECOVERY_ACTION } = require('./constants');

function findRemoteUserMessage(conversation, clientMsgId) {
  return (conversation?.messages || []).find((message) => (
    message?.role === 'user' && message.remoteDeliveryId === clientMsgId
  )) || null;
}

function relatedAgentMessages(conversation, requestMessageId) {
  return (conversation?.messages || []).filter((message) => (
    message?.role === 'agent' && message.requestMessageId === requestMessageId
  ));
}

function taskIncludesRequest(activeTask, requestMessageId) {
  if (!activeTask || !requestMessageId) return false;
  if (activeTask.requestMessageId === requestMessageId) return true;
  return (activeTask.requests || []).some((request) => request?.messageId === requestMessageId);
}

function hasResumableSession(conversation, agentMessage, requestMessageId) {
  if (agentMessage?.sessionId) return true;
  const activeTask = conversation?.activeTask;
  if (!taskIncludesRequest(activeTask, requestMessageId)) return false;
  if (activeTask.sessionId) return true;
  if (conversation.selfDev && conversation.sessionId) return true;
  const projectId = agentMessage?.projectId || activeTask.projectId;
  return !!(projectId && conversation.projectSessions?.[projectId]?.sessionId);
}

function inspectDeliveryRecovery(conversation, clientMsgId) {
  if (!conversation) {
    return { action: DELIVERY_RECOVERY_ACTION.MANUAL, reason: '产品会话不存在，无法安全恢复' };
  }
  const userMessage = findRemoteUserMessage(conversation, clientMsgId);
  if (!userMessage) return { action: DELIVERY_RECOVERY_ACTION.REPLAY, reason: '消息尚未进入产品会话' };

  const agents = relatedAgentMessages(conversation, userMessage.id);
  const latestAgent = agents[agents.length - 1] || null;
  if (!latestAgent) {
    return {
      action: DELIVERY_RECOVERY_ACTION.RESUME,
      requestMessageId: userMessage.id,
      reason: '用户消息已入库但尚未创建执行任务',
    };
  }
  if (latestAgent.status && latestAgent.status !== 'running') {
    return {
      action: DELIVERY_RECOVERY_ACTION.COMPLETE,
      requestMessageId: userMessage.id,
      resultMessageId: latestAgent.id,
      reason: '对应执行结果已落库',
    };
  }
  if (hasResumableSession(conversation, latestAgent, userMessage.id)) {
    return {
      action: DELIVERY_RECOVERY_ACTION.RESUME,
      requestMessageId: userMessage.id,
      resultMessageId: latestAgent.id,
      reason: '对应任务未完成，使用已有 Agent session 续接',
    };
  }
  return {
    action: DELIVERY_RECOVERY_ACTION.MANUAL,
    requestMessageId: userMessage.id,
    resultMessageId: latestAgent.id,
    reason: '任务可能已产生外部副作用，但缺少可续接的 Agent session',
  };
}

module.exports = { inspectDeliveryRecovery };
