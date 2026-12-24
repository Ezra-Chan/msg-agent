'use strict';
// 只读 git 查询：供会话工作区面板展示分支 / 改动文件 / 单文件 diff。
// 全部经 execFile 数组传参(不拼 shell,防注入),失败返回空而非抛错,默认 10s 超时。

const { execFile } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');
const { isShadowBranch, realBranch } = require('./shadow-branch');

const MAX_COMPARE_BYTES = 2 * 1024 * 1024;
const LOCAL_BRANCH_REF_PREFIX = 'refs/heads/';
const REMOTE_BRANCH_REF_PREFIX = 'refs/remotes/';
const RECENT_BRANCH_LIMIT = 100;

function run(args, cwd, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => { if (!settled) { settled = true; resolve(r); } };
    const child = execFile('git', args, { cwd, timeout: timeoutMs, env: process.env, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      finish({ code: err ? (err.code || 1) : 0, stdout: stdout || '', stderr: stderr || '' });
    });
    const hard = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {}
      finish({ code: 124, stdout: '', stderr: 'git 超时' });
    }, timeoutMs + 3000);
    hard.unref && hard.unref();
  });
}

async function gitWorktreeFingerprint(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const [head, diff, untracked] = await Promise.all([
    run(['rev-parse', 'HEAD'], cwd),
    run(['diff', 'HEAD', '--binary'], cwd),
    run(['ls-files', '--others', '--exclude-standard', '-z'], cwd),
  ]);
  if (head.code !== 0 || diff.code !== 0 || untracked.code !== 0) return null;
  const fingerprint = createHash('sha256').update(head.stdout).update(diff.stdout);
  for (const relativePath of untracked.stdout.split('\0').filter(Boolean)) {
    try {
      const stat = fs.statSync(path.join(cwd, relativePath));
      fingerprint.update(relativePath).update(String(stat.size)).update(String(stat.mtimeMs));
    } catch (_) { return null; }
  }
  return fingerprint.digest('hex');
}

// 解析 numstat 输出 → { 'path': {added, deleted} }。二进制文件的 - - 记为 0。
function parseNumstat(text) {
  const map = {};
  if (String(text || '').includes('\0')) {
    const entries = String(text).split('\0');
    for (let index = 0; index < entries.length; index += 1) {
      const match = entries[index].match(/^([^\t]*)\t([^\t]*)\t(.*)$/s);
      if (!match) continue;
      const added = match[1] === '-' ? 0 : parseInt(match[1], 10) || 0;
      const deleted = match[2] === '-' ? 0 : parseInt(match[2], 10) || 0;
      let file = match[3];
      if (!file) {
        index += 2;
        file = entries[index];
      }
      if (file) map[file] = { added, deleted };
    }
    return map;
  }
  String(text || '').split('\n').forEach((line) => {
    if (!line.trim()) return;
    const m = line.split('\t');
    if (m.length < 3) return;
    const added = m[0] === '-' ? 0 : parseInt(m[0], 10) || 0;
    const deleted = m[1] === '-' ? 0 : parseInt(m[1], 10) || 0;
    const file = m.slice(2).join('\t').trim();
    if (file) map[file] = { added, deleted };
  });
  return map;
}

// porcelain 状态码首字符 → 友好状态。XY:X=暂存区,Y=工作区。
function statusOf(xy) {
  if (xy === '??') return 'A';           // 未跟踪当作新增
  const s = (xy || '').trim();
  if (s.includes('D')) return 'D';
  if (s.includes('A')) return 'A';
  if (s.includes('R')) return 'R';
  return 'M';
}

