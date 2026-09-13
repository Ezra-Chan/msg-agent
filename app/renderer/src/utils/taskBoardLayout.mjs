export function taskBoardRows(tasks, { groupBy, statuses, compare, order } = {}) {
  const ordered = [...tasks];
  if (compare && order) ordered.sort((left, right) => compare(left, right) * (order === 'ascend' ? 1 : -1));
  if (!groupBy) return ordered;
  const groups = new Map();
  for (const task of ordered) {
    const key = task[groupBy] || '未设置';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }
  return [...groups].flatMap(([key, items]) => [{ id: `group:${key}`, group: true, label: groupBy === 'devStatus' ? statuses.find((status) => status.value === key)?.label || key : key, count: items.length }, ...items]);
}

export function syncTaskBoardScroll(source, destination) {
  if (destination && Math.abs(destination.scrollTop - source.scrollTop) > 1) destination.scrollTop = source.scrollTop;
}
