'use strict';

const CODEX_DISABLE_NOTIFICATIONS_CONFIG = 'notify=[]';

function buildCodexRuntimeArgs(args = []) {
  return ['-c', CODEX_DISABLE_NOTIFICATIONS_CONFIG, ...args];
}

function codexSpawnOptions(command, options = {}, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(String(command || ''))) return options;
  return { ...options, shell: true, windowsHide: true };
}

// codex 会再拉起 codegraph / 浏览器等 MCP 子进程。只杀父进程会把它们留给 init，
// 其中 codegraph 会持续空转占满 CPU。POSIX 下以独立进程组启动，整组回收。
function codexTreeSpawnOptions(command, options = {}, platform = process.platform) {
  const base = codexSpawnOptions(command, options, platform);
  if (platform === 'win32') return base;
  return { ...base, detached: true };
}

function killCodexTree(child, signal = 'SIGKILL', platform = process.platform) {
  if (!child) return;
  const pid = child.pid;
  if (platform !== 'win32' && pid) {
    try {
      process.kill(-pid, signal);
      return;
    } catch (_) {}
  }
  try {
    child.kill(signal);
  } catch (_) {}
}

module.exports = {
  CODEX_DISABLE_NOTIFICATIONS_CONFIG,
  buildCodexRuntimeArgs,
  codexSpawnOptions,
  codexTreeSpawnOptions,
  killCodexTree,
};
