'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeProjectRegistry } = require('../lib/project-registry-sync');

test('合并内置项目时保留用户设置的项目副本路径', () => {
  const template = {
    projects: [{ id: 'existing' }, { id: 'new-project' }],
    backupWorkspaces: {},
    platforms: { bundled: true },
  };
  const current = {
    projects: [{ id: 'existing', path: '/work/existing' }],
    backupWorkspaces: { existing: '/work/existing-copy' },
    platforms: { stale: true },
  };

  const result = mergeProjectRegistry(template, current);

  assert.equal(result.added, 1);
  assert.deepEqual(result.registry.projects, [
    { id: 'existing', path: '/work/existing' },
    { id: 'new-project' },
  ]);
  assert.deepEqual(result.registry.backupWorkspaces, { existing: '/work/existing-copy' });
  assert.deepEqual(result.registry.platforms, { bundled: true });
});

test('旧数组格式注册表沿用模板的副本配置', () => {
  const result = mergeProjectRegistry(
    { projects: [], backupWorkspaces: { bundled: '/work/bundled-copy' } },
    [{ id: 'legacy', path: '/work/legacy' }],
  );

  assert.equal(result.added, 0);
  assert.deepEqual(result.registry.projects, [{ id: 'legacy', path: '/work/legacy' }]);
  assert.deepEqual(result.registry.backupWorkspaces, { bundled: '/work/bundled-copy' });
});
