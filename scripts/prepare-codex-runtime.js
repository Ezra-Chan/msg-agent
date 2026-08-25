#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CODEX_VERSION = '0.148.0';
const ARCHITECTURES = Object.freeze({
  1: { packageArch: 'x64', target: 'x86_64-pc-windows-msvc' },
  3: { packageArch: 'arm64', target: 'aarch64-pc-windows-msvc' },
});

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 执行失败，退出码 ${result.status || 1}`);
  return result.stdout.trim();
}

async function prepareCodexRuntime(context) {
  if (context.electronPlatformName !== 'win32') return;

  const architecture = ARCHITECTURES[context.arch];
  if (!architecture) throw new Error(`暂不支持为架构 ${context.arch} 打包 Codex`);

  const root = path.join(__dirname, '..');
  const cacheDir = path.join(root, '.build-cache', 'codex', `win32-${architecture.packageArch}`);
  const extractDir = path.join(cacheDir, 'extract');
  const outputDir = path.join(root, '.build-resources', 'codex', `win32-${architecture.packageArch}`);
  const versionFile = path.join(outputDir, '.version');

  if (fs.existsSync(path.join(outputDir, 'bin', 'codex.exe'))
    && fs.existsSync(versionFile)
    && fs.readFileSync(versionFile, 'utf8').trim() === CODEX_VERSION) {
    console.log(`[Codex] Windows ${architecture.packageArch} 运行时已准备就绪`);
    return;
  }

  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(extractDir, { recursive: true });

  const packageSpec = `@openai/codex@${CODEX_VERSION}-win32-${architecture.packageArch}`;
  console.log(`[Codex] 下载 Windows ${architecture.packageArch} 运行时 ${CODEX_VERSION}…`);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packResult = JSON.parse(run(npm, ['pack', packageSpec, '--json'], cacheDir));
  const archivePath = path.join(cacheDir, packResult[0].filename);

  console.log('[Codex] 解压运行时…');
  run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xzf', archivePath, '-C', extractDir], cacheDir);
  const sourceDir = path.join(extractDir, 'package', 'vendor', architecture.target);
  if (!fs.existsSync(path.join(sourceDir, 'bin', 'codex.exe'))) {
    throw new Error(`Codex 包内缺少 ${architecture.target}/bin/codex.exe`);
  }

  fs.mkdirSync(path.dirname(outputDir), { recursive: true });
  fs.cpSync(sourceDir, outputDir, { recursive: true });
  fs.writeFileSync(versionFile, `${CODEX_VERSION}\n`);
  console.log('[Codex] Windows 运行时准备完成');
}

module.exports = prepareCodexRuntime;
module.exports.CODEX_VERSION = CODEX_VERSION;
