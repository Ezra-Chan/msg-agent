'use strict';

const crypto = require('crypto');

const TASK_STATE_VERSION = 1;
const MAX_PROGRESS_CHARS = 1800;

function cleanText(value) {
  return String(value || '').trim();
}

function clipText(value, maxChars) {
  const text = cleanText(value);
  if (!maxChars || text.length <= maxChars) return text;
  const head = Math.ceil(maxChars * 0.7);
  return `${text.slice(0, head)}\n…（中间内容已省略，完整内容仍保存在任务状态中）…\n${text.slice(-(maxChars - head))}`;
}

function questionId(text, index = 0, prefix = 'question') {
  const digest = crypto.createHash('sha256').update(`${prefix}\0${index}\0${cleanText(text)}`).digest('hex').slice(0, 12);
  return `${prefix}:${digest}`;
}

function normalizeQuestions(questions, { messageId = null, prefix = null } = {}) {
  return (Array.isArray(questions) ? questions : []).map((question, index) => {
    const normalized = typeof question === 'string'
      ? { text: cleanText(question), options: [] }
      : { ...question, text: cleanText(question && question.text), options: Array.isArray(question && question.options) ? question.options : [] };
    return {
      ...normalized,
      id: normalized.id || questionId(normalized.text, index, prefix || messageId || 'question'),
      messageId: normalized.messageId || messageId || null,
    };
  }).filter((question) => question.text);
}

function extractConstraints(text) {
  const seen = new Set();
  return cleanText(text)
    .split(/\n+|(?<=[。！？；])/)
    .map((part) => part.replace(/^[-*\d.、\s]+/, '').trim())
    .filter((part) => part && /必须|不要|不能|严禁|务必|需要|要求|只允许|不得|前提|优先|保留|禁止/.test(part))
    .filter((part) => {
      if (seen.has(part)) return false;
      seen.add(part);
      return true;
    });
}

function createTaskState({ id, requestMessageId = null, rawRequest, projectId = null, ts = Date.now() }) {
  const text = cleanText(rawRequest);
  return {
    version: TASK_STATE_VERSION,
    id,
    requestMessageId,
    originalRequest: text,
    requests: text ? [{ messageId: requestMessageId, text, ts, kind: 'request' }] : [],
    constraints: extractConstraints(text),
    decisions: [],
    openQuestions: [],
    projectId,
    workdir: null,
    sessionId: null,
    status: 'active',
    progressSummary: '',
    nextStep: '',
    createdAt: ts,
    updatedAt: ts,
  };
}

function continueTask(state, { id, requestMessageId = null, rawRequest, projectId = null, kind = 'request', ts = Date.now() }) {
  const next = state && state.version === TASK_STATE_VERSION
    ? { ...state }
    : createTaskState({ id, requestMessageId, rawRequest, projectId, ts });
  const text = cleanText(rawRequest);
  next.requests = Array.isArray(next.requests) ? [...next.requests] : [];
  if (text && !next.requests.some((item) => item.messageId && item.messageId === requestMessageId)) {
    next.requests.push({ messageId: requestMessageId, text, ts, kind });
  }
  next.constraints = Array.from(new Set([...(next.constraints || []), ...extractConstraints(text)]));
  if (projectId) next.projectId = projectId;
  next.status = 'active';
  next.updatedAt = ts;
  return next;
}

function recordDecision(state, { replyToMessageId = null, questionId: selectedQuestionId = null, question = '', answer = '', answers = [], ts = Date.now() }) {
  if (!state) return state;
  const next = { ...state, decisions: [...(state.decisions || [])] };
  const normalizedAnswers = Array.isArray(answers) && answers.length
    ? answers.map((item) => ({
      questionId: item.questionId || selectedQuestionId || null,
      question: cleanText(item.question || question),
      answer: cleanText(item.answer),
    }))
    : [{ questionId: selectedQuestionId, question: cleanText(question), answer: cleanText(answer) }];
  for (const item of normalizedAnswers) {
    if (!item.answer) continue;
    const decision = { ...item, replyToMessageId, ts };
    const duplicate = next.decisions.some((saved) => saved.replyToMessageId === replyToMessageId
      && saved.questionId === item.questionId && saved.answer === item.answer);
    if (!duplicate) next.decisions.push(decision);
  }
  const answeredIds = new Set(normalizedAnswers.map((item) => item.questionId).filter(Boolean));
  next.openQuestions = (state.openQuestions || []).filter((item) => {
    if (replyToMessageId && item.messageId !== replyToMessageId) return true;
    if (!answeredIds.size) return false;
    return !answeredIds.has(item.id);
  });
  next.status = next.openQuestions.length ? 'needs_input' : 'active';
  next.updatedAt = ts;
  return next;
}

