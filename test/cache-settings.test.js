'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('缓存管理在通用设置内，支持查看占用、分类和确认清理', () => {
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const cache = fs.readFileSync('app/renderer/src/components/CacheSettings.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(settings, /key: 'cache', label: '缓存管理'/);
  assert.match(settings, /activeSection === 'cache' \? <CacheSettings/);
  assert.match(cache, /category\.bytes/);
  assert.match(cache, /category\.count/);
  assert.match(cache, /category\.paths\.map/);
  assert.match(cache, /modal\.confirm/);
  assert.match(cache, /清理所选/);
  assert.match(cache, /一键清理全部缓存/);
  assert.match(preload, /ipcRenderer\.invoke\('cache:scan'\)/);
  assert.match(preload, /ipcRenderer\.invoke\('cache:clear', categories\)/);
  assert.match(main, /ipcMain\.handle\('cache:clear'/);
  assert.match(main, /running\.size > 0 \|\| cacheOperations > 0 \|\| runtimeUpdates\.size > 0/);
  assert.doesNotMatch(settings, /归档与版本|outputsRetainDays|outputsMaxCount/);
});

test('不再生成结果归档和上传截图，保留本地截图查看与版本更新', () => {
  const pipeline = fs.readFileSync('lib/pipeline.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const dispatcher = fs.readFileSync('lib/dispatcher.js', 'utf8');
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  assert.doesNotMatch(pipeline, /saveResult|archiveShots|docLink|result_saved|r\.file|fix\.file/);
  assert.doesNotMatch(main, /cleanupOutputs|r\.docLink|r\.file/);
  assert.doesNotMatch(taskCard, /打开归档|效果文档/);
  assert.match(taskCard, /查看本地截图/);
  assert.match(dispatcher, /documentCacheDir\(\)/);
  assert.match(dispatcher, /attachDirs\.push\(exportDirectory\)/);
  assert.match(dispatcher, /不要自动将任务结果或截图上传 JoySpace/);
  assert.match(settings, /key: 'updates', label: '版本与更新'/);
  // 更新入口仍在，只是改成先弹窗展示更新内容、确认后才执行 doUpdate
  assert.match(settings, /onClick=\{promptUpdate\}/);
  assert.match(settings, /confirmUpdate\(modal, upd, doUpdate\)/);
});
