'use strict';

const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_SOURCE = path.join(os.homedir(), 'msg-agent');
const GITHUB_REPOSITORY = 'Ezra-Chan/msg-agent';
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases?per_page=50`;
const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPOSITORY}/releases`;
const PRODUCT_NAME = 'msg-agent';

function run(command, args, cwd, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    let timeout;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timeout) clearTimeout(timeout);
      resolve(result);
    };
    let child;
    try {
      child = execFile(command, args, { cwd, timeout: timeoutMs, env: process.env, maxBuffer: 10 * 1024 * 1024 },
        (error, stdout, stderr) => finish({
          code: error ? (error.code || 1) : 0,
          stdout: stdout || '',
          stderr: stderr || '',
          error: error ? error.message : null,
        }));
    } catch (error) {
      return finish({ code: 1, stdout: '', stderr: '', error: error.message });
    }
    timeout = setTimeout(() => {
      try { if (child) child.kill('SIGKILL'); } catch (_) {}
      finish({ code: 124, stdout: '', stderr: '', error: 'timeout' });
    }, timeoutMs + 2000);
  });
}

function getSourceDir(config) {
  return (config && config.sourceDir) || DEFAULT_SOURCE;
}

function sourceOk(directory) {
  return fs.existsSync(path.join(directory, '.git')) && fs.existsSync(path.join(directory, 'package.json'));
}

function readBuildInfo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'build-info.json'), 'utf8'));
  } catch (_) {
    return null;
  }
}

function readBuiltCommit() {
  return readBuildInfo()?.commit || '';
}

