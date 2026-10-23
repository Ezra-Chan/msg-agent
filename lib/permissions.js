'use strict';

const PERMISSION_MODE = Object.freeze({
  READ_ONLY: 'plan',
  WORKSPACE_WRITE: 'acceptEdits',
  FULL_ACCESS: 'bypassPermissions',
});

const DEFAULT_PERMISSION_MODE = PERMISSION_MODE.WORKSPACE_WRITE;
const LEGACY_PERMISSION_MODE = DEFAULT_PERMISSION_MODE;
const VALID_PERMISSION_MODES = new Set(Object.values(PERMISSION_MODE));

function normalizePermissionMode(value, fallback = DEFAULT_PERMISSION_MODE) {
  return VALID_PERMISSION_MODES.has(value) ? value : fallback;
}

// DSH（DeepSeek Harness）用环境变量 DSH_PERMISSION_MODE 决定文件沙箱与审批策略，
// 三个档位与 Codex 的 sandbox 同名；映射保持一致，避免两个引擎行为对不上。
const DEEPSEEK_SANDBOX_MODE = Object.freeze({
  [PERMISSION_MODE.READ_ONLY]: 'read-only',
  [PERMISSION_MODE.WORKSPACE_WRITE]: 'workspace-write',
  [PERMISSION_MODE.FULL_ACCESS]: 'danger-full-access',
});

function deepseekSandboxMode(value) {
  return DEEPSEEK_SANDBOX_MODE[normalizePermissionMode(value)];
}

function codexPermissionOptions(value) {
  const permissionMode = normalizePermissionMode(value);

  if (permissionMode === PERMISSION_MODE.READ_ONLY) {
    return {
      approvalPolicy: 'never',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly' },
    };
  }

  if (permissionMode === PERMISSION_MODE.FULL_ACCESS) {
    return {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
    };
  }

  return {
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite' },
  };
}

module.exports = {
  PERMISSION_MODE,
  DEFAULT_PERMISSION_MODE,
  LEGACY_PERMISSION_MODE,
  normalizePermissionMode,
  deepseekSandboxMode,
  codexPermissionOptions,
};
