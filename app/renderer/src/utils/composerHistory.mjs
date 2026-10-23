export function sentMessageHistory(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message?.role === 'user' && !message.commandOnly && String(message.text || '').trim())
    .map((message) => String(message.text));
}

export function navigateMessageHistory(history, currentIndex, draft, direction) {
  const entries = Array.isArray(history) ? history : [];
  if (!entries.length) return { index: -1, value: draft };
  const nextIndex = direction < 0
    ? Math.min(currentIndex + 1, entries.length - 1)
    : Math.max(currentIndex - 1, -1);
  return {
    index: nextIndex,
    value: nextIndex < 0 ? draft : entries[entries.length - 1 - nextIndex],
  };
}