// 汇总当前工作目录 git 状态。返回 { isRepo, branch, branches, files:[{path,status,added,deleted}], ahead, behind }
async function gitInfoBase(cwd) {
  const empty = { isRepo: false, branch: '', branches: [], remoteBranches: [], files: [], ahead: 0, behind: 0 };
  if (!cwd || !fs.existsSync(cwd)) return empty;

  const rev = await run(['rev-parse', '--is-inside-work-tree'], cwd);
  if (rev.code !== 0 || rev.stdout.trim() !== 'true') return empty;

  const brRes = await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  // 需求工作区检出的是影子分支，对外一律显示真实分支
  const branch = brRes.code === 0 ? realBranch(brRes.stdout.trim()) : '';
  const [branchesRes, reflogRes] = await Promise.all([
    run(['for-each-ref', '--sort=refname', '--sort=-committerdate', '--format=%(refname)\t%(refname:short)\t%(symref)', 'refs/heads', 'refs/remotes'], cwd),
    run(['reflog', `-${RECENT_BRANCH_LIMIT}`, '--format=%gs', '--grep-reflog=^checkout: moving from ', 'HEAD'], cwd),
  ]);
  const localBranches = [];
  const remoteBranches = [];
  if (branchesRes.code === 0) {
    for (const line of branchesRes.stdout.split('\n')) {
      const [ref, name, symbolicRef] = line.split('\t');
      if (!name || symbolicRef) continue;
      if (ref.startsWith(LOCAL_BRANCH_REF_PREFIX) && !isShadowBranch(name)) localBranches.push(name);
      else if (ref.startsWith(REMOTE_BRANCH_REF_PREFIX) && !ref.endsWith('/HEAD') && !isShadowBranch(name.split('/').slice(1).join('/'))) remoteBranches.push(name);
    }
  }
  const recentBranches = new Set([branch]);
  if (reflogRes.code === 0) {
    for (const line of reflogRes.stdout.split('\n')) {
      const match = line.match(/^checkout: moving from (.+) to (.+)$/);
      if (!match) continue;
      recentBranches.add(match[2]);
      recentBranches.add(match[1]);
    }
  }
  const localBranchSet = new Set(localBranches);
  const branches = [
    ...[...recentBranches].filter((name) => localBranchSet.has(name)),
    ...localBranches.filter((name) => !recentBranches.has(name)),
    ...remoteBranches,
  ];

  // 领先/落后上游(无上游则跳过)
  let ahead = 0, behind = 0;
  const ab = await run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], cwd);
  if (ab.code === 0) {
    const parts = ab.stdout.trim().split(/\s+/);
    ahead = parseInt(parts[0], 10) || 0;
    behind = parseInt(parts[1], 10) || 0;
  }

  // 改动增删行：已暂存 + 未暂存 分别取,合并
  const [ns, nsCached] = await Promise.all([
    run(['diff', '--numstat', '-z'], cwd),
    run(['diff', '--cached', '--numstat', '-z'], cwd),
  ]);
  const numUnstaged = parseNumstat(ns.stdout);
  const numStaged = parseNumstat(nsCached.stdout);
  const numOf = (p) => {
    const a = numUnstaged[p] || { added: 0, deleted: 0 };
    const b = numStaged[p] || { added: 0, deleted: 0 };
    return { added: a.added + b.added, deleted: a.deleted + b.deleted };
  };

  // 改动文件清单(含未跟踪)
  const stRes = await run(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd);
  const files = [];
  const statusEntries = String(stRes.stdout || '').split('\0');
  for (let index = 0; index < statusEntries.length; index += 1) {
    const entry = statusEntries[index];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (!filePath) continue;
    const renamed = xy.includes('R');
    const oldPath = renamed ? statusEntries[index += 1] : '';
    const n = numOf(filePath);
    files.push({
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status: statusOf(xy),
      added: n.added,
      deleted: n.deleted,
    });
  }

  return { isRepo: true, branch, branches, remoteBranches, files, ahead, behind };
}

