export function normalizeTodoItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item, index) => {
    const rawStatus = item?.status;
    const completed = item?.completed === true || item?.isCompleted === true
      || rawStatus === 'completed' || rawStatus === 'done';
    const status = completed
      ? 'completed'
      : rawStatus === 'in_progress' || rawStatus === 'active' ? 'in_progress' : 'pending';
    return {
      ...item,
      id: item?.id || String(index + 1),
      content: item?.content || item?.text || item?.subject || '',
      status,
    };
  }).filter((item) => item.content);
}
