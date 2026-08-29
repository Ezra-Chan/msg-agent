#!/usr/bin/env node
'use strict';

const { mkdirSync } = require('fs');
const { spawnSync } = require('child_process');
const path = require('path');

if (process.platform !== 'darwin') process.exit(0);

const requestedArch = process.argv.find((argument) => argument.startsWith('--arch='))?.slice('--arch='.length);
const arch = requestedArch || process.arch;
const targetArch = arch === 'x64' ? 'x86_64' : 'arm64';
const root = path.join(__dirname, '..');
const source = path.join(root, 'app', 'native', 'modifier-shortcut-helper.swift');
const outputDirectory = path.join(root, 'app', 'native', 'bin');
const output = path.join(outputDirectory, 'modifier-shortcut-helper');

mkdirSync(outputDirectory, { recursive: true });
const result = spawnSync('xcrun', [
  'swiftc',
  '-O',
  '-target', `${targetArch}-apple-macos12.0`,
  '-framework', 'AppKit',
  source,
  '-o', output,
], { stdio: 'inherit' });

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
console.log(`Built native modifier shortcut helper: ${path.relative(root, output)} (${targetArch})`);
