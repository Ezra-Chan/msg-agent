'use strict';

// DSH 的底层会话不续接，每轮都按产品记录重建上下文，没有可交给引擎的 /compact。
// 这里把较早的历史对话压成一份「应用层摘要」存到会话上，后续 prompt 只带摘要 + 截断点之后的新消息。
// 注意：它不是 DSH 的原生 compaction，不影响正在执行的单轮上下文，只影响下一轮重建的 prompt。
const DEFAULT_RETAIN_CHARS = 12000;
const DEFAULT_MAX_SOURCE_CHARS = 60000;
const MAX_SUMMARY_CHARS = 4000;
// DSH 没有暴露压缩后的 contextPressure 投影，这里用字符数估一个展示值。CJK 按 2 字符/token 估，
// 比 4 字符/token 保守，避免环形占用显示得过于乐观。
const ESTIMATE_CHARS_PER_TOKEN = 2;
const ESTIMATE_FIXED_OVERHEAD = 1200;

function messageText(message) {
  const content = message && message.role === 'agent'
    ? (message.result || message.text || message.liveText || message.reason)
    : (message && (message.text || message.result || message.liveText || message.reason));
  return String(content || '').replace(/\n{3,}/g, '\n\n').trim();
}

function eligibleMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message && !message.commandOnly && (message.role === 'user' || message.role === 'agent'));
}

function transcriptLine(message) {
  const text = messageText(message);
  if (!text) return '';
  return `${message.role === 'user' ? '用户' : '助手'}：${text}`;
}

function selectCompactionSource(messages, opts = {}) {
  const retainChars = Number.isFinite(opts.retainChars)
    ? Math.max(0, opts.retainChars)
    : DEFAULT_RETAIN_CHARS;
  const maxChars = Number.isFinite(opts.maxChars)
    ? Math.max(0, opts.maxChars)
    : DEFAULT_MAX_SOURCE_CHARS;
  const all = eligibleMessages(messages)
    .map((message) => ({ message, line: transcriptLine(message) }))
    .filter((item) => item.line);
  if (!all.length) return null;

  // 已摘要过的消息按 ID 记录，不按位置猜。消息被移动、删除或分支后，ID 集合仍然准确。
  const covered = new Set(
    (Array.isArray(opts.coveredMessageIds) ? opts.coveredMessageIds : [])
      .map((id) => String(id || ''))
      .filter(Boolean),
  );
  // 兼容旧记录：只有 throughMessageId 时，把它之前的消息都视为已覆盖。
  if (!covered.size && opts.throughMessageId) {
    const cutoff = all.findIndex((item) => item.message.id === opts.throughMessageId);
    if (cutoff >= 0) {
      for (const item of all.slice(0, cutoff + 1)) {
        if (item.message.id) covered.add(item.message.id);
      }
    }
  }

  // 用字符预算逐字保留最近历史（至少保留最后一条），不再固定保留 4 条。
  let retainedStart = all.length;
  let retainedChars = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    const lineChars = all[i].line.length;
    if (retainedStart < all.length && retainedChars + lineChars > retainChars) break;
    retainedChars += lineChars;
    retainedStart = i;
  }

  const candidates = all
    .slice(0, retainedStart)
    .filter((item) => !covered.has(item.message.id));
  if (!candidates.length) return null;

  const lines = [];
  const includedIds = [];
  let total = 0;
  for (const item of candidates) {
    const addition = (lines.length ? 2 : 0) + item.line.length;
    // 只收完整纳入的消息：预算不够就停在这里，不推进截断点，避免消息尾部被永久丢掉。
    if (total + addition > maxChars) break;
    lines.push(item.line);
    total += addition;
    if (item.message.id) includedIds.push(item.message.id);
  }
  if (!lines.length) return null;

  return {
    transcript: lines.join('\n\n'),
    throughMessageId: includedIds[includedIds.length - 1] || null,
    coveredMessageIds: [...new Set([...covered, ...includedIds])],
    count: lines.length,
  };
}

function buildCompactionPrompt({ previousSummary = '', transcript = '' } = {}) {
  const previous = String(previousSummary || '').trim();
  return [
    '你是一个应用层会话摘要器。请把下面的历史对话压缩成一份供后续任务继续使用的摘要。',
    '要求：',
    '- 保留用户目标、已确认的决策和约束、已完成的工作与关键结论、涉及的文件路径和命令、未完成事项。',
    '- 不要编造事实，不要输出客套话或与本摘要无关的内容。',
    '- 这是给下一轮重建 prompt 用的应用层摘要，不是模型内部状态。',
    '- 严禁调用任何工具，不要读写文件、不要执行命令；只输出摘要正文，控制在 1500 字以内。',
    previous ? `【已有摘要】\n${previous}` : '',
    `【需要压缩的对话】\n${String(transcript || '').trim()}`,
  ].filter(Boolean).join('\n\n');
}

function normalizeCompactionSummary(text) {
  let summary = String(text || '').trim();
  if (!summary) return '';
  summary = summary
    .replace(/^```[a-z0-9_-]*\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .replace(/^(?:上下文)?摘要\s*[:：]\s*/i, '')
    .trim();
  if (!summary) return '';
  return summary.length > MAX_SUMMARY_CHARS
    ? `${summary.slice(0, MAX_SUMMARY_CHARS)}\n…（摘要已截断）…`
    : summary;
}

// 压缩后没有探针 token 可读，按最终注入的上下文长度估一个展示值，且不高于压缩前。
function estimateCompactedTokens(contextText) {
  const length = String(contextText || '').length;
  return Math.max(1, Math.ceil((length + ESTIMATE_FIXED_OVERHEAD) / ESTIMATE_CHARS_PER_TOKEN));
}

module.exports = {
  DEFAULT_RETAIN_CHARS,
  MAX_SUMMARY_CHARS,
  buildCompactionPrompt,
  estimateCompactedTokens,
  normalizeCompactionSummary,
  selectCompactionSource,
};