async function gitStatusGroups(cwd) {
  const [unstagedResult, stagedResult, statusResult] = await Promise.all([
    run(['diff', '--numstat', '-z'], cwd),
    run(['diff', '--cached', '--numstat', '-z'], cwd),
    run(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd),
  ]);
  const unstagedStats = parseNumstat(unstagedResult.stdout);
  const stagedStats = parseNumstat(stagedResult.stdout);
  const entries = String(statusResult.stdout || '').split('\0');
  const stagedFiles = [];
  const unstagedFiles = [];

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    const oldPath = xy.includes('R') ? entries[index += 1] : '';
    const base = { path: filePath, ...(oldPath ? { oldPath } : {}) };
    if (xy[0] && xy[0] !== ' ' && xy[0] !== '?') {
      stagedFiles.push({
        ...base,
        status: statusOf(xy[0]),
        ...(stagedStats[filePath] || stagedStats[oldPath] || { added: 0, deleted: 0 }),
        staged: true,
      });
    }
    if (xy === '??' || (xy[1] && xy[1] !== ' ')) {
      unstagedFiles.push({
        ...base,
        status: statusOf(xy === '??' ? xy : xy[1]),
        ...(unstagedStats[filePath] || unstagedStats[oldPath] || { added: 0, deleted: 0 }),
        staged: false,
      });
    }
  }
  return { stagedFiles, unstagedFiles };
}

async function gitInfo(cwd) {
  const info = await gitInfoBase(cwd);
  if (!info.isRepo) return { ...info, stagedFiles: [], unstagedFiles: [] };
  return { ...info, ...(await gitStatusGroups(cwd)) };
}

const GIT_STAGE_ACTION = Object.freeze({
  STAGE_FILE: 'stage-file',
  UNSTAGE_FILE: 'unstage-file',
  STAGE_ALL: 'stage-all',
  UNSTAGE_ALL: 'unstage-all',
  DISCARD_STAGED_FILE: 'discard-staged-file',
  DISCARD_UNSTAGED_FILE: 'discard-unstaged-file',
});

async function gitStage(cwd, action, file = '', oldPath = '') {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: '无工作目录' };
  if (!Object.values(GIT_STAGE_ACTION).includes(action)) return { ok: false, error: '不支持的暂存操作' };
  let args;
  let failureText = '暂存操作失败';
  if (action === GIT_STAGE_ACTION.STAGE_ALL) {
    args = ['add', '-A'];
  } else if (action === GIT_STAGE_ACTION.UNSTAGE_ALL) {
    args = ['reset', '--quiet', 'HEAD'];
  } else {
    const paths = [oldPath, file].map((value) => String(value || '').trim()).filter(Boolean);
    if (!paths.length) return { ok: false, error: '文件路径不能为空' };
    if (action === GIT_STAGE_ACTION.STAGE_FILE) {
      args = ['add', '-A', '--', ...paths];
    } else if (action === GIT_STAGE_ACTION.UNSTAGE_FILE) {
      args = ['reset', '--quiet', 'HEAD', '--', ...paths];
    } else if (action === GIT_STAGE_ACTION.DISCARD_STAGED_FILE) {
      failureText = '放弃更改失败';
      args = ['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths];
    } else {
      failureText = '放弃更改失败';
      const tracked = await run(['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', file], cwd, 60000);
      args = tracked.code === 0
        ? ['--literal-pathspecs', 'restore', '--worktree', '--', file]
        : ['--literal-pathspecs', 'clean', '-f', '--', file];
    }
  }
  const result = await run(args, cwd, 60000);
  return result.code === 0
    ? { ok: true }
    : { ok: false, error: (result.stderr || result.stdout || failureText).trim() };
}

async function gitHistory(cwd, limit = 50) {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const count = Math.max(1, Math.min(100, Number(limit) || 50));
  const result = await run([
    'log', `-${count}`, '--date=iso-strict',
    '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%D%x1e',
  ], cwd);
  if (result.code !== 0) return [];
  return result.stdout.split('\x1e').map((record) => record.trim()).filter(Boolean).map((record) => {
    const [hash, shortHash, author, email, date, subject, refs] = record.split('\x1f');
    return { hash, shortHash, author, email, date, subject, refs };
  });
}

