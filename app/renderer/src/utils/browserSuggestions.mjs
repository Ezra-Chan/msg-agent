const SUGGESTION_LIMIT = 8;
export const BROWSER_SUGGESTION_SOURCE = Object.freeze({ BOOKMARK: 'bookmark', HISTORY: 'history' });

export function browserSuggestions(query, bookmarks = [], history = [], includeHistory = true) {
  const text = query.trim().toLowerCase();
  if (!text) return [];

  const matches = new Map();
  const add = (item, source, index) => {
    if (!item?.url) return;
    const title = item.title || item.url;
    const url = item.url.toLowerCase();
    const name = title.toLowerCase();
    if (!name.includes(text) && !url.includes(text)) return;
    const score = name.startsWith(text) ? 0 : url.startsWith(text) || url.startsWith(`https://${text}`) || url.startsWith(`http://${text}`) ? 1 : 2;
    const candidate = { url: item.url, title, source, score, index };
    const previous = matches.get(item.url);
    if (!previous || (source === BROWSER_SUGGESTION_SOURCE.BOOKMARK && previous.source !== BROWSER_SUGGESTION_SOURCE.BOOKMARK)) matches.set(item.url, candidate);
  };

  bookmarks.forEach((item, index) => add(item, BROWSER_SUGGESTION_SOURCE.BOOKMARK, index));
  if (includeHistory) history.forEach((item, index) => add(item, BROWSER_SUGGESTION_SOURCE.HISTORY, index));
  return [...matches.values()]
    .sort((left, right) => left.score - right.score || Number(left.source !== BROWSER_SUGGESTION_SOURCE.BOOKMARK) - Number(right.source !== BROWSER_SUGGESTION_SOURCE.BOOKMARK) || left.index - right.index)
    .slice(0, SUGGESTION_LIMIT);
}
