// 会话内搜索（区别于收件箱的全局 Cmd+F）：只扫当前会话里用户看得见的正文。
// 这里放不依赖 DOM 的纯逻辑，方便单测；DOM 遍历与高亮在 ConversationSearch.jsx。

export const CONVERSATION_SEARCH_HIGHLIGHT = 'msg-agent-conversation-search';
export const CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT = 'msg-agent-conversation-search-active';
export const MAX_CONVERSATION_SEARCH_MATCHES = 500;

export function normalizeSearchQuery(query) {
  return String(query ?? '').trim();
}

// 返回一条文本里所有命中区间，大小写不敏感，可限制条数。
export function findMatchRanges(text, query, { limit = Infinity } = {}) {
  const source = String(text ?? '');
  const needle = normalizeSearchQuery(query);
  if (!needle || limit <= 0) return [];
  const haystack = source.toLowerCase();
  const target = needle.toLowerCase();
  if (target.length > haystack.length) return [];

  const ranges = [];
  let from = 0;
  while (from <= haystack.length - target.length) {
    const index = haystack.indexOf(target, from);
    if (index < 0) break;
    ranges.push({ start: index, end: index + target.length });
    if (ranges.length >= limit) break;
    from = index + Math.max(target.length, 1);
  }
  return ranges;
}

// 命中之间循环切换：next=1 / prev=-1，到头后回到另一端。
export function nextMatchIndex(current, total, delta = 1) {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const count = Math.floor(total);
  const base = ((Math.trunc(Number(current)) || 0) % count + count) % count;
  return ((base + Math.trunc(delta || 0)) % count + count) % count;
}

export function formatMatchProgress(current, total) {
  if (!total) return '';
  const suffix = total >= MAX_CONVERSATION_SEARCH_MATCHES ? '+' : '';
  return `${current + 1}/${total}${suffix}`;
}