function applyTaskResult(state, {
  status,
  projectId = null,
  workdir = null,
  sessionId = null,
  result = '',
  reason = '',
  questions = [],
  messageId = null,
  nextStep = '',
  ts = Date.now(),
} = {}) {
  if (!state) return state;
  const normalizedQuestions = normalizeQuestions(questions, { messageId });
  const summary = cleanText(result || reason).replace(/\s+/g, ' ');
  return {
    ...state,
    projectId: projectId || state.projectId || null,
    workdir: workdir || state.workdir || null,
    sessionId: sessionId || state.sessionId || null,
    status: status || state.status,
    progressSummary: summary ? clipText(summary, MAX_PROGRESS_CHARS) : state.progressSummary || '',
    openQuestions: normalizedQuestions,
    nextStep: nextStep || (normalizedQuestions.length
      ? `等待回答：${normalizedQuestions.map((item) => item.text).join('；')}`
      : status === 'dispatch_error' ? '根据错误信息恢复任务' : '等待用户进一步指示'),
    updatedAt: ts,
  };
}

function collectMessageQuestions(message) {
  if (!message) return [];
  const questions = normalizeQuestions(message.questions, { messageId: message.id || null });
  const workers = message.orchestration && Array.isArray(message.orchestration.workers)
    ? message.orchestration.workers
    : [];
  for (const worker of workers) {
    questions.push(...normalizeQuestions(worker && worker.questions, {
      messageId: message.id || null,
      prefix: `${message.id}:${worker && worker.subtaskId}`,
    }));
  }
  return questions;
}

function rebuildTaskState(state, messages) {
  if (!state) return null;
  // 纯斜杠命令记录不是任务请求，不能改变任务锚点。
  const retainedMessages = (Array.isArray(messages) ? messages : []).filter((message) => message && !message.commandOnly);
  if (!retainedMessages.length) return null;

  const messagesById = new Map(retainedMessages.map((message) => [message.id, message]));
  const requestEntries = Array.isArray(state.requests) ? state.requests : [];
  const requestsByMessageId = new Map(
    requestEntries.filter((request) => request && request.messageId).map((request) => [request.messageId, request]),
  );

  let initialMessage = state.requestMessageId ? messagesById.get(state.requestMessageId) : null;
  if (state.requestMessageId && (!initialMessage || initialMessage.role !== 'user')) return null;
  if (!initialMessage) {
    const firstRetainedRequest = requestEntries.find((request) => request && messagesById.has(request.messageId));
    initialMessage = firstRetainedRequest ? messagesById.get(firstRetainedRequest.messageId) : null;
  }
  if (!initialMessage) {
    const cutoffTs = Number(retainedMessages[retainedMessages.length - 1].ts);
    if (Number.isFinite(cutoffTs) && Number.isFinite(Number(state.createdAt)) && Number(state.createdAt) > cutoffTs) {
      return null;
    }
    initialMessage = retainedMessages.find((message) => message.role === 'user') || null;
  }
  if (!initialMessage) return null;

  const initialIndex = retainedMessages.indexOf(initialMessage);
  const initialRequest = requestsByMessageId.get(initialMessage.id);
  const initialText = state.requestMessageId === initialMessage.id && state.originalRequest
    ? state.originalRequest
    : (initialRequest && initialRequest.text) || initialMessage.text;
  const initialTs = Number.isFinite(Number(initialMessage.ts)) ? Number(initialMessage.ts) : Number(state.createdAt) || Date.now();
  let rebuilt = createTaskState({
    id: state.id,
    requestMessageId: initialMessage.id,
    rawRequest: initialText,
    ts: initialTs,
  });
  if (Number.isFinite(Number(state.createdAt))) rebuilt.createdAt = Number(state.createdAt);

  for (let index = initialIndex + 1; index < retainedMessages.length; index++) {
    const message = retainedMessages[index];
    const ts = Number.isFinite(Number(message.ts)) ? Number(message.ts) : rebuilt.updatedAt;
    if (message.role === 'user') {
      const request = requestsByMessageId.get(message.id);
      const kind = (request && request.kind) || (message.replyToMessageId ? 'decision' : 'request');
      rebuilt = continueTask(rebuilt, {
        id: state.id,
        requestMessageId: message.id,
        rawRequest: (request && request.text) || message.text,
        kind,
        ts,
      });
      if (!message.replyToMessageId) continue;

      const questions = collectMessageQuestions(messagesById.get(message.replyToMessageId));
      const questionById = new Map(questions.map((question) => [question.id, question]));
      const sourceDecisions = (state.decisions || []).filter((decision) => (
        decision && decision.replyToMessageId === message.replyToMessageId
      ));
      const selectedQuestionId = message.questionId || null;
      const selectedQuestion = questionById.get(selectedQuestionId)
        || sourceDecisions.find((decision) => decision.questionId === selectedQuestionId)
        || null;
      const answers = Array.isArray(message.answers) ? message.answers.map((answer) => {
        const normalized = typeof answer === 'string' ? { answer } : { ...(answer || {}) };
        const answerQuestionId = normalized.questionId || selectedQuestionId;
        const sourceDecision = sourceDecisions.find((decision) => decision.questionId === answerQuestionId);
        return {
          ...normalized,
          questionId: answerQuestionId,
          question: normalized.question || (questionById.get(answerQuestionId) || {}).text
            || (sourceDecision && sourceDecision.question) || '',
        };
      }) : [];
      rebuilt = recordDecision(rebuilt, {
        replyToMessageId: message.replyToMessageId,
        questionId: selectedQuestionId,
        question: selectedQuestion ? (selectedQuestion.text || selectedQuestion.question || '') : '',
        answer: message.text,
        answers,
        ts,
      });
      continue;
    }

    if (message.role !== 'agent') continue;
    rebuilt = applyTaskResult(rebuilt, {
      status: message.status,
      projectId: message.projectId,
      workdir: message.workdir,
      sessionId: message.sessionId,
      result: message.result,
      reason: message.reason,
      questions: message.status === 'needs_input' ? message.questions : [],
      messageId: message.id,
      ts,
    });
  }

  return rebuilt;
}

