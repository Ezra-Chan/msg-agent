'use strict';

const CODEX_DISABLE_NOTIFICATIONS_CONFIG = 'notify=[]';

function buildCodexRuntimeArgs(args = []) {
  return ['-c', CODEX_DISABLE_NOTIFICATIONS_CONFIG, ...args];
}

function codexSpawnOptions(command, options = {}, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(String(command || ''))) return options;
  return { ...options, shell: true, windowsHide: true };
}

module.exports = { CODEX_DISABLE_NOTIFICATIONS_CONFIG, buildCodexRuntimeArgs, codexSpawnOptions };
