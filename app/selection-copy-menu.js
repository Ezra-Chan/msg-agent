'use strict';

function attachSelectionCopyMenu(webContents, { Menu, getWindow = () => null, shouldSkipNonEditable = null } = {}) {
  if (!webContents || typeof webContents.on !== 'function' || !Menu) return () => {};

  const handleContextMenu = async (_event, params = {}) => {
    const editFlags = params.editFlags || {};
    let template;
    if (params.isEditable) {
      template = [
        { label: '剪切', role: 'cut', enabled: Boolean(editFlags.canCut) },
        { label: '复制', role: 'copy', enabled: Boolean(editFlags.canCopy) },
        { label: '粘贴', role: 'paste', enabled: Boolean(editFlags.canPaste) },
        { type: 'separator' },
        { label: '全选', role: 'selectAll', enabled: Boolean(editFlags.canSelectAll) },
      ];
    } else {
      if (!String(params.selectionText || '').trim() || !editFlags.canCopy) return;
      try {
        if (shouldSkipNonEditable && await shouldSkipNonEditable(params)) return;
      } catch (_) {}
      template = [{ label: '复制', click: () => webContents.copy() }];
    }
    Menu.buildFromTemplate(template).popup({ window: getWindow() || undefined });
  };

  webContents.on('context-menu', handleContextMenu);
  return () => webContents.removeListener('context-menu', handleContextMenu);
}

module.exports = { attachSelectionCopyMenu };
