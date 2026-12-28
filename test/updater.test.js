'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  checkUpdate,
  compareVersions,
  parseVersion,
  releaseAssetName,
  resolveMacInstallTarget,
  selectReleaseUpdate,
  windowsInstallScript,
} = require('../lib/updater');

function release(version, options = {}) {
  const assetName = releaseAssetName(version, options.platform || 'darwin', options.arch || 'arm64');
  const base = `https://github.com/Ezra-Chan/msg-agent/releases/download/v${version}`;
  return {
    tag_name: `v${version}`,
    name: `msg-agent v${version}`,
    draft: options.draft === true,
    prerelease: options.prerelease === true,
    body: options.body || '',
    assets: options.assets || [
      { id: 1, name: assetName, browser_download_url: `${base}/${assetName}` },
      { id: 2, name: `${assetName}.sha256`, browser_download_url: `${base}/${assetName}.sha256` },
    ],
  };
}

test('语义化版本解析和比较', () => {
  assert.deepEqual(parseVersion('v1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: '', value: '1.2.3' });
  assert.equal(parseVersion('v1.2'), null);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('2.0.0-beta.1', '2.0.0'), -1);
});

test('公开版只选择更高版本且包含当前平台完整产物的正式发行版', () => {
  const selected = selectReleaseUpdate([
    release('1.4.0', { prerelease: true }),
    release('1.3.5', { draft: true }),
    release('1.3.0', { assets: [{ id: 1, name: 'msg-agent-1.3.0-mac-arm64.zip', browser_download_url: 'https://github.com/Ezra-Chan/msg-agent/releases/download/v1.3.0/msg-agent-1.3.0-mac-arm64.zip' }] }),
    release('1.2.0'),
    { tag_name: 'fix-login', draft: false, prerelease: false, assets: [] },
  ], '1.1.0', 'darwin', 'arm64');

  assert.equal(selected.version, '1.2.0');
  assert.equal(selected.asset.url, 'https://github.com/Ezra-Chan/msg-agent/releases/download/v1.2.0/msg-agent-1.2.0-mac-arm64.zip');
  assert.equal(selected.checksum.url, 'https://github.com/Ezra-Chan/msg-agent/releases/download/v1.2.0/msg-agent-1.2.0-mac-arm64.zip.sha256');
});

test('当前版本不低于发行版时不提示更新', () => {
  assert.equal(selectReleaseUpdate([release('1.2.0')], '1.2.0', 'darwin', 'arm64'), null);
  assert.equal(selectReleaseUpdate([release('1.2.0')], '1.3.0', 'darwin', 'arm64'), null);
});

test('App Translocation 下更新安装到 Applications', () => {
  const executable = '/private/var/folders/example/AppTranslocation/session/d/msg-agent.app/Contents/MacOS/msg-agent';
  assert.equal(resolveMacInstallTarget(executable), '/Applications/msg-agent.app');
  assert.equal(
    resolveMacInstallTarget('/Applications/msg-agent.app/Contents/MacOS/msg-agent'),
    '/Applications/msg-agent.app',
  );
});

test('Windows 更新选择对应安装包并校验静默安装结果', () => {
  const selected = selectReleaseUpdate([release('1.2.0', { platform: 'win32', arch: 'x64' })], '1.1.0', 'win32', 'x64');
  assert.equal(selected.asset.name, 'msg-agent-1.2.0-windows-x64.exe');
  assert.match(windowsInstallScript(), /ArgumentList "\/S" -PassThru -Wait/);
  assert.match(windowsInstallScript(), /ExitCode -ne 0/);
});

test('公开版检查更新访问 GitHub Releases API', async () => {
  let requestedUrl = '';
  let requestedHeaders = {};
  const result = await checkUpdate({}, {
    edition: 'public',
    currentVersion: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    request: async (url, options) => {
      requestedUrl = url;
      requestedHeaders = options?.headers || {};
      return { ok: true, status: 200, json: async () => [release('1.1.0')] };
    },
  });

  assert.match(requestedUrl, /api\.github\.com\/repos\/Ezra-Chan\/msg-agent\/releases/);
  assert.equal(requestedHeaders.Accept, 'application/vnd.github+json');
  assert.equal(result.channel, 'release');
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestVersion, '1.1.0');
  assert.equal(result.releasePage, 'https://github.com/Ezra-Chan/msg-agent/releases');
});

test('GitHub API 访问频率受限时返回可读原因', async () => {
  const result = await checkUpdate({}, {
    edition: 'public',
    currentVersion: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    request: async () => ({ ok: false, status: 403, json: async () => ({}) }),
  });

  assert.equal(result.sourceOk, false);
  assert.equal(result.hasUpdate, false);
  assert.match(result.reason, /访问频率受限/);
});

test('源码版检查更新带回待拉取的提交标题，供更新弹窗展示更新内容', async (context) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-updater-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote');
  const local = path.join(root, 'local');
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).toString();

  fs.mkdirSync(remote);
  git(remote, 'init', '--quiet', '--initial-branch=main');
  fs.writeFileSync(path.join(remote, 'package.json'), JSON.stringify({ version: '2.5.0' }));
  git(remote, 'add', '.');
  git(remote, 'commit', '--quiet', '-m', '基线提交');

  git(root, 'clone', '--quiet', remote, local);

  // 远端多出两个提交，本地落后
  fs.writeFileSync(path.join(remote, 'package.json'), JSON.stringify({ version: '2.6.0' }));
  git(remote, 'commit', '--quiet', '-am', 'feat: 第一个新功能');
  fs.writeFileSync(path.join(remote, 'another.txt'), 'x');
  git(remote, 'add', '.');
  git(remote, 'commit', '--quiet', '-m', 'fix: 第二个修复');

  const result = await checkUpdate({ sourceDir: local });

  assert.equal(result.channel, 'source');
  assert.equal(result.hasUpdate, true);
  assert.equal(result.behind, 2);
  assert.equal(result.latestVersion, '2.6.0');
  // 更新内容按从新到旧给出，弹窗直接列这些标题
  assert.deepEqual(result.commits, ['fix: 第二个修复', 'feat: 第一个新功能']);

  // build-info 里记的 commit 不在本仓库时(换过 checkout/重新 clone)，退回 HEAD 而不是算成"已最新"
  assert.equal(result.localCommit, git(local, 'rev-parse', 'HEAD').trim());

  // 更新内容最多列 50 条，避免弹窗里刷出几百行
  for (let index = 0; index < 55; index += 1) {
    fs.writeFileSync(path.join(remote, `file-${index}.txt`), 'x');
    git(remote, 'add', '.');
    git(remote, 'commit', '--quiet', '-m', `chore: 第 ${index} 条`);
  }
  const capped = await checkUpdate({ sourceDir: local });
  assert.equal(capped.behind, 57);
  assert.equal(capped.commits.length, 50);
  assert.equal(capped.commits[0], 'chore: 第 54 条');
});
