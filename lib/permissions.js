'use strict';

const PERMISSION_MODE = Object.freeze({
  READ_ONLY: 'plan',
  WORKSPACE_WRITE: 'acceptEdits',
  FULL_ACCESS: 'bypassPermissions',
});

const DEFAULT_PERMISSION_MODE = PERMISSION_MODE.WORKSPACE_WRITE;
const LEGACY_PERMISSION_MODE = PERMISSION_MODE.FULL_ACCESS;
const VALID_PERMISSION_MODES = new Set(Object.values(PERMISSION_MODE));

function normalizePermissionMode(value, fallback = DEFAULT_PERMISSION_MODE) {
  return VALID_PERMISSION_MODES.has(value) ? value : fallback;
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
  codexPermissionOptions,
};