async function switchBranch(cwd, branch) {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: '无工作目录' };
  const target = String(branch || '').trim();
  if (!target) return { ok: false, error: '分支不能为空' };
  if (isShadowBranch(target)) return { ok: false, error: '该分支由需求工作区维护，请在需求面板中操作' };

 const branchesRes = await run(['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], cwd);
  if (branchesRes.code !== 0) return { ok: false, error: branchesRes.stderr.trim() || '读取分支失败' };
 const branches = branchesRes.stdout.split('\n').map((name) => name.trim()).filter((name) => name && !name.endsWith('/HEAD'));
  if (!branches.includes(target)) return { ok: false, error: '分支不存在' };

 const localBranchesRes = await run(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], cwd);
 const localBranches = localBranchesRes.stdout.split('\n').map((name) => name.trim()).filter(Boolean);
 // 目录被手动删除时 Git 仍保留 worktree 元数据，会误判分支已被占用；切分支前先清理失效记录。
 await run(['worktree', 'prune', '--expire', 'now'], cwd);
 const result = await run(localBranches.includes(target) ? ['switch', target] : ['switch', '--track', target], cwd);
  if (result.code !== 0) return { ok: false, error: result.stderr.trim() || '切换分支失败' };
 const current = await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
 return { ok: true, branch: current.code === 0 ? current.stdout.trim() : target };
}

// 单个文件相对 HEAD 的完整 diff；未跟踪文件用 --no-index 拿全量新增。
async function gitFileDiff(cwd, file, oldPath = '') {
  if (!cwd || !file || !fs.existsSync(cwd)) return '';
  // 先看是否已跟踪
  const tracked = await run(['ls-files', '--error-unmatch', '--', file], cwd);
  if (tracked.code !== 0) {
    // 未跟踪：diff 与空文件比,拿全量新增
    const d = await run(['diff', '--no-index', '--', '/dev/null', file], cwd);
    return d.stdout || '';
  }
  const paths = oldPath && oldPath !== file ? [oldPath, file] : [file];
  const aggregate = await run(['diff', 'HEAD', '--', ...paths], cwd);
  if (aggregate.code === 0) return aggregate.stdout.trim() || '(无改动内容)';

  const [unstaged, staged] = await Promise.all([
    run(['diff', '--', ...paths], cwd),
    run(['diff', '--cached', '--', ...paths], cwd),
  ]);
  return [staged.stdout, unstaged.stdout].filter((part) => part.trim()).join('\n').trim() || '(无改动内容)';
}

async function gitStagedFileDiff(cwd, file, oldPath = '') {
  if (!cwd || !file || !fs.existsSync(cwd)) return '';
  const paths = oldPath && oldPath !== file ? [oldPath, file] : [file];
  const result = await run(['diff', '--cached', '--', ...paths], cwd);
  return result.code === 0 ? result.stdout.trim() || '(无暂存差异)' : '';
}

function safeRelativePath(value) {
  const input = String(value || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const normalized = path.posix.normalize(input);
  if (!normalized || normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) return '';
  return normalized;
}

async function gitFileContents(cwd, file, oldPath = '') {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: '无工作目录' };
  const relativePath = safeRelativePath(file);
  const originalPath = safeRelativePath(oldPath || file);
  if (!relativePath || !originalPath) return { ok: false, error: '文件路径无效' };

  const root = path.resolve(cwd);
  const absolutePath = path.resolve(root, ...relativePath.split('/'));
  if (absolutePath !== root && !absolutePath.startsWith(`${root}${path.sep}`)) return { ok: false, error: '文件路径无效' };

  let modified = '';
  if (fs.existsSync(absolutePath)) {
    const stat = fs.statSync(absolutePath);
    if (!stat.isFile()) return { ok: false, error: '目标不是文件' };
    if (stat.size > MAX_COMPARE_BYTES) return { ok: false, error: '文件过大，无法在内置编辑器中对比' };
    const buffer = fs.readFileSync(absolutePath);
    if (buffer.includes(0)) return { ok: false, error: '暂不支持二进制文件对比' };
    modified = buffer.toString('utf8');
  }

  const originalResult = await run(['show', `HEAD:${originalPath}`], root);
  const original = originalResult.code === 0 ? originalResult.stdout : '';
  if (original.includes('\0')) return { ok: false, error: '暂不支持二进制文件对比' };
  if (Buffer.byteLength(original) > MAX_COMPARE_BYTES) return { ok: false, error: '文件过大，无法在内置编辑器中对比' };
  return { ok: true, original, modified, path: relativePath, oldPath: originalPath };
}

