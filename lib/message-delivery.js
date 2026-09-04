'use strict';

const DELIVERY_MODE = Object.freeze({
  QUEUE: 'queue',
  SUPPLEMENT: 'supplement',
  BATCH: 'batch',
});
const INDEPENDENT_REQUEST_KINDS = new Set(['request', DELIVERY_MODE.BATCH]);

function normalizeDeliveryMode(mode) {
  if (mode === 'steer') return DELIVERY_MODE.SUPPLEMENT;
  return Object.values(DELIVERY_MODE).includes(mode) ? mode : DELIVERY_MODE.QUEUE;
}

function uniqueTexts(values) {
  const seen = new Set();
  return values
    .map((value) => String(value || '').trim())
    .filter((value) => value && !seen.has(value) && seen.add(value));
}

function buildBatchTaskList(activeTask, message) {
  return uniqueTexts([
    activeTask && activeTask.originalRequest,
    ...((activeTask && activeTask.requests) || [])
      .filter((request) => request && INDEPENDENT_REQUEST_KINDS.has(request.kind))
      .map((request) => request.text),
    message,
  ]);
}

function buildImmediateMessage({ deliveryMode, message, activeTask }) {
  const mode = normalizeDeliveryMode(deliveryMode);
  const text = String(message || '').trim();

  if (mode === DELIVERY_MODE.BATCH) {
    const tasks = buildBatchTaskList(activeTask, text);
    return [
      '【追加批次任务】',
      '这是新增的独立任务，不是对已有任务的替换或转向。',
      '请维护一份当前批次待办，保留此前所有未完成任务，并逐项执行、逐项核对；不得只完成最后收到的一项。',
      '',
      '当前批次必须完成的任务：',
      ...tasks.map((task, index) => `${index + 1}. ${task}`),
    ].join('\n');
  }

  return [
    '【补充当前任务】',
    '以下内容是对当前任务的补充或修正，请合并到当前目标中执行，不要把它当成新的独立任务：',
    text,
  ].join('\n');
}

module.exports = {
  DELIVERY_MODE,
  buildBatchTaskList,
  buildImmediateMessage,
  normalizeDeliveryMode,
};
