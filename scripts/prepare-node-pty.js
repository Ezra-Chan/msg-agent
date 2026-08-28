'use strict';

const fs = require('fs');
const path = require('path');

function ensureNodePtyHelperExecutable() {
  if (process.platform === 'win32') return;
  let packageDir;
  try {
    packageDir = path.dirname(require.resolve('node-pty/package.json'));
  } catch (_) {
    return;
  }
  const candidates = [
    path.join(packageDir, 'build', 'Release', 'spawn-helper'),
    path.join(packageDir, 'build', 'Debug', 'spawn-helper'),
    path.join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
  ];
  for (const candidate of candidates) {
    const helperPath = candidate
      .replace('app.asar', 'app.asar.unpacked')
      .replace('node_modules.asar', 'node_modules.asar.unpacked');
    if (!fs.existsSync(helperPath)) continue;
    try {
      fs.accessSync(helperPath, fs.constants.X_OK);
    } catch (_) {
      try { fs.chmodSync(helperPath, 0o755); } catch (_) {}
    }
    return;
  }
}

if (require.main === module) ensureNodePtyHelperExecutable();

module.exports = { ensureNodePtyHelperExecutable };