function parseVersion(value) {
  const match = String(value || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
    value: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`,
  };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return 0;
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease.localeCompare(b.prerelease, undefined, { numeric: true });
}

function releaseAssetName(version, platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return `${PRODUCT_NAME}-${version}-mac-${arch}.zip`;
  if (platform === 'win32') return `${PRODUCT_NAME}-${version}-windows-${arch}.exe`;
  return '';
}

function absoluteReleaseUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value, 'https://github.com');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.toString();
  } catch (_) { return ''; }
}

function selectReleaseUpdate(releases, currentVersion, platform = process.platform, arch = process.arch) {
  return (Array.isArray(releases) ? releases : [])
    .map((release) => ({ release, version: parseVersion(release?.tag_name) }))
    .filter(({ release, version }) => version
      && !version.prerelease
      && release?.draft !== true
      && release?.prerelease !== true
      && Array.isArray(release?.assets))
    .sort((left, right) => compareVersions(right.version.value, left.version.value))
    .map(({ release, version }) => {
      const assetName = releaseAssetName(version.value, platform, arch);
      if (!assetName) return null;
      const asset = release.assets.find((item) => String(item?.name || '').toLowerCase() === assetName.toLowerCase());
      const checksum = release.assets.find((item) => String(item?.name || '').toLowerCase() === `${assetName}.sha256`.toLowerCase());
      if (!asset || !checksum) return null;
      return {
        version: version.value,
        tagName: release.tag_name,
        title: release.name || release.tag_name,
        notes: release.body || '',
        asset: { ...asset, url: absoluteReleaseUrl(asset.browser_download_url) },
        checksum: { ...checksum, url: absoluteReleaseUrl(checksum.browser_download_url) },
      };
    })
    .find((release) => release && compareVersions(release.version, currentVersion) > 0) || null;
}

// 源码渠道「更新内容」最多列这么多条提交，再多对用户也没有阅读价值。
const MAX_SOURCE_COMMITS = 50;

async function checkSourceUpdate(config) {
  const directory = getSourceDir(config);
  const manualCmd = `cd ${directory} && git pull && npm run repack`;
  if (!sourceOk(directory)) {
    return { sourceOk: false, hasUpdate: false, channel: 'source', sourceDir: directory, reason: '源码目录不存在或不是 git 仓库', manualCmd };
  }
  let localCommit = readBuiltCommit();
  // build-info 里的 commit 可能不在这个仓库里(换过 checkout、重新 clone、浅克隆)，
  // 那样后面的 rev-list/log 都会失败、落后数算成 0，明明有更新却报「已是最新」。退回当前 HEAD。
  if (localCommit) {
    const exists = await run('git', ['cat-file', '-e', `${localCommit}^{commit}`], directory);
    if (exists.code !== 0) localCommit = '';
  }
  if (!localCommit) {
    const result = await run('git', ['rev-parse', 'HEAD'], directory);
    localCommit = result.stdout.trim();
  }
  const fetched = await run('git', ['fetch', '--quiet', 'origin', 'main'], directory, 25000);
  if (fetched.code !== 0) {
    return { sourceOk: true, hasUpdate: false, channel: 'source', sourceDir: directory, localCommit, reason: `git fetch 失败：${fetched.error || fetched.stderr || '网络异常'}`, manualCmd };
  }
  const remote = await run('git', ['rev-parse', 'origin/main'], directory);
  const remoteCommit = remote.stdout.trim();
  if (!remoteCommit) {
    return { sourceOk: true, hasUpdate: false, channel: 'source', sourceDir: directory, localCommit, reason: '读取远端 commit 失败', manualCmd };
  }
  const count = await run('git', ['rev-list', '--count', `${localCommit}..origin/main`], directory);
  const behind = Number.parseInt(count.stdout.trim(), 10) || 0;
  const remotePackage = await run('git', ['show', 'origin/main:package.json'], directory);
  let latestVersion = '';
  if (remotePackage.code === 0) {
    try {
      latestVersion = JSON.parse(remotePackage.stdout).version || '';
    } catch (_) {}
  }
  // 源码渠道没有发行版说明，用待拉取的提交标题当「更新内容」给用户看。
  const log = await run('git', ['log', '--no-merges', `--max-count=${MAX_SOURCE_COMMITS}`, '--pretty=%s', `${localCommit}..origin/main`], directory);
  const commits = log.code === 0
    ? log.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    : [];
  return {
    sourceOk: true,
    hasUpdate: localCommit !== remoteCommit && behind > 0,
    channel: 'source',
    latestVersion,
    behind,
    commits,
    localCommit,
    remoteCommit,
    sourceDir: directory,
    manualCmd,
  };
}

async function checkReleaseUpdate(options) {
  const { request, currentVersion, platform = process.platform, arch = process.arch } = options;
  if (typeof request !== 'function') {
    return { sourceOk: false, hasUpdate: false, channel: 'release', reason: '更新服务尚未就绪', releasePage: RELEASES_PAGE_URL };
  }
  try {
    const response = await request(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': PRODUCT_NAME,
      },
    });
    if (!response.ok) {
      if (response.status === 403 || response.status === 429) throw new Error('GitHub API 访问频率受限，请稍后重试');
      throw new Error(`GitHub 发行版服务返回 ${response.status}`);
    }
    const releases = await response.json();
    if (!Array.isArray(releases)) throw new Error('GitHub 发行版数据格式异常');
    const latest = selectReleaseUpdate(releases, currentVersion, platform, arch);
    return {
      sourceOk: true,
      hasUpdate: !!latest,
      channel: 'release',
      currentVersion,
      latestVersion: latest?.version || currentVersion,
      release: latest,
      releasePage: RELEASES_PAGE_URL,
    };
  } catch (error) {
    return { sourceOk: false, hasUpdate: false, channel: 'release', currentVersion, reason: `检查发行版失败：${error.message}`, releasePage: RELEASES_PAGE_URL };
  }
}

async function checkUpdate(config, options = {}) {
  if (options.edition === 'public') return checkReleaseUpdate(options);
  return checkSourceUpdate(config);
}

async function performSourceUpdate(config, onProgress) {
  const directory = getSourceDir(config);
  const report = (step) => { if (onProgress) onProgress({ step }); };
  if (!sourceOk(directory)) return { ok: false, reason: '源码目录不可用，请手动更新' };
  report('拉取最新代码…');
  const pulled = await run('git', ['pull', '--ff-only', 'origin', 'main'], directory, 60000);
  if (pulled.code !== 0) {
    return { ok: false, reason: `git pull 失败：${(pulled.stderr || pulled.error || '').slice(0, 200)}。可能有本地改动，请手动处理。` };
  }
  report('重新打包中（约 1-2 分钟）…');
  const built = await run('npm', ['run', 'repack'], directory, 240000);
  if (built.code !== 0) return { ok: false, reason: `打包失败：${(built.stderr || built.error || '').slice(0, 200)}` };
  report('打包完成，即将重启…');
  return { ok: true, restartMode: 'relaunch' };
}

async function downloadFile(request, url, destination, onProgress) {
  const response = await request(url, { headers: { Accept: 'application/octet-stream', 'User-Agent': PRODUCT_NAME } });
  if (!response.ok) throw new Error(`下载失败（${response.status}）`);
  const total = Number(response.headers.get('content-length')) || 0;
  const file = await fs.promises.open(destination, 'w');
  const hash = crypto.createHash('sha256');
  let downloaded = 0;
  try {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      await file.write(chunk);
      hash.update(chunk);
      downloaded += chunk.length;
      if (onProgress) onProgress(downloaded, total);
    }
  } finally {
    await file.close();
  }
  return hash.digest('hex');
}

async function readText(request, url) {
  const response = await request(url, { headers: { Accept: 'text/plain', 'User-Agent': PRODUCT_NAME } });
  if (!response.ok) throw new Error(`校验文件下载失败（${response.status}）`);
  return response.text();
}

function currentMacAppPath(executablePath) {
  const marker = `${path.sep}Contents${path.sep}MacOS${path.sep}`;
  const markerIndex = executablePath.indexOf(marker);
  return markerIndex > 0 ? executablePath.slice(0, markerIndex) : '';
}

function resolveMacInstallTarget(executablePath, applicationsDir = '/Applications') {
  const currentApp = currentMacAppPath(executablePath);
  if (!currentApp) return '';
  const translocationMarker = `${path.sep}AppTranslocation${path.sep}`;
  return currentApp.includes(translocationMarker)
    ? path.join(applicationsDir, path.basename(currentApp))
    : currentApp;
}

async function prepareMacInstall(artifactPath, version, options) {
  const workDir = path.dirname(artifactPath);
  const extractedDir = path.join(workDir, 'extracted');
  await fs.promises.mkdir(extractedDir, { recursive: true });
  const extracted = await run('ditto', ['-x', '-k', artifactPath, extractedDir], workDir, 120000);
  if (extracted.code !== 0) throw new Error(`解压更新包失败：${extracted.stderr || extracted.error || '未知错误'}`);
  const appName = `${PRODUCT_NAME}.app`;
  const extractedApp = path.join(extractedDir, appName);
  if (!fs.existsSync(path.join(extractedApp, 'Contents', 'MacOS'))) throw new Error('更新包中未找到有效的 macOS 应用');
  const currentApp = currentMacAppPath(options.currentExecutable || process.execPath);
  if (!currentApp || !fs.existsSync(currentApp)) throw new Error('无法定位当前应用，请重新下载安装');
  const installTarget = resolveMacInstallTarget(
    options.currentExecutable || process.execPath,
    options.applicationsDir || '/Applications',
  );
  const preparedApp = path.join(workDir, `.${PRODUCT_NAME}-${version}.update.app`);
  await fs.promises.rm(preparedApp, { recursive: true, force: true });
  const copied = await run('ditto', [extractedApp, preparedApp], workDir, 120000);
  if (copied.code !== 0) throw new Error(`准备安装失败：${copied.stderr || copied.error || '没有应用目录写入权限'}`);
  const scriptPath = path.join(workDir, 'install-update.sh');
  const script = `#!/bin/sh\nset -u\npid="$1"\ncurrent="$2"\nprepared="$3"\nbackup="$current.update-backup"\nwhile kill -0 "$pid" 2>/dev/null; do sleep 1; done\nrm -rf "$backup"\nif [ -e "$current" ]; then mv "$current" "$backup" || exit 1; fi\nif ditto "$prepared" "$current"; then\n  xattr -dr com.apple.quarantine "$current" 2>/dev/null || true\n  open "$current"\n  rm -rf "$backup"\nelse\n  rm -rf "$current"\n  [ -e "$backup" ] && mv "$backup" "$current"\n  open "$current"\n  exit 1\nfi\nrm -rf "${workDir}"\n`;
  await fs.promises.writeFile(scriptPath, script, { mode: 0o700 });
  const child = spawn('/bin/sh', [scriptPath, String(process.pid), installTarget, preparedApp], { detached: true, stdio: 'ignore' });
  child.unref();
}

function windowsInstallScript() {
  return [
    '$appPidValue = [int]$args[0]',
    '$installer = $args[1]',
    '$executable = $args[2]',
    'Wait-Process -Id $appPidValue -ErrorAction SilentlyContinue',
    '$installProcess = Start-Process -FilePath $installer -ArgumentList "/S" -PassThru -Wait',
    'if ($installProcess.ExitCode -ne 0) { Start-Process -FilePath $executable; exit $installProcess.ExitCode }',
    'Start-Process -FilePath $executable',
    'Remove-Item -LiteralPath (Split-Path -Parent $installer) -Recurse -Force -ErrorAction SilentlyContinue',
  ].join('\r\n');
}

async function prepareWindowsInstall(artifactPath, options) {
  const workDir = path.dirname(artifactPath);
  const scriptPath = path.join(workDir, 'install-update.ps1');
  const script = windowsInstallScript();
  await fs.promises.writeFile(scriptPath, script);
  const child = spawn('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    String(process.pid),
    artifactPath,
    options.currentExecutable || process.execPath,
  ], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function performReleaseUpdate(onProgress, options) {
  const report = (step, percent) => { if (onProgress) onProgress({ step, percent }); };
  if (!options.isPackaged) return { ok: false, reason: '开发环境不安装公开发行版，请使用打包后的应用测试' };
  const update = await checkReleaseUpdate(options);
  if (!update.sourceOk) return { ok: false, reason: update.reason };
  if (!update.hasUpdate || !update.release) return { ok: false, reason: '当前已是最新版本' };
  const { release } = update;
  const workDir = await fs.promises.mkdtemp(path.join(options.tempDir || os.tmpdir(), 'msg-agent-update-'));
  const artifactPath = path.join(workDir, path.basename(release.asset.name));
  try {
    report(`正在下载 ${release.version}…`, 0);
    const actualHash = await downloadFile(options.request, release.asset.url, artifactPath, (downloaded, total) => {
      const percent = total > 0 ? Math.min(85, Math.round((downloaded / total) * 85)) : 0;
      report(`正在下载 ${release.version}…`, percent);
    });
    report('正在校验更新包…', 88);
    const checksumText = await readText(options.request, release.checksum.url);
    const expectedHash = checksumText.match(/[a-f\d]{64}/i)?.[0]?.toLowerCase();
    if (!expectedHash || actualHash !== expectedHash) throw new Error('更新包校验失败，请稍后重试');
    report('正在准备安装…', 92);
    if (options.platform === 'darwin') await prepareMacInstall(artifactPath, release.version, options);
    else if (options.platform === 'win32') await prepareWindowsInstall(artifactPath, options);
    else throw new Error('当前系统暂不支持一键更新');
    report('准备完成，即将重启…', 100);
    return { ok: true, restartMode: 'quit', version: release.version };
  } catch (error) {
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
    return { ok: false, reason: error.message };
  }
}

async function performUpdate(config, onProgress, options = {}) {
  if (options.edition === 'public') return performReleaseUpdate(onProgress, options);
  return performSourceUpdate(config, onProgress);
}

module.exports = {
  DEFAULT_SOURCE,
  RELEASES_API_URL,
  RELEASES_PAGE_URL,
  checkUpdate,
  compareVersions,
  getSourceDir,
  parseVersion,
  performUpdate,
  readBuiltCommit,
  releaseAssetName,
  resolveMacInstallTarget,
  selectReleaseUpdate,
  windowsInstallScript,
};
