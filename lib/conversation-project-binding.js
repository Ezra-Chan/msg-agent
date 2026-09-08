'use strict';

const path = require('path');

const WORKSPACE_MODE = Object.freeze({
  AUTO: 'auto',
  MAIN: 'main',
  BACKUP: 'backup',
});

const PROJECT_BINDING_MODE = Object.freeze({
  AUTO: 'auto',
  PINNED: 'pinned',
});

function normalizeWorkspaceMode(mode) {
  return Object.values(WORKSPACE_MODE).includes(mode) ? mode : WORKSPACE_MODE.AUTO;
}

function projectBindingMode(conversation) {
  return conversation && conversation.initialProjectId
    ? PROJECT_BINDING_MODE.PINNED
    : PROJECT_BINDING_MODE.AUTO;
}

function pinnedWorkspaceMode(conversation) {
  const mode = normalizeWorkspaceMode(conversation && conversation.initialWorkspace);
  return mode === WORKSPACE_MODE.BACKUP ? WORKSPACE_MODE.BACKUP : WORKSPACE_MODE.MAIN;
}

function resolvePinnedWorkdir(conversation, resolveProjectWorkdir) {
  if (projectBindingMode(conversation) !== PROJECT_BINDING_MODE.PINNED) return null;
  if (conversation.initialWorkdir) return path.resolve(conversation.initialWorkdir);
  const resolved = resolveProjectWorkdir(conversation.initialProjectId, pinnedWorkspaceMode(conversation));
  return resolved && resolved.cwd ? path.resolve(resolved.cwd) : null;
}

module.exports = {
  PROJECT_BINDING_MODE,
  WORKSPACE_MODE,
  normalizeWorkspaceMode,
  pinnedWorkspaceMode,
  projectBindingMode,
  resolvePinnedWorkdir,
};
