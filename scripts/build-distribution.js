#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { ensureOwnerCodeSigningIdentity, ensurePublicCodeSigningIdentity } = require('./owner-code-signing');

const root = path.join(__dirname, '..');
const profilePath = path.join(root, 'app', 'product-profile.json');
const edition = process.argv.includes('--owner') ? 'owner' : 'public';
const platform = process.argv.includes('--win') || (!process.argv.includes('--mac') && process.platform === 'win32') ? 'win' : 'mac';
const requestedArch = process.argv.find((argument) => argument.startsWith('--arch='));
const arch = requestedArch ? requestedArch.slice('--arch='.length) : (platform === 'win' ? 'x64' : process.arch);
const releaseBuild = process.argv.includes('--release');
const originalProfile = fs.readFileSync(profilePath, 'utf8');
const version = require('../package.json').version;

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 执行失败，退出码 ${result.status || 1}`);
}

function findMacApp(targetArch) {
  const outputDir = path.join(root, 'dist-app');
  const candidates = [
    path.join(outputDir, `mac-${targetArch}`, 'msg-agent.app'),
    path.join(outputDir, 'mac', 'msg-agent.app'),
  ];
  const appPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!appPath) throw new Error('找不到 macOS 应用产物，无法完成签封');
  return appPath;
}

function codesignArgs(signingIdentity, extraArgs = []) {
  const args = ['--force', '--sign', signingIdentity, '--timestamp=none', ...extraArgs];
  // CI 上证书通常导入独立的临时钥匙串，需要显式告诉 codesign 去哪找私钥。
  if (process.env.MSG_AGENT_SIGNING_KEYCHAIN) {
    args.push('--keychain', process.env.MSG_AGENT_SIGNING_KEYCHAIN);
  }
  return args;
}

function signBundledHelpers(appPath, signingIdentity) {
  // extraResources 里的原生 helper 不会被 codesign --deep 覆盖，默认只有 linker-signed(adhoc)。
  // 用与应用相同的证书 + 稳定 identifier 显式签名，TCC 授权才不会随 cdhash 变化在重打包后失效。
  for (const name of ['notch-helper', 'embedding-helper', 'modifier-shortcut-helper', 'computer-use-helper']) {
    const helperPath = path.join(appPath, 'Contents', 'Resources', name);
    if (!fs.existsSync(helperPath)) continue;
    run('codesign', codesignArgs(signingIdentity, [
      '--identifier', `com.chenxin559.msgagent.${name}`,
    ]).concat(helperPath));
  }
}

function resolveMacSigningIdentity() {
  if (edition === 'owner') return ensureOwnerCodeSigningIdentity();
  // 公开版也使用固定证书：TCC 授权绑定 identifier + 证书根，固定后更新不再丢授权。
  // 发行构建必须用 MSG_AGENT_PUBLIC_SIGNING_IDENTITY 校验证书 SHA-1，找不到就报错，不退回 adhoc。
  return ensurePublicCodeSigningIdentity({ requirePin: releaseBuild });
}

function sealMacApp(targetArch, signingIdentity) {
  const appPath = findMacApp(targetArch);
  run('xattr', ['-cr', appPath]);
  signBundledHelpers(appPath, signingIdentity);
  run('codesign', codesignArgs(signingIdentity, ['--deep']).concat(appPath));
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
}

function writeChecksum(filePath) {
  const digest = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  fs.writeFileSync(`${filePath}.sha256`, `${digest}  ${path.basename(filePath)}\n`);
}

function createReleaseArtifact() {
  const releaseDir = path.join(root, 'dist-app', 'release');
  fs.mkdirSync(releaseDir, { recursive: true });
  let artifactPath;
  if (platform === 'mac') {
    artifactPath = path.join(releaseDir, `msg-agent-${version}-mac-${arch}.zip`);
    fs.rmSync(artifactPath, { force: true });
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', findMacApp(arch), artifactPath]);
  } else {
    const source = path.join(root, 'dist-app', `msg-agent-${version}-windows-${arch}.exe`);
    if (!fs.existsSync(source)) throw new Error(`找不到 Windows 安装包：${source}`);
    artifactPath = path.join(releaseDir, path.basename(source));
    fs.copyFileSync(source, artifactPath);
  }
  writeChecksum(artifactPath);
  console.log(`发行产物已生成：${path.relative(root, artifactPath)}`);
}

try {
  fs.writeFileSync(profilePath, `${JSON.stringify({ edition, selfDev: edition === 'owner' }, null, 2)}\n`);
  // 先解析签名身份再开始打包：发行构建缺少 pin 时立刻失败，不浪费一次完整构建。
  const macSigningIdentity = platform === 'mac' ? resolveMacSigningIdentity() : null;
  run('npm', ['run', 'build:renderer']);
  if (platform === 'mac') {
    run('npm', ['run', 'build:notch-helper', '--', `--arch=${arch}`]);
    run('npm', ['run', 'build:embedding-helper', '--', `--arch=${arch}`]);
    run('npm', ['run', 'build:modifier-shortcut-helper', '--', `--arch=${arch}`]);
    run('npm', ['run', 'build:computer-use-helper', '--', `--arch=${arch}`]);
  }
  run('node', ['scripts/gen-build-info.js']);
  run('npx', ['electron-builder', `--${platform}`, `--${arch}`]);
  if (platform === 'mac') sealMacApp(arch, macSigningIdentity);
  if (releaseBuild) createReleaseArtifact();
} finally {
  fs.writeFileSync(profilePath, originalProfile);
}
