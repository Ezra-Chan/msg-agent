#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { ensureOwnerCodeSigningIdentity } = require('./owner-code-signing');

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

function sealMacApp(targetArch) {
  const appPath = findMacApp(targetArch);
  const signingIdentity = edition === 'owner' ? ensureOwnerCodeSigningIdentity() : '-';
  run('xattr', ['-cr', appPath]);
  run('codesign', ['--force', '--deep', '--sign', signingIdentity, '--timestamp=none', appPath]);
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
  run('npm', ['run', 'build:renderer']);
  if (platform === 'mac') {
    run('npm', ['run', 'build:notch-helper', '--', `--arch=${arch}`]);
    run('npm', ['run', 'build:embedding-helper', '--', `--arch=${arch}`]);
    run('npm', ['run', 'build:modifier-shortcut-helper', '--', `--arch=${arch}`]);
  }
  run('node', ['scripts/gen-build-info.js']);
  run('npx', ['electron-builder', `--${platform}`, `--${arch}`]);
  if (platform === 'mac') sealMacApp(arch);
  if (releaseBuild) createReleaseArtifact();
} finally {
  fs.writeFileSync(profilePath, originalProfile);
}
