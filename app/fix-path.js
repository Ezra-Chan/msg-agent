'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REQUIRED_COMMANDS = Object.freeze(['claude', 'codex', 'joycode-cli', 'codebuddy']);

function mergePath(...values) {
  return [...new Set(values
    .flat(Infinity)
    .flatMap((value) => String(value || '').split(path.delimiter))
    .map((value) => value.trim())
    .filter(Boolean))].join(path.delimiter);
}

function commonExecutablePaths(home = os.homedir()) {
  return [
    `${home}/.local/bin`,
    `${home}/.volta/bin`,
    `${home}/.cargo/bin`,
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
}

function commandExists(command, env) {
  for (const directory of String(env.PATH || '').split(path.delimiter).filter(Boolean)) {
    try {
      fs.accessSync(path.join(directory, command), fs.constants.X_OK);
      return true;
    } catch (_) {}
  }
  return false;
}

function fixPath({ env = process.env, home = os.homedir(), shell = env.SHELL || '/bin/zsh' } = {}) {
  const originalPath = env.PATH || '';
  env.PATH = mergePath(originalPath, commonExecutablePaths(home));
  const missing = REQUIRED_COMMANDS.filter((command) => !commandExists(command, env));
  if (!missing.length) return { fixed: env.PATH !== originalPath, path: env.PATH };

  try {
    const shellPath = execFileSync(shell, ['-ilc', 'printf "%s" "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      env,
    }).trim();
    if (shellPath) env.PATH = mergePath(shellPath, env.PATH, commonExecutablePaths(home));
  } catch (_) {}

  return { fixed: env.PATH !== originalPath, path: env.PATH };
}

module.exports = { commonExecutablePaths, fixPath, mergePath };
