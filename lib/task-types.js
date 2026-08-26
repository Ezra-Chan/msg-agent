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

module.exports = { TASK_TYPE, resolveFollowUpTaskType };
