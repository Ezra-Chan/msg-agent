'use strict';

const TASK_TYPE = Object.freeze({
  CHAT: 'chat',
  CODE: 'code',
  QUERY: 'query',
  EXTERNAL: 'external',
  UNKNOWN: 'unknown',
});

function resolveFollowUpTaskType(lastAgentMessage) {
  return lastAgentMessage?.decision?.taskType || TASK_TYPE.CHAT;
}

function resolveFollowUpIsWrite(lastAgentMessage) {
  return lastAgentMessage?.decision?.isWrite ?? (resolveFollowUpTaskType(lastAgentMessage) === TASK_TYPE.CODE);
}

async function resolveProjectTurnDispatch(dispatch, message, followUpAgent, opts) {
  if (opts.routedDecision) return dispatch;
  if (opts.answeringQuestion) {
    return {
      ...dispatch,
      taskType: resolveFollowUpTaskType(followUpAgent),
      isWrite: resolveFollowUpIsWrite(followUpAgent),
    };
  }
  const decision = await opts.route(message, {
    ...opts.routeOptions,
    project: dispatch.project,
    followUpContext: followUpAgent?.decision?.taskDescription || '',
  });
  return {
    ...dispatch,
    taskType: decision.taskType === TASK_TYPE.UNKNOWN ? TASK_TYPE.CHAT : decision.taskType,
    isWrite: decision.isWrite === true,
  };
}

module.exports = { TASK_TYPE, resolveFollowUpTaskType, resolveFollowUpIsWrite, resolveProjectTurnDispatch };
