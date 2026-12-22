'use strict';
const fs = require('fs');
const path = require('path');
const { loadRegistry } = require('./router');
const { isClean } = require('./git-info');
const { normalizeEngine } = require('./engines');

// 并发调度器：控制全局并发上限 + 工作区目录锁。
// 关键约束：同一目录同一引擎同时只能有一个任务(因为 prepareWorkspace 会写 .codegraph/.claude/切分支)；
// 不同引擎进入同一目录互不限制、无需排队(普通目录和需求工作区统一按引擎隔离)。
// 目录选择：同一项目有主目录 + backup 副本时，优先挑 git 工作区干净的那个(避免在有未提交改动的目录上动手)；
// 都干净/都脏时按候选顺序(主目录在前)；主目录被占用则自然分流到 backup。无空闲目录则排队等待。
// 例外：acquire 传 forceMain 时(用户显式指定用主目录)，只认主目录、忽略 backup，主目录忙则排队等它。
//       acquire 传 forceBackup 时(用户显式指定用 backup)，只认 backup 副本、忽略主目录，backup 忙则排队等它；
//       backup 未配置/不存在则降级主目录。
//       acquire 传 exclusive 时(源码面板写文件/切分支等整目录操作)，与任意引擎的任务互斥。

function createScheduler(opts = {}) {
  let maxConcurrent = opts.maxConcurrent || 3;
  const isReservedDir = opts.isReservedDir || (() => false);
  const busyDirs = new Map();
  let running = 0;                 // 当前运行中的任务数
  const waiters = [];              // 排队的任务：{ project, grant }
  let pumping = false;             // 单飞：同一时刻只有一个 drain 在跑
  let pumpQueued = false;          // drain 运行期间又来了 pump 请求，结束后补跑一轮

  // 取某项目所有候选工作目录：主目录 + backup 副本(仅保留真实存在的)
  // forceMain=true 时只认主目录，不把 backup 副本纳入候选（用户显式指定用主目录时）。
  // forceBackup=true 时只认 backup 副本；backup 未配置/不存在则降级为主目录
  //   (避免排队等一个永不存在的目录而卡死)，此时 isBackup 自然为 false 供上层提示。
  function candidateDirs(project, forceMain, forceBackup, exactDir) {
    const exists = (d) => { try { return fs.existsSync(d); } catch (e) { return false; } };
    if (project.requirement) {
      if (exactDir && dirKey(exactDir) !== dirKey(project.path)) throw new Error('需求任务不能切换工作目录');
      return exists(project.path) ? [project.path] : [];
    }
    if (exactDir) return exists(exactDir) ? [exactDir] : [];
    let bak = null;
    if (!forceMain) {
      const reg = loadRegistry();
      const b = reg.backupWorkspaces && reg.backupWorkspaces[project.id];
      const registryProject = (reg.projects || []).find((entry) => entry.id === project.id);
      const mainPath = registryProject ? registryProject.path : project.path;
      if (b && b !== mainPath && exists(b)) bak = b;
    }
    if (forceBackup) {
      if (bak && exists(bak)) return [bak];
      return exists(project.path) ? [project.path] : [];
    }
    const dirs = [project.path];
    if (bak) dirs.push(bak);
    return dirs.filter(exists);
  }

  // 从空闲候选目录里挑一个：干净优先(并列保持候选顺序，主目录在前)；全脏则用第一个空闲候选。
  // 无空闲(该项目目录全忙)返回 null。isClean 出错当作"不干净"，从而回退到主目录这个确定性默认。
  function dirKey(dir) {
    try { return fs.realpathSync(dir); } catch (_) { return path.resolve(dir); }
  }

  const EXCLUSIVE_OWNER = '*';

  // 工作区锁键：按「引擎 + 目录」隔离，不同引擎可同时进入同一目录。
  function lockKey(dir, engine, exclusive = false) {
    const key = dirKey(dir);
    return `${exclusive ? EXCLUSIVE_OWNER : normalizeEngine(engine)}\0${key}`;
  }

  function isDirBusy(dir, engine, exclusive) {
    if (exclusive) {
      const suffix = `\0${dirKey(dir)}`;
      return [...busyDirs.keys()].some((key) => key.endsWith(suffix));
    }
    return busyDirs.has(lockKey(dir, engine)) || busyDirs.has(lockKey(dir, engine, true));
  }

  async function pickFreeDir(candidates, engine, exclusive) {
    const dirs = candidates.filter((dir) => !isDirBusy(dir, engine, exclusive));
    if (dirs.length === 0) return null;
    if (dirs.length === 1) return dirs[0];
    const clean = await Promise.all(dirs.map((d) => isClean(d).catch(() => false)));
    const firstClean = dirs.find((d, i) => clean[i]);
    return firstClean || dirs[0];
  }

  // 申请一个工作区。返回 { dir, release, isBackup }。若暂无资源则等待。
  // opts.forceMain=true：只认项目主目录，主目录被占用则排队等它释放，绝不分流到 backup 副本。
  // opts.forceBackup=true：只认 backup 副本，backup 被占用则排队等它释放，绝不回退主目录
  //   (backup 未配置/不存在时降级主目录，见 candidateDirs)。forceMain 优先级更高，二者不应同真。
  function acquire(project, opts = {}) {
    const signal = opts.signal;
    if (signal?.aborted) return Promise.reject(new Error('aborted'));
    const forceMain = !!opts.forceMain;
    const forceBackup = !forceMain && !!opts.forceBackup;
    const exactDir = opts.exactDir ? path.resolve(opts.exactDir) : null;
    const engine = opts.engine || null;
    const exclusive = !!opts.exclusive;
    if (exactDir && !fs.existsSync(exactDir)) return Promise.reject(new Error(`指定工作目录不存在：${exactDir}`));
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = waiters.indexOf(waiter);
        if (index < 0) return;
        waiters.splice(index, 1);
        signal.removeEventListener('abort', onAbort);
        reject(new Error('aborted'));
        pump();
      };
      const grant = (dir, key) => {
        signal?.removeEventListener('abort', onAbort);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          busyDirs.delete(key);
          running--;
          pump();   // 唤醒等待者
        };
        resolve({ dir, release, isBackup: !project.requirement && dir !== project.path });
      };
      const fail = (error) => {
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      };
      const waiter = { project, grant, fail, forceMain, forceBackup, exactDir, engine, exclusive };
      waiters.push(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
      pump();
    });
  }

  // 单飞泵：pumping 期间再来的 pump 请求记到 pumpQueued，drain 结束后补跑一轮。
  // 保证同一时刻只有一个 drain，pickFreeDir 的 await 期间不会有第二个 drain 交错，
  // 从而预留(busyDirs.add/running++)始终与 pickFreeDir 的决策同步，杜绝双发。
  function pump() {
    if (pumping) { pumpQueued = true; return; }
    pumping = true;
    drain().then(() => {
      pumping = false;
      if (pumpQueued) { pumpQueued = false; pump(); }
    });
  }

  // 尝试从等待队列中放行能被满足的任务(可能不是队首，因为不同项目占不同目录)。
  async function drain() {
    for (const waiter of [...waiters]) {
      if (running >= maxConcurrent) break;
      try {
        const candidates = candidateDirs(waiter.project, waiter.forceMain, waiter.forceBackup, waiter.exactDir);
        const dirs = waiter.project.requirement ? candidates : candidates.filter((dir) => !isReservedDir(dir));
        if (!dirs.length) {
          throw new Error(candidates.length ? '该目录已绑定需求，请从项目需求入口打开' : `指定工作目录不存在：${waiter.exactDir || waiter.project.path}`);
        }
        const dir = await pickFreeDir(dirs, waiter.engine, waiter.exclusive);
        const index = waiters.indexOf(waiter);
        if (index < 0) continue;
        if (dir) {
        // await 已结束，此处到下一次 await 之间是同步的：预留目录与决策原子对齐。
          const key = lockKey(dir, waiter.engine, waiter.exclusive);
          busyDirs.set(key, dir);
          running++;
          waiters.splice(index, 1);
          waiter.grant(dir, key);
        }
      } catch (error) {
        const index = waiters.indexOf(waiter);
        if (index < 0) continue;
        waiters.splice(index, 1);
        waiter.fail(error);
      }
    }
  }

  function status() {
    return { running, maxConcurrent, busyDirs: [...new Set(busyDirs.values())], waiting: waiters.length };
  }

  function setConcurrency(value) {
    maxConcurrent = Math.max(1, Number(value) || 1);
    pump();
  }
  return { acquire, status, setConcurrency };
}

module.exports = { createScheduler };
