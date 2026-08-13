'use strict';

const DEFAULT_MAX_MESSAGES = 4;
const DEFAULT_MAX_CHARS = 12000;
const DEFAULT_MAX_MESSAGE_CHARS = 3000;

function clipText(text, maxChars) {
  if (text.length <= maxChars) return text;
  const headChars = Math.ceil(maxChars * 0.7);
  const tailChars = maxChars - headChars;
  return `${text.slice(0, headChars)}\n…（中间内容已截断）…\n${text.slice(-tailChars)}`;
}

function messageText(message, maxMessageChars) {
  let text = String((message && (message.text || message.liveText)) || '').trim();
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
  const recent = (Array.isArray(messages) ? messages : [])
    .filter((message) => message && (message.role === 'user' || message.role === 'agent'))
    .map((message) => ({
      role: message.role === 'user' ? '用户' : '助手',
      text: messageText(message, maxMessageChars),
    }))
    .filter((message) => message.text)
    .slice(-maxMessages);

  if (!recent.length) return '';
  return clipText(recent.map((message) => `${message.role}：\n${message.text}`).join('\n\n'), maxChars);
}

module.exports = { buildConversationContext };
