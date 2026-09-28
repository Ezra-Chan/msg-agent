export const BROWSER_TAB_DRAG_MIME = 'application/x-msg-agent-browser-tab';

export function browserTabDragPayload(state, tabId) {
  return JSON.stringify({
    tabId: String(tabId || ''),
    windowId: Number(state?.windowId) || null,
    scope: String(state?.dragScope || ''),
  });
}

export function readBrowserTabDrag(dataTransfer) {
  try {
    const value = dataTransfer?.getData(BROWSER_TAB_DRAG_MIME) || dataTransfer?.getData('text/plain');
    const payload = JSON.parse(value || 'null');
    return payload?.tabId && Number.isInteger(payload.windowId) && payload.scope ? payload : null;
  } catch {
    return null;
  }
}

export function reorderBrowserTabs(items, tabId, targetTabId, position = 'before') {
  const sourceIndex = items.findIndex((item) => item.id === tabId);
  const targetIndex = items.findIndex((item) => item.id === targetTabId);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return items;
  if (items[sourceIndex].pinned !== items[targetIndex].pinned) return items;
  const next = [...items];
  const [source] = next.splice(sourceIndex, 1);
  const adjustedTargetIndex = next.findIndex((item) => item.id === targetTabId);
  next.splice(adjustedTargetIndex + (position === 'after' ? 1 : 0), 0, source);
  return next;
}

export function browserTabDropTarget(originalTabs, previewTabs, tabId, targetTabId, position) {
  if (previewTabs.length === originalTabs.length
    && previewTabs.some((tab, index) => tab.id !== originalTabs[index]?.id)) {
    const sourceIndex = previewTabs.findIndex((tab) => tab.id === tabId);
    if (sourceIndex >= 0) {
      const nextTab = previewTabs[sourceIndex + 1];
      if (nextTab) return { targetTabId: nextTab.id, position: 'before' };
      const previousTab = previewTabs[sourceIndex - 1];
      if (previousTab) return { targetTabId: previousTab.id, position: 'after' };
    }
  }
  return { targetTabId, position };
}
