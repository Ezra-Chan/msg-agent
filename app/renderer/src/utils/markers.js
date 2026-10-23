// 剥掉结果正文里的内部标记：[[NEEDS_INPUT:...]] 由交互选项框渲染、[[MEMORY:...]] 已入库、
// [[SCREENSHOT:...]] 另行渲染成按钮，避免正文里重复出现原始标记。
export function stripMarkers(text) {
  return String(text || '')
    .replace(/\[\[NEEDS_INPUT:[\s\S]*?\]\]/g, '')
    .replace(/\[\[MEMORY:[\s\S]*?\]\]/g, '')
    .replace(/\[\[SCREENSHOT:[\s\S]*?\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