function findPendingQuestion(messages, replyContext = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const explicitId = cleanText(replyContext.replyToMessageId);
  const candidates = explicitId
    ? list.filter((message) => message && message.id === explicitId)
    : [[...list].reverse().find((message) => message && message.role === 'agent')].filter(Boolean);
  for (const message of candidates) {
    if (!message || message.role !== 'agent') continue;
    const resolvedQuestionIds = new Set(Array.isArray(message.resolvedQuestionIds) ? message.resolvedQuestionIds : []);
    const directQuestions = message.questionResolvedAt
      ? []
      : normalizeQuestions(message.questions, { messageId: message.id })
        .filter((question) => !resolvedQuestionIds.has(question.id));
    if (message.status === 'needs_input' && directQuestions.length) {
      return { message, questions: directQuestions, worker: null, orchestration: false };
    }
    const orchestration = message.orchestration;
    if (!orchestration || !Array.isArray(orchestration.workers)) continue;
    const worker = orchestration.workers.find((item) => item && item.status === 'needs_input');
    if (!worker) continue;
    const workerQuestions = normalizeQuestions(worker.questions, { messageId: message.id, prefix: `${message.id}:${worker.subtaskId}` });
    if (workerQuestions.length) return { message, questions: workerQuestions, worker, orchestration: true };
  }
  return null;
}

function buildTaskAnchor(state, { compact = true, excludeMessageId = null } = {}) {
  if (!state) return '';
  const sections = [`任务 ID：${state.id}`];
  if (state.originalRequest && state.requestMessageId !== excludeMessageId) {
    sections.push(`原始目标：\n${clipText(state.originalRequest, compact ? 1200 : 12000)}`);
  }
  if (state.constraints && state.constraints.length) {
    sections.push(`不可丢约束：\n${state.constraints.slice(compact ? -10 : 0).map((item) => `- ${clipText(item, 400)}`).join('\n')}`);
  }
  const followUps = (state.requests || []).filter((item, index) => index > 0 && item.messageId !== excludeMessageId && item.kind !== 'decision');
  if (followUps.length) {
    const selected = compact ? followUps.slice(-4) : followUps;
    sections.push(`后续补充：\n${selected.map((item) => `- ${clipText(item.text, compact ? 600 : 3000)}`).join('\n')}`);
  }
  if (state.decisions && state.decisions.length) {
    const selected = compact ? state.decisions.slice(-8) : state.decisions;
    sections.push(`已确认决策：\n${selected.map((item) => `- ${item.question ? `${clipText(item.question, 300)} → ` : ''}${clipText(item.answer, 500)}`).join('\n')}`);
  }
  const current = [
    state.projectId ? `项目：${state.projectId}` : '',
    state.workdir ? `工作目录：${state.workdir}` : '',
    state.status ? `状态：${state.status}` : '',
    state.progressSummary ? `最近进展：${clipText(state.progressSummary, compact ? 800 : 2400)}` : '',
    state.nextStep ? `下一步：${clipText(state.nextStep, 800)}` : '',
  ].filter(Boolean);
  if (current.length) sections.push(current.join('\n'));
  return `【任务状态锚点】\n${sections.join('\n\n')}`;
}

module.exports = {
  TASK_STATE_VERSION,
  normalizeQuestions,
  createTaskState,
  continueTask,
  recordDecision,
  applyTaskResult,
  rebuildTaskState,
  findPendingQuestion,
  buildTaskAnchor,
};
