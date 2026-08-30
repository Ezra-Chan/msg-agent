'use strict';

const CODEX_DISABLE_NOTIFICATIONS_CONFIG = 'notify=[]';

function buildCodexRuntimeArgs(args = []) {
  return ['-c', CODEX_DISABLE_NOTIFICATIONS_CONFIG, ...args];
}

module.exports = { CODEX_DISABLE_NOTIFICATIONS_CONFIG, buildCodexRuntimeArgs };
