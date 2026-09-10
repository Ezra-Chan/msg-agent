'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

test('会话过程和执行结果中的文件路径可定位到系统文件夹', () => {
  const taskCard = fs.readFileSync('app/renderer/src/components/TaskCard.jsx', 'utf8');
  const preload = fs.readFileSync('app/preload.js', 'utf8');
  const fileIpc = fs.readFileSync('app/file-ipc.js', 'utf8');
  assert.match(taskCard, /LOCAL_PATH_PATTERN/);
  assert.match(taskCard, /window\.agent\.revealPath\(filePath, workdir/);
  assert.match(preload, /revealPath: \(file, workdir\) => ipcRenderer\.invoke\('reveal:path'/);
  assert.match(fileIpc, /fs\.statSync\(resolvedPath\)\.isDirectory\(\)/);
  assert.match(fileIpc, /shell\.showItemInFolder\(resolvedPath\)/);
});
