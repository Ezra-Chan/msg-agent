// 把 items 里第 from 项移到第 to 项的位置，越界或没动则原样返回(便于调用方跳过写配置)。
export function moveItem(items, from, to) {
  if (!Array.isArray(items)) return items;
  if (!Number.isInteger(from) || !Number.isInteger(to)) return items;
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
