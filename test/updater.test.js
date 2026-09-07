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
  return {
    tagName: `v${version}`,
    releaseName: `msg-agent v${version}`,
    status: options.status || 'LATEST',
    preFlag: options.preFlag || 'NOT_PRE',
    links: options.links || [
      { id: 1, name: assetName, url: `/downloads/${assetName}` },
      { id: 2, name: `${assetName}.sha256`, url: `/downloads/${assetName}.sha256` },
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
    release('1.4.0', { preFlag: 'PRE' }),
    release('1.3.0', { links: [{ id: 1, name: 'msg-agent-1.3.0-mac-arm64.zip', url: '/only-package' }] }),
    release('1.2.0'),
    { tagName: 'fix-login', status: 'LATEST', links: [] },
  ], '1.1.0', 'darwin', 'arm64');

  assert.equal(selected.version, '1.2.0');
  assert.equal(selected.asset.url, 'https://coding.jd.com/downloads/msg-agent-1.2.0-mac-arm64.zip');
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

test('公开版检查更新复用注入的登录态请求', async () => {
  let requestedUrl = '';
  const result = await checkUpdate({}, {
    edition: 'public',
    currentVersion: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    request: async (url) => {
      requestedUrl = url;
      return { ok: true, json: async () => [release('1.1.0')] };
    },
  });

  assert.match(requestedUrl, /coding\.jd\.com\/webapi\/projects\/chenxin559\/msg-agent\/releases/);
  assert.equal(result.channel, 'release');
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestVersion, '1.1.0');
});
