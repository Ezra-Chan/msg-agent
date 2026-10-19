// ⌘P 搜索文件弹窗的键盘操作：上下键在结果里循环移动，回车打开当前选中项。
// 没有结果时一律返回 null，交回浏览器默认行为。
export function quickOpenKey(key, activeIndex, count) {
  if (!count) return null;
  if (key === 'ArrowDown') return { index: (activeIndex + 1) % count };
  if (key === 'ArrowUp') return { index: (activeIndex - 1 + count) % count };
  if (key === 'Enter') return { open: true };
  return null;
}
