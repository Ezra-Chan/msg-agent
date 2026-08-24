'use strict';

function mergeProjectRegistry(templateRegistry, currentRegistry) {
  const template = Array.isArray(templateRegistry) ? {} : templateRegistry;
  const currentIsLegacyArray = Array.isArray(currentRegistry);
  const current = currentIsLegacyArray ? {} : currentRegistry;
  const projects = [...(currentIsLegacyArray ? currentRegistry : (current.projects || []))];
  const templateProjects = Array.isArray(templateRegistry) ? templateRegistry : (template.projects || []);
  const removedProjectIds = new Set(Array.isArray(current.removedProjectIds) ? current.removedProjectIds : []);
  const existingIds = new Set(projects.map((project) => project.id));
  let added = 0;

  for (const project of templateProjects) {
    if (removedProjectIds.has(project.id) || existingIds.has(project.id)) continue;
    projects.push(project);
    existingIds.add(project.id);
    added++;
  }

  return {
    added,
    registry: {
      ...template,
      projects,
      removedProjectIds: [...removedProjectIds],
      backupWorkspaces: currentIsLegacyArray
        ? (template.backupWorkspaces || {})
        : (current.backupWorkspaces || {}),
    },
  };
}

module.exports = { mergeProjectRegistry };