// 工作区是否干净:是 git 仓库且无任何改动(含未跟踪)才返回 true。
// 错误/超时/非仓库一律返回 false(当作"不干净/不确定",供调度器回退主目录)。
async function isClean(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  const rev = await run(['rev-parse', '--is-inside-work-tree'], cwd, 8000);
  if (rev.code !== 0 || rev.stdout.trim() !== 'true') return false;
  const st = await run(['status', '--porcelain', '--untracked-files=all'], cwd, 8000);
  if (st.code !== 0) return false;
  return st.stdout.trim() === '';
}

const GIT_ACTION = Object.freeze({
  COMMIT: 'commit',
  FETCH: 'fetch',
  PULL: 'pull',
  PUSH: 'push',
  DISCARD_ALL: 'discardAll',
});

const TRANSIENT_COMMIT_ERROR = /lint-staged failed due to a git error|index\.lock|unable to create .*lock/i;

async function commitStaged(cwd, message) {
  const staged = await run(['diff', '--cached', '--name-only', '-z'], cwd, 8000);
  if (staged.code !== 0) return staged;
  if (!staged.stdout) return { code: 1, stdout: '', stderr: '请先暂存需要提交的改动' };
  let commit = await run(['commit', '-m', message], cwd, 120000);
  const failure = `${commit.stderr || ''}\n${commit.stdout || ''}`;
  if (commit.code !== 0 && TRANSIENT_COMMIT_ERROR.test(failure)) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    commit = await run(['commit', '-m', message], cwd, 120000);
  }
  return commit;
}

async function pushRemote(cwd) {
  const remotes = await run(['remote'], cwd, 8000);
  const list = remotes.stdout.split('\n').map((item) => item.trim()).filter(Boolean);
  if (!list.length) return '';
  return list.includes('origin') ? 'origin' : list[0];
}

async function refExists(cwd, ref) {
  const result = await run(['rev-parse', '--verify', ref], cwd, 8000);
  return result.code === 0;
}

// 提交或推送后把影子分支同步到本地真实分支：真实分支不存在则创建，只做快进；
// 真实分支被主仓库检出或已有独立提交时不动，返回提示由界面展示。
async function syncShadowToReal(cwd) {
  const head = await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd, 8000);
  const shadow = head.stdout.trim();
  if (head.code !== 0 || !isShadowBranch(shadow)) return '';
  const real = realBranch(shadow);
  if (!await refExists(cwd, `refs/heads/${real}`)) {
    await run(['branch', real, shadow], cwd);
    return '';
  }
  if (!await refExists(cwd, `refs/heads/${shadow}`)) return '';
  const ancestor = await run(['merge-base', '--is-ancestor', `refs/heads/${real}`, shadow], cwd);
  if (ancestor.code !== 0) return `本地分支 ${real} 有新的提交，未自动同步，推送时会先对齐`;
  await run(['branch', '-f', real, shadow], cwd);
  return '';
}

// 推送前把影子分支对齐真实分支：本地和远端真实分支里影子分支没有的提交先变基进来；
// 失败时中止变基并报错，不留中间态，也不强推。
async function alignShadowBranch(cwd, remote, shadow) {
  const real = realBranch(shadow);
  await run(['fetch', remote, `+refs/heads/${real}:refs/remotes/${remote}/${real}`], cwd, 60000);
  for (const base of [`refs/heads/${real}`, `refs/remotes/${remote}/${real}`]) {
    if (!await refExists(cwd, base)) continue;
    const ancestor = await run(['merge-base', '--is-ancestor', base, shadow], cwd);
    if (ancestor.code === 0) continue;
    const rebase = await run(['rebase', base], cwd, 120000);
    if (rebase.code !== 0) {
      await run(['rebase', '--abort'], cwd);
      return `真实分支 ${real} 有新的提交，自动对齐失败：${(rebase.stderr || rebase.stdout).trim().split('\n')[0]}`;
    }
  }
  return '';
}

