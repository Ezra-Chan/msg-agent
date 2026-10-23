'use strict';

const DEFAULT_MAX_MESSAGES = 12;
const DEFAULT_MAX_CHARS = 24000;
const DEFAULT_MAX_MESSAGE_CHARS = 6000;

function clipText(text, maxChars) {
  if (text.length <= maxChars) return text;
  const headChars = Math.ceil(maxChars * 0.7);
  const tailChars = maxChars - headChars;
  return `${text.slice(0, headChars)}\n…（中间内容已截断）…\n${text.slice(-tailChars)}`;
}

function messageText(message, maxMessageChars) {
  const content = message && message.role === 'agent'
    ? (message.result || message.liveText || message.text || message.reason)
    : (message && (message.text || message.result || message.liveText || message.reason));
  let text = String(content || '').trim();
  const attachments = Array.isArray(message && message.attachments) ? message.attachments : [];
  if (attachments.length) {
    const attachmentText = attachments
      .slice(0, 3)
      .map((attachment) => attachment.path || attachment.name)
      .filter(Boolean)
      .map((value) => `- ${value}`)
      .join('\n');
    if (attachmentText) text = `${text}${text ? '\n' : ''}附件：\n${attachmentText}`;
  }
  return text ? clipText(text, maxMessageChars) : '';
}

function buildConversationContext(messages, opts = {}) {
  const maxMessages = opts.maxMessages || DEFAULT_MAX_MESSAGES;
  const maxChars = opts.maxChars || DEFAULT_MAX_CHARS;
  const maxMessageChars = opts.maxMessageChars || DEFAULT_MAX_MESSAGE_CHARS;
  const summary = opts.compaction && typeof opts.compaction.summary === 'string'
    ? opts.compaction.summary.trim()
    : '';
  const eligible = (Array.isArray(messages) ? messages : [])
    .filter((message) => message && !message.commandOnly && (message.role === 'user' || message.role === 'agent'))
    .map((message) => ({
      id: message.id || null,
      role: message.role === 'user' ? '用户' : '助手',
      text: messageText(message, maxMessageChars),
    }))
    .filter((message) => message.text);
  // 已压缩过：按消息 ID 排除摘要覆盖的旧消息，后续只带摘要和未覆盖的新消息。
  // 不按位置截断，避免消息移动/删除或 review 切片导致误伤。
  let remaining = eligible;
  let summaryApplicable = false;
  if (summary) {
    const covered = new Set(
      (Array.isArray(opts.compaction.coveredMessageIds) ? opts.compaction.coveredMessageIds : [])
        .map((messageId) => String(messageId || ''))
        .filter(Boolean),
    );
    // 截断点必须在这批消息里，才说明拿到的是完整会话（或包含压缩点的分支）。
    // review 老消息时传入的是压缩点之前的切片，找不到截断点就直接用切片，不拼摘要、也不按 covered 过滤。
    const boundaryPresent = !!opts.compaction.throughMessageId
      && eligible.some((message) => message.id === opts.compaction.throughMessageId);
    if (covered.size && boundaryPresent) {
      remaining = eligible.filter((message) => !message.id || !covered.has(message.id));
      summaryApplicable = true;
    } else if (!covered.size && boundaryPresent) {
      // 兼容旧记录：没有 coveredMessageIds 时按截断点位置排除。
      const cutoff = eligible.findIndex((message) => message.id === opts.compaction.throughMessageId);
      if (cutoff >= 0) {
        remaining = eligible.slice(cutoff + 1);
        summaryApplicable = true;
      }
    }
  }
  const recent = remaining.slice(-maxMessages);
  const firstUser = remaining.find((message) => message.role === '用户');
  if (firstUser && !recent.includes(firstUser)) recent.unshift(firstUser);

  const recentText = recent.length
    ? clipText(recent.map((message) => `${message.role}：\n${message.text}`).join('\n\n'), maxChars)
    : '';
  if (!summaryApplicable) return recentText;
  const summaryText = clipText(summary, opts.maxSummaryChars || 4000);
  return [`【此前对话摘要】\n${summaryText}`, recentText].filter(Boolean).join('\n\n');
}

module.exports = { buildConversationContext };
