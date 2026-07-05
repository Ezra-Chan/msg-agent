'use strict';
// 打包前生成构建标记：把当前 git commit 写进 app/build-info.json，随包带走。
// app 运行时读它，与远端 origin/main 比对判断是否有新版本。
// 由 package.json 的 dist 脚本在 electron-builder 之前调用。

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function sh(cmd) {
  try { return execSync(cmd, { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim(); }
  catch (e) { return ''; }
}

const commit = sh('git rev-parse HEAD') || 'unknown';
const shortCommit = sh('git rev-parse --short HEAD') || 'unknown';
const builtAt = new Date().toISOString();

const info = { commit, shortCommit, builtAt };
const out = path.join(__dirname, '..', 'app', 'build-info.json');
fs.writeFileSync(out, JSON.stringify(info, null, 2) + '\n');
console.log('build-info.json 已生成:', JSON.stringify(info));
