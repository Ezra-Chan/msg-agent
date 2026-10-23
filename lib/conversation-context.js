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
  const eligible = (Array.isArray(messages) ? messages : [])
    .filter((message) => message && !message.commandOnly && (message.role === 'user' || message.role === 'agent'))
    .map((message) => ({
      role: message.role === 'user' ? '用户' : '助手',
      text: messageText(message, maxMessageChars),
    }))
    .filter((message) => message.text);
  const recent = eligible.slice(-maxMessages);
  const firstUser = eligible.find((message) => message.role === '用户');
  if (firstUser && !recent.includes(firstUser)) recent.unshift(firstUser);

  if (!recent.length) return '';
  return clipText(recent.map((message) => `${message.role}：\n${message.text}`).join('\n\n'), maxChars);
}

module.exports = { buildConversationContext };