// 没有上游或远端分支已被删除时，先创建远端分支并建立追踪关系，避免直接 push 报错。
async function pushArgsFor(cwd) {
  const branch = await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd, 8000);
  const branchName = branch.stdout.trim();
  if (branch.code !== 0 || !branchName || branchName === 'HEAD') {
    return { ok: false, error: '当前处于游离 HEAD，无法推送分支' };
  }
  if (isShadowBranch(branchName)) {
    const shadowRemote = await pushRemote(cwd);
    if (!shadowRemote) return { ok: false, error: '未配置远端仓库，无法推送' };
    const failure = await alignShadowBranch(cwd, shadowRemote, branchName);
    if (failure) return { ok: false, error: failure };
    // 影子分支只推到真实分支，远端不会出现 msg-agent/* 分支
    return { ok: true, args: ['push', '--set-upstream', shadowRemote, `${branchName}:${realBranch(branchName)}`] };
  }
  const upstream = await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], cwd, 8000);
  const upstreamRef = upstream.stdout.trim();
  if (upstream.code !== 0 || !upstreamRef) {
    const remote = await pushRemote(cwd);
    if (!remote) return { ok: false, error: '未配置远端仓库，无法推送' };
    return { ok: true, args: ['push', '--set-upstream', remote, branchName] };
  }
  const slash = upstreamRef.indexOf('/');
  const remote = slash > 0 ? upstreamRef.slice(0, slash) : 'origin';
  const remoteBranch = slash > 0 ? upstreamRef.slice(slash + 1) : branchName;
  const exists = await run(['ls-remote', '--heads', remote, remoteBranch], cwd, 30000);
  if (exists.code === 0 && !exists.stdout.trim()) {
    return { ok: true, args: ['push', '--set-upstream', remote, branchName] };
  }
  return { ok: true, args: ['push'] };
}

async function gitAction(cwd, action, options = {}) {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: '工作目录不存在' };
  if (!Object.values(GIT_ACTION).includes(action)) return { ok: false, error: '不支持的 Git 操作' };

  const inside = await run(['rev-parse', '--is-inside-work-tree'], cwd);
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return { ok: false, error: '当前目录不是 Git 仓库' };

  if (action === GIT_ACTION.DISCARD_ALL) {
    const reset = await run(['reset', '--hard', 'HEAD'], cwd, 60000);
    if (reset.code !== 0) return { ok: false, error: (reset.stderr || reset.stdout || '丢弃改动失败').trim() };
    const clean = await run(['clean', '-fd'], cwd, 60000);
    if (clean.code !== 0) return { ok: false, error: (clean.stderr || clean.stdout || '清理未跟踪文件失败').trim() };
    return { ok: true };
  }

  if (action === GIT_ACTION.COMMIT) {
    const message = String(options.message || '').trim();
    if (!message) return { ok: false, error: '请输入提交信息' };
    const commit = await commitStaged(cwd, message);
    if (commit.code !== 0) return { ok: false, error: (commit.stderr || commit.stdout || 'git commit 失败').trim() };
    const warning = await syncShadowToReal(cwd);
    return { ok: true, output: (commit.stdout || '').trim(), ...(warning ? { warning } : {}) };
  }

  if (action === GIT_ACTION.PUSH) {
    const push = await pushArgsFor(cwd);
    if (!push.ok) return { ok: false, error: push.error };
    const result = await run(push.args, cwd, 120000);
    if (result.code !== 0) return { ok: false, error: (result.stderr || result.stdout || 'git push 失败').trim() };
    const warning = await syncShadowToReal(cwd);
    return { ok: true, output: (result.stdout || '').trim(), ...(warning ? { warning } : {}) };
  }
  const args = action === GIT_ACTION.FETCH
    ? ['fetch', '--all', '--prune']
    : ['pull', '--ff-only'];
  const result = await run(args, cwd, 120000);
  return result.code === 0
    ? { ok: true, output: (result.stdout || '').trim() }
    : { ok: false, error: (result.stderr || result.stdout || `git ${action} 失败`).trim() };
}

module.exports = {
  GIT_ACTION,
  GIT_STAGE_ACTION,
  gitAction,
  gitFileContents,
  gitFileDiff,
  gitStagedFileDiff,
  gitWorktreeFingerprint,
  gitHistory,
  gitInfo,
  gitStage,
  isClean,
  switchBranch,
};
