'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { PACKAGE_DEFINITIONS, PACKAGE_KIND } = require('./constants');

const CONFIG_PATH = path.join(os.homedir(), '.joyanywhere', 'config.json');

function packagePathSegments(packageName) {
  return packageName.split('/').filter(Boolean);
}

function commandOutput(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', timeout: 3000 }).trim();
  } catch (_) {
    return '';
  }
}

function candidateRoots(packageName, options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const voltaHome = env.VOLTA_HOME || path.join(home, '.volta');
  const segments = packagePathSegments(packageName);
  const roots = [
    path.join(voltaHome, 'tools', 'image', 'packages', ...segments, 'lib', 'node_modules', ...segments),
    path.join(home, '.npm-global', 'lib', 'node_modules', ...segments),
    path.join('/opt/homebrew/lib/node_modules', ...segments),
    path.join('/usr/local/lib/node_modules', ...segments),
  ];
  const npmRoot = commandOutput(options.npmCommand || 'npm', ['root', '-g']);
  if (npmRoot) roots.unshift(path.join(npmRoot, ...segments));
  return [...new Set(roots)];
}

function inspectPackage(kind, options = {}) {
  const definition = PACKAGE_DEFINITIONS[kind];
  const override = options.packageRoots?.[kind];
  const root = [override, ...candidateRoots(definition.name, options)]
    .filter(Boolean)
    .find((candidate) => fs.existsSync(path.join(candidate, 'package.json')));
  if (!root) return { kind, name: definition.name, command: definition.command, installed: false, version: '' };

  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const entry = manifest.main ? path.resolve(root, manifest.main) : '';
    return {
      kind,
      name: definition.name,
      command: definition.command,
      installed: true,
      version: String(manifest.version || ''),
      root,
      entry: entry && fs.existsSync(entry) ? entry : '',
      publicEntryAvailable: !!(entry && fs.existsSync(entry)),
    };
  } catch (error) {
    return { kind, name: definition.name, command: definition.command, installed: false, version: '', error: error.message };
  }
}

function readExternalConfig(configPath = CONFIG_PATH) {
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return {
      path: configPath,
      exists: true,
      configured: !!String(config.token || '').trim(),
      server: String(config.server || '').trim() || 'http://localhost:8088',
    };
  } catch (error) {
    return {
      path: configPath,
      exists: fs.existsSync(configPath),
      configured: false,
      server: '',
      error: fs.existsSync(configPath) ? 'JoyAnywhere 配置文件无法读取' : '',
    };
  }
}

function inspectRuntime(options = {}) {
  const claude = inspectPackage(PACKAGE_KIND.CLAUDE, options);
  const codex = inspectPackage(PACKAGE_KIND.CODEX, options);
  const joycode = inspectPackage(PACKAGE_KIND.JOYCODE, options);
  const config = readExternalConfig(options.configPath || CONFIG_PATH);
  return {
    components: { claude, codex, joycode },
    config,
    bridgeEntry: claude.publicEntryAvailable ? claude.entry : '',
    bridgeAvailable: claude.publicEntryAvailable,
  };
}

module.exports = { CONFIG_PATH, candidateRoots, inspectPackage, inspectRuntime, readExternalConfig };
