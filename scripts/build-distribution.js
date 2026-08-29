#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const profilePath = path.join(root, 'app', 'product-profile.json');
const edition = process.argv.includes('--owner') ? 'owner' : 'public';
const platform = process.argv.includes('--win') ? 'win' : 'mac';
const requestedArch = process.argv.find((argument) => argument.startsWith('--arch='));
const arch = requestedArch ? requestedArch.slice('--arch='.length) : (platform === 'win' ? 'x64' : process.arch);
const originalProfile = fs.readFileSync(profilePath, 'utf8');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 执行失败，退出码 ${result.status || 1}`);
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
} finally {
  fs.writeFileSync(profilePath, originalProfile);
}
