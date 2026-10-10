'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../lib/runtime-command');

test('运行时命令收集输出且支持取消已启动的进程', async () => {
  const controller = new AbortController();
  const result = await run(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], 5000, process.env, controller.signal, (output) => {
    if (output.includes('ready')) controller.abort();
  });
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.match(result.stdout, /ready/);
});

test('取消更新会结束安装脚本及其下载子进程', { skip: process.platform === 'win32' }, async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-cancel-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const marker = path.join(directory, 'download-completed');
  const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'done'), 800); console.log('ready');`;
  const parentCode = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'inherit' }); setInterval(() => {}, 1000);`;
  const controller = new AbortController();
  const result = await run(process.execPath, ['-e', parentCode], 5000, process.env, controller.signal, (output) => {
    if (output.includes('ready')) controller.abort();
  });
  assert.equal(result.cancelled, true);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(fs.existsSync(marker), false);
});

test('已取消的信号不会启动运行时命令', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await run('不存在的命令', [], 5000, process.env, controller.signal);
  assert.equal(result.cancelled, true);
});

test('运行时命令正常完成后移除取消监听', async () => {
  const controller = new AbortController();
  const result = await run(process.execPath, ['-e', 'console.log("1.2.3")'], 5000, process.env, controller.signal);
  assert.equal(result.ok, true);
  assert.equal(result.stdout.trim(), '1.2.3');
  controller.abort();
});
