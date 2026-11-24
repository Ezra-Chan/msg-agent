'use strict';

const { audit } = require('../lib/logger');
const memory = require('../lib/memory');
const projectDiscovery = require('../lib/project-discovery');

function recordRouteCorrection(message, toProject, fromProject) {
  const note = `消息「${String(message || '').replace(/\s+/g, ' ').slice(0, 40)}」应路由到 ${toProject}`;
  memory.appendRoutingHint(note);
  audit('route_corrected', { message, fromProjectId: fromProject || null, toProjectId: toProject });
  return true;
}

function registerProjectIpc({ dialog, getMainWindow, ipcMain, projectsStore, requirements, store }) {
  ipcMain.handle('projects:list', () => projectsStore.listProjects());
  ipcMain.handle('projects:discover', (event, rootPath) => {
    const { projects } = projectsStore.listProjects();
    return projectDiscovery.discoverProjects(rootPath, {
      existingPaths: projects.map((project) => project.path),
      existingIds: projects.map((project) => project.id),
    });
  });
  ipcMain.handle('projects:enrich', (event, projectIds) => {
    const ids = [...new Set(Array.isArray(projectIds) ? projectIds : [])];
    setImmediate(async () => {
      for (const id of ids) {
        const current = projectsStore.listProjects().projects.find((project) => project.id === id);
        if (!current) continue;
        try {
          const metadata = await projectDiscovery.inspectProject(current.path);
          const patch = {};
          if (!current.description && metadata.description) patch.description = metadata.description;
          if (!(current.keywords || []).length && metadata.keywords.length) patch.keywords = metadata.keywords;
          if (Object.keys(patch).length) projectsStore.updateProject(id, patch);
          if (!event.sender.isDestroyed()) event.sender.send('projects:enriched', { id, ok: true });
        } catch (error) {
          if (!event.sender.isDestroyed()) event.sender.send('projects:enriched', { id, ok: false, error: error.message });
        }
      }
    });
    return { ok: true, projectIds: ids };
  });
  ipcMain.handle('memory:list', () => { try { return memory.listAll(requirements.list()); } catch (_) { return []; } });
  ipcMain.handle('memory:delete', (event, name, line) => { try { return memory.deleteLine(name, line); } catch (_) { return false; } });
  ipcMain.handle('memory:invalidate', (event, name, line) => { try { return memory.invalidateLine(name, line); } catch (_) { return false; } });
  ipcMain.handle('memory:clear', (event, name) => { try { return memory.clearFile(name); } catch (_) { return false; } });
  ipcMain.handle('memory:correctRoute', (event, message, toProject, fromProject) => {
    try {
      return recordRouteCorrection(message, toProject, fromProject);
    } catch (_) {
      return false;
    }
  });
  ipcMain.handle('projects:update', (event, id, patch) => {
    const previousProject = projectsStore.listProjects().projects.find((project) => project.id === id);
    const result = projectsStore.updateProject(id, patch);
    const updatedProject = result.ok && result.projects.find((project) => project.id === id);
    if (previousProject && updatedProject) store.replaceProjectWorkdir(id, previousProject.path, updatedProject.path);
    return { ...result, ...(result.ok ? projectsStore.listProjects() : {}) };
  });
  ipcMain.handle('projects:add', (event, project) => {
    try { return projectsStore.addProject(project || {}); }
    catch (error) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle('projects:delete', (event, id) => {
    try { return projectsStore.deleteProject(id); }
    catch (error) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle('dialog:pickDir', async (_, title = '选择项目目录') => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title,
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return '';
    return result.filePaths[0];
  });
}

module.exports = { recordRouteCorrection, registerProjectIpc };
