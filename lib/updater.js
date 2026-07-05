'use strict';
// app 自检更新：以远端 git commit 为版本源。
// - 打包版从 app/build-info.json 读打包时的 commit
// - 在源码目录(默认 ~/msg-agent)执行 git fetch，比对 origin/main
// - 一键更新：源码目录 git pull --ff-only + npm run repack（由主进程重启 app）
// 全程超时守卫、失败优雅降级（不抛），无仓库/无网只提示手动命令。

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_SOURCE = path.join(os.homedir(), 'msg-agent');

// 带超时的命令执行，返回 {code, stdout, stderr}；失败不抛
function run(cmd, args, cwd, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let child;
    try {
      child = execFile(cmd, args, { cwd, timeout: timeoutMs, env: process.env, maxBuffer: 10 * 1024 * 1024 },
        (err, stdout, stderr) => finish({ code: err ? (err.code || 1) : 0, stdout: stdout || '', stderr: stderr || '', error: err ? err.message : null }));
    } catch (e) { return finish({ code: 1, stdout: '', stderr: '', error: e.message }); }
    // 兜底硬超时
    setTimeout(() => { try { child && child.kill('SIGKILL'); } catch (e) {} finish({ code: 124, stdout: '', stderr: '', error: 'timeout' }); }, timeoutMs + 2000);
  });
}

// 源码目录：config.sourceDir 优先，否则默认 ~/msg-agent
function getSourceDir(cfg) {
  const d = (cfg && cfg.sourceDir) || DEFAULT_SOURCE;
  return d;
}

// 是否是可用的 git 源码仓库
function sourceOk(dir) {
  try { return fs.existsSync(path.join(dir, '.git')) && fs.existsSync(path.join(dir, 'package.json')); }
  catch (e) { return false; }
}

// 读打包时的 commit：优先 app/build-info.json，回退到源码目录当前 HEAD(开发态)
function readBuiltCommit() {
  try {
    const p = path.join(__dirname, '..', 'app', 'build-info.json');
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')).commit || null;
  } catch (e) {}
  return null;
}

// 检测更新：返回 { sourceOk, hasUpdate, behind, localCommit, remoteCommit, sourceDir, reason }
async function checkUpdate(cfg) {
  const dir = getSourceDir(cfg);
  const manualCmd = `cd ${dir} && git pull && npm run repack`;
  if (!sourceOk(dir)) {
    return { sourceOk: false, hasUpdate: false, sourceDir: dir, reason: '源码目录不存在或不是 git 仓库', manualCmd };
  }
  // 打包版用 build-info 的 commit；开发版用源码 HEAD
  let localCommit = readBuiltCommit();
  if (!localCommit) {
    const r = await run('git', ['rev-parse', 'HEAD'], dir);
    localCommit = r.stdout.trim();
  }
  const fetch = await run('git', ['fetch', '--quiet', 'origin', 'main'], dir, 25000);
  if (fetch.code !== 0) {
    return { sourceOk: true, hasUpdate: false, sourceDir: dir, localCommit, reason: `git fetch 失败：${fetch.error || fetch.stderr || '网络异常'}`, manualCmd };
  }
  const rc = await run('git', ['rev-parse', 'origin/main'], dir);
  const remoteCommit = rc.stdout.trim();
  if (!remoteCommit) {
    return { sourceOk: true, hasUpdate: false, sourceDir: dir, localCommit, reason: '读取远端 commit 失败', manualCmd };
  }
  // 数落后几个 commit
  const cnt = await run('git', ['rev-list', '--count', `${localCommit}..origin/main`], dir);
  const behind = parseInt(cnt.stdout.trim(), 10) || 0;
  return {
    sourceOk: true,
    hasUpdate: localCommit !== remoteCommit && behind > 0,
    behind,
    localCommit,
    remoteCommit,
    sourceDir: dir,
    manualCmd,
  };
}

// 一键更新：git pull --ff-only + npm run repack；onStep(text) 上报进度。返回 { ok, reason }
async function performUpdate(cfg, onStep) {
  const dir = getSourceDir(cfg);
  const step = (t) => { if (onStep) { try { onStep(t); } catch (e) {} } };
  if (!sourceOk(dir)) return { ok: false, reason: '源码目录不可用，请手动更新' };

  step('拉取最新代码…');
  const pull = await run('git', ['pull', '--ff-only', 'origin', 'main'], dir, 60000);
  if (pull.code !== 0) {
    return { ok: false, reason: `git pull 失败：${(pull.stderr || pull.error || '').slice(0, 200)}。可能有本地改动，请手动处理。` };
  }
  step('重新打包中（约 1-2 分钟）…');
  const build = await run('npm', ['run', 'repack'], dir, 240000);
  if (build.code !== 0) {
    return { ok: false, reason: `打包失败：${(build.stderr || build.error || '').slice(0, 200)}` };
  }
  step('打包完成，即将重启…');
  return { ok: true };
}

module.exports = { checkUpdate, performUpdate, getSourceDir, readBuiltCommit, DEFAULT_SOURCE };
