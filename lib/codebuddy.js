'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { callClaudeLike } = require('./claude');
const { ENGINE_DEFAULT_TIMEOUT_MS } = require('./engine-timeouts');

function usableExecutable(candidate, platform = process.platform) {
  if (!candidate) return null;
  try {
    fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return candidate;
  } catch (_) {
    return null;
  }
}

function codebuddyExecutableNames(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return ['codebuddy'];
  const extensions = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((extension) => extension.trim().toLowerCase())
    .filter(Boolean)
    .map((extension) => (extension.startsWith('.') ? extension : `.${extension}`));
  return [...new Set(extensions.map((extension) => `codebuddy${extension}`))];
}

function pathCandidates(platform, env) {
  const delimiter = platform === 'win32' ? ';' : path.delimiter;
  const names = codebuddyExecutableNames(platform, env);
  return String(env.PATH || '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) => names.map((name) => path.join(directory, name)));
}

function versionedCandidates(home, platform, env) {
  const root = path.join(home, '.local', 'share', 'codebuddy', 'versions');
  let versions = [];
  try { versions = fs.readdirSync(root); } catch (_) { return []; }
  const names = codebuddyExecutableNames(platform, env);
  return versions
    .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
    .flatMap((version) => names.map((name) => path.join(root, version, name)));
}

function knownCodebuddyCandidates(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const names = codebuddyExecutableNames(platform, env);
  return [
    ...names.map((name) => path.join(home, '.local', 'bin', name)),
    ...names.map((name) => path.join(home, '.volta', 'bin', name)),
    ...versionedCandidates(home, platform, env),
    ...names.map((name) => `/opt/homebrew/bin/${name}`),
    ...names.map((name) => `/usr/local/bin/${name}`),
  ];
}

function resolveCodebuddyCandidates(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const candidates = [
    env.CODEBUDDY_BIN,
    ...pathCandidates(platform, env),
    ...knownCodebuddyCandidates(options),
  ].map((candidate) => usableExecutable(candidate, platform)).filter(Boolean);
  return [...new Set(candidates)];
}

function resolveCodebuddy(options = {}) {
  const platform = options.platform || process.platform;
  const fallback = platform === 'win32' ? 'codebuddy.cmd' : 'codebuddy';
  return resolveCodebuddyCandidates(options)[0] || fallback;
}

const CODEBUDDY = resolveCodebuddy();

function buildCodebuddyEnv(baseEnv = process.env, codebuddyBin = CODEBUDDY) {
  const env = { ...baseEnv };
  if (!path.isAbsolute(codebuddyBin)) return env;
  const binDir = path.dirname(codebuddyBin);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const pathEntries = String(env[pathKey] || '').split(path.delimiter).filter(Boolean);
  if (!pathEntries.includes(binDir)) env[pathKey] = [binDir, ...pathEntries].join(path.delimiter);
  return env;
}

function codebuddyEffort(effort) {
  const value = String(effort || '').toLowerCase().trim();
  if (!value) return null;
  return value === 'none' ? 'minimal' : value;
}

function parseCodebuddyJsonOutput(parsed) {
  if (Array.isArray(parsed)) {
    const result = [...parsed].reverse().find((event) => event && event.type === 'result');
    if (!result) throw new Error('CodeBuddy CLI 未返回 result 事件');
    return result;
  }
  return parsed;
}

function callCodebuddy(prompt, opts = {}) {
  return callClaudeLike(prompt, {
    ...opts,
    effort: codebuddyEffort(opts.effort),
  }, {
    label: 'CodeBuddy',
    defaultTimeoutMs: ENGINE_DEFAULT_TIMEOUT_MS.CODEBUDDY,
    resolveBin: resolveCodebuddy,
    buildEnv: (env, bin) => buildCodebuddyEnv(env, bin),
    parseJsonOutput: parseCodebuddyJsonOutput,
  });
}

module.exports = {
  CODEBUDDY,
  buildCodebuddyEnv,
  callCodebuddy,
  codebuddyEffort,
  parseCodebuddyJsonOutput,
  resolveCodebuddy,
  resolveCodebuddyCandidates,
};
