'use strict';
const fs = require('fs');
const { loadRegistry } = require('./router');

// 并发调度器：控制全局并发上限 + 工作区目录锁。
// 关键约束：一个目录同时只能有一个任务(因为 prepareWorkspace 会写 .codegraph/.claude/切分支)。
// 同一项目的第二个任务自动分流到 backup 副本目录；无空闲目录则排队等待。

function createScheduler(opts = {}) {
  const maxConcurrent = opts.maxConcurrent || 3;
  const busyDirs = new Set();      // 正在被占用的工作区目录
  let running = 0;                 // 当前运行中的任务数
  const waiters = [];              // 排队的任务：{ project, resolve }

  // 取某项目所有候选工作目录：主目录 + backup 副本(仅保留真实存在的)
  function candidateDirs(project) {
    const reg = loadRegistry();
    const dirs = [project.path];
    const bak = reg.backupWorkspaces && reg.backupWorkspaces[project.id];
    if (bak && bak !== project.path) dirs.push(bak);
    return dirs.filter((d) => { try { return fs.existsSync(d); } catch (e) { return false; } });
  }

  // 尝试为 project 立即分配一个空闲目录；成功返回目录，失败返回 null
  function tryPick(project) {
    if (running >= maxConcurrent) return null;
    const dirs = candidateDirs(project);
    for (const d of dirs) {
      if (!busyDirs.has(d)) return d;
    }
    return null;
  }

  // 申请一个工作区。返回 { dir, release }。若暂无资源则等待。
  function acquire(project) {
    return new Promise((resolve) => {
      const grant = (dir) => {
        busyDirs.add(dir);
        running++;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          busyDirs.delete(dir);
          running--;
          pump();   // 唤醒等待者
        };
        resolve({ dir, release, isBackup: dir !== project.path });
      };

      const dir = tryPick(project);
      if (dir) grant(dir);
      else waiters.push({ project, grant });
    });
  }

  // 尝试从等待队列中放行能被满足的任务(可能不是队首，因为不同项目占不同目录)
  function pump() {
    for (let i = 0; i < waiters.length; i++) {
      if (running >= maxConcurrent) break;
      const w = waiters[i];
      const dir = tryPick(w.project);
      if (dir) {
        waiters.splice(i, 1);
        i--;
        w.grant(dir);
      }
    }
  }

  function status() {
    return { running, maxConcurrent, busyDirs: [...busyDirs], waiting: waiters.length };
  }

  return { acquire, status };
}

module.exports = { createScheduler };
