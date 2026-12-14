'use strict';

const { isCodexProtocolEngine } = require('./engines');

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { dataPath } = require('./paths');
const { normalizeHeadroomConfig } = require('./headroom-config');
const { createPipDownloadTracker } = require('./download-progress');

const HEADROOM_VERSION = '0.46.0';
const PYPI_VERSION_URL = 'https://pypi.org/pypi/headroom-ai/json';
const VERSION_CHECK_TIMEOUT_MS = 30 * 1000;
const COMPRESSION_GATES = Object.freeze({
  KOMPRESS_MAX_TOKENS: '32000',
  DEADLINE_MS: '5000',
  COMPRESS_WORKERS: '2',
});
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const START_TIMEOUT_MS = 120 * 1000;
const INSTALL_PROGRESS = Object.freeze({
  CHECKING_PYTHON: 5,
  PYTHON_READY: 12,
  CREATING_ENVIRONMENT: 18,
  ENVIRONMENT_READY: 28,
  INSTALLING_PACKAGES: 35,
  RESOLVING_PACKAGES: 40,
  DOWNLOADING_PACKAGES: 48,
  PACKAGES_DOWNLOADED: 80,
  INSTALLING_RESOLVED_PACKAGES: 88,
  FINALIZING: 96,
  COMPLETE: 100,
});
const RUNTIME_DIR = dataPath('runtimes', 'headroom');
const WORKSPACE_DIR = dataPath('headroom');
const MANIFEST_PATH = path.join(RUNTIME_DIR, 'install.json');

const processes = new Map();
const starting = new Map();
const reservedPorts = new Set();
let installPromise = null;
let lastError = '';
let processGeneration = 0;

function executablePath() {
  return process.platform === 'win32'
    ? path.join(RUNTIME_DIR, 'Scripts', 'headroom.exe')
    : path.join(RUNTIME_DIR, 'bin', 'headroom');
}

function pythonPath() {
  return process.platform === 'win32'
    ? path.join(RUNTIME_DIR, 'Scripts', 'python.exe')
    : path.join(RUNTIME_DIR, 'bin', 'python');
}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch (_) {
    return null;
  }
}

function installedVersion() {
  const manifest = readManifest();
  return typeof manifest?.version === 'string' ? manifest.version : '';
}

function compareVersions(leftVersion, rightVersion) {
  const parse = (version) => {
    const match = String(version || '').match(/^(\d+(?:\.\d+)*)(?:-([\da-zA-Z.-]+))?/);
    if (!match) return null;
    return { numbers: match[1].split('.').map(Number), prerelease: match[2] || '' };
  };
  const left = parse(leftVersion);
  const right = parse(rightVersion);
  if (!left || !right) return 0;
  const length = Math.max(left.numbers.length, right.numbers.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left.numbers[index] || 0) - (right.numbers[index] || 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (!left.prerelease && right.prerelease) return 1;
  if (left.prerelease && !right.prerelease) return -1;
  return left.prerelease === right.prerelease ? 0 : (left.prerelease > right.prerelease ? 1 : -1);
}

function hasRuntime() {
  return fs.existsSync(executablePath()) && Boolean(installedVersion());
}

function hasVersionAtLeast(version) {
  return hasRuntime() && compareVersions(installedVersion(), version) >= 0;
}

function isInstalled() {
  return hasVersionAtLeast(HEADROOM_VERSION);
}

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(command, args, {
      env: options.env || process.env,
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), options.timeoutMs || 15000);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout, stderr });
    };
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      options.onOutput?.(String(chunk));
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
      options.onOutput?.(String(chunk));
    });
    child.on('error', (error) => finish({ ok: false, error: error.message }));
    child.on('close', (code) => finish({ ok: code === 0, code }));
  });
}

function pythonCandidates() {
  if (process.platform === 'win32') return ['py', 'python3', 'python'];
  return [process.env.PYTHON_BIN, 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3'].filter(Boolean);
}

async function resolvePython() {
  for (const command of pythonCandidates()) {
    const args = command === 'py' ? ['-3', '--version'] : ['--version'];
    const result = await run(command, args);
    const version = `${result.stdout || ''}\n${result.stderr || ''}`.match(/Python\s+(\d+)\.(\d+)/i);
    if (result.ok && version && (Number(version[1]) > 3 || Number(version[2]) >= 10)) {
      return { command, argsPrefix: command === 'py' ? ['-3'] : [] };
    }
  }
  return null;
}

function progressFromPipOutput(text, currentPercent = INSTALL_PROGRESS.INSTALLING_PACKAGES) {
  const lines = String(text || '').split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const step = lines.at(-1);
  if (!step) return null;

  let percent = currentPercent;
  if (/Successfully installed/i.test(step)) {
    percent = INSTALL_PROGRESS.FINALIZING;
  } else if (/Installing collected packages/i.test(step)) {
    percent = Math.max(percent, INSTALL_PROGRESS.INSTALLING_RESOLVED_PACKAGES);
  } else if (/Using cached/i.test(step)) {
    percent = Math.max(percent, INSTALL_PROGRESS.DOWNLOADING_PACKAGES);
  } else if (/Downloading/i.test(step)) {
    percent = currentPercent;
  } else if (/Collecting|Requirement already satisfied/i.test(step)) {
    percent = Math.min(INSTALL_PROGRESS.PACKAGES_DOWNLOADED, Math.max(percent + 1, INSTALL_PROGRESS.RESOLVING_PACKAGES));
  }

  return { step: step.slice(0, 160), percent };
}

async function install(config, onProgress, options = {}) {
  const targetVersion = options.version ? String(options.version) : HEADROOM_VERSION;
  if (hasVersionAtLeast(targetVersion)) return getStatus(config);
  if (installPromise) return installPromise;

  installPromise = (async () => {
    let currentPercent = 0;
    const reportProgress = (step, percent, details) => {
      currentPercent = Math.max(currentPercent, percent);
      onProgress?.({ step, percent: currentPercent, ...details });
    };

    reportProgress('检查 Python 3.10+…', INSTALL_PROGRESS.CHECKING_PYTHON);
    const python = await resolvePython();
    if (!python) throw new Error('未检测到 Python 3.10 或更高版本');
    reportProgress('Python 环境已就绪', INSTALL_PROGRESS.PYTHON_READY);

    fs.mkdirSync(path.dirname(RUNTIME_DIR), { recursive: true });
    if (!fs.existsSync(pythonPath())) {
      reportProgress('创建 Headroom 隔离环境…', INSTALL_PROGRESS.CREATING_ENVIRONMENT);
      const created = await run(python.command, [...python.argsPrefix, '-m', 'venv', RUNTIME_DIR], {
        timeoutMs: 2 * 60 * 1000,
      });
      if (!created.ok) throw new Error(String(created.stderr || created.error || '创建隔离环境失败').trim());
    }
    reportProgress('Headroom 隔离环境已就绪', INSTALL_PROGRESS.ENVIRONMENT_READY);

  reportProgress(`安装 Headroom ${targetVersion}，首次可能需要几分钟…`, INSTALL_PROGRESS.INSTALLING_PACKAGES);
    const trackDownload = createPipDownloadTracker((progress) => {
      reportProgress(`正在下载 ${progress.downloadName || 'Headroom 组件'}…`, currentPercent, progress);
    });
    const installed = await run(pythonPath(), [
      '-m', 'pip', 'install', '--disable-pip-version-check', '--upgrade',
      '--progress-bar', 'raw',
        `headroom-ai[proxy]==${targetVersion}`,
    ], {
      timeoutMs: INSTALL_TIMEOUT_MS,
      onOutput: (text) => {
        const progress = progressFromPipOutput(text, currentPercent);
        if (progress) reportProgress(progress.step, progress.percent);
        trackDownload(text);
      },
    });
    if (!installed.ok) {
      throw new Error(String(installed.stderr || installed.error || 'Headroom 安装失败').trim().slice(-1200));
    }
    reportProgress('正在完成 Headroom 安装…', INSTALL_PROGRESS.FINALIZING);
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify({ version: targetVersion }, null, 2) + '\n');
    lastError = '';
    reportProgress('Headroom 安装完成', INSTALL_PROGRESS.COMPLETE);
    return getStatus(config);
  })().catch((error) => {
    lastError = error.message;
    throw error;
  }).finally(() => {
    installPromise = null;
  });

  return installPromise;
}

async function latestVersion(options = {}) {
  const fetchImpl = options.fetch || fetch;
  const timeout = AbortSignal.timeout(VERSION_CHECK_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetchImpl(PYPI_VERSION_URL, { signal });
  if (!response.ok) throw new Error(`Headroom 版本查询失败（HTTP ${response.status}）`);
  const payload = await response.json();
  const version = String(payload?.info?.version || '').trim();
  if (!version) throw new Error('未获取到 Headroom 最新版本');
  return version;
}

async function checkUpdate(options = {}) {
  const latest = await latestVersion(options);
  const current = hasRuntime() ? installedVersion() : '';
  return {
    current,
    latest,
    upToDate: Boolean(current) && compareVersions(current, latest) >= 0,
    needsUpgrade: Boolean(current) && compareVersions(current, HEADROOM_VERSION) < 0,
  };
}

async function update(config, onProgress, options = {}) {
  const targetVersion = options.version || await latestVersion(options);
  return install(config, onProgress, { version: targetVersion });
}

function buildProxyArgs(config, port, targets = {}) {
  const normalized = normalizeHeadroomConfig(config);
  const args = [
    'proxy', '--host', '127.0.0.1', '--port', String(port), '--workers', '1',
    '--mode', normalized.mode, '--no-telemetry', '--no-rate-limit', '--no-cache',
  ];
  if (normalized.targetRatio != null) args.push('--target-ratio', String(normalized.targetRatio));
  if (targets.anthropicUrl) args.push('--anthropic-api-url', targets.anthropicUrl);
  if (targets.openaiUrl) args.push('--openai-api-url', targets.openaiUrl);
  return args;
}

function proxyEnv(config) {
  const normalized = normalizeHeadroomConfig(config);
  return {
    ...process.env,
    HEADROOM_WORKSPACE_DIR: WORKSPACE_DIR,
    HEADROOM_CONFIG_DIR: path.join(WORKSPACE_DIR, 'config'),
    HEADROOM_KOMPRESS_COREML_CACHE_DIR: path.join(WORKSPACE_DIR, 'models', 'coreml'),
    HEADROOM_TELEMETRY: 'off',
    HEADROOM_KOMPRESS_MAX_TOKENS: COMPRESSION_GATES.KOMPRESS_MAX_TOKENS,
    HEADROOM_COMPRESSION_DEADLINE_MS: COMPRESSION_GATES.DEADLINE_MS,
    HEADROOM_BACKGROUND_COMPRESSION: '1',
    HEADROOM_COMPRESS_WORKERS: COMPRESSION_GATES.COMPRESS_WORKERS,
    HF_HOME: path.join(WORKSPACE_DIR, 'models', 'huggingface'),
    ...(normalized.hfEndpoint ? { HF_ENDPOINT: normalized.hfEndpoint } : {}),
  };
}

function requestHealth(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const request = http.get({ hostname: '127.0.0.1', port, path: '/health', timeout: timeoutMs }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('timeout', () => { request.destroy(); resolve(false); });
    request.on('error', () => resolve(false));
  });
}

async function waitForHealth(record) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (record.exitCode != null) break;
    if (await requestHealth(record.port)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const detail = record.stderr.trim().slice(-1200);
  throw new Error(detail || `Headroom 未能在端口 ${record.port} 启动`);
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function availablePort(preferred, strict) {
  const attempts = strict ? 1 : 100;
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = preferred + offset;
    const inUse = [...processes.values()].some((record) => record.exitCode == null && record.port === port);
    if (port <= 65535 && !inUse && !reservedPorts.has(port) && await isPortAvailable(port)) {
      reservedPorts.add(port);
      return port;
    }
  }
  throw new Error(strict ? `Headroom 端口 ${preferred} 已被占用` : '没有可用的 Headroom 本地端口');
}

function stopRecord(record) {
  if (!record || record.exitCode != null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { record.child.kill('SIGKILL'); } catch (_) {}
      resolve();
    }, 3000);
    record.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { record.child.kill('SIGTERM'); } catch (_) { clearTimeout(timer); resolve(); }
  });
}

async function startProxy(config, targets = {}, persistent = false) {
  if (!isInstalled()) {
    throw new Error(hasRuntime()
      ? `Headroom 版本过低，请在设置中更新到 ${HEADROOM_VERSION} 或更高版本`
      : 'Headroom 尚未安装，请在设置中启用并完成安装');
  }
  const normalized = normalizeHeadroomConfig(config);
  const key = persistent ? `default:${JSON.stringify(normalized)}` : `temporary:${Date.now()}:${Math.random()}`;
  if (starting.has(key)) return starting.get(key);
  const existing = processes.get(key);
  if (existing) {
    if (await requestHealth(existing.port)) return existing;
    await stopRecord(existing);
    processes.delete(key);
  }

  const generation = processGeneration;
  const pending = (async () => {
    const port = await availablePort(persistent ? normalized.port : Math.min(normalized.port + 1, 65535), persistent);
    let child;
    try {
      if (generation !== processGeneration) throw new Error('Headroom 启动已取消');
      fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
      child = spawn(executablePath(), buildProxyArgs(normalized, port, targets), {
        env: proxyEnv(normalized),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } finally {
      reservedPorts.delete(port);
    }
    const record = { child, port, persistent, stderr: '', exitCode: null };
    processes.set(key, record);
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', (chunk) => { record.stderr = `${record.stderr}${chunk}`.slice(-8000); });
    child.once('error', (error) => { record.stderr = error.message; });
    child.once('exit', (code) => {
      record.exitCode = code;
      if (code && !record.stderr) lastError = `Headroom 已退出，退出码 ${code}`;
      if (processes.get(key) === record) processes.delete(key);
    });
    try {
      await waitForHealth(record);
      lastError = '';
      return record;
    } catch (error) {
      lastError = error.message;
      await stopRecord(record);
      throw error;
    }
  })().finally(() => starting.delete(key));
  starting.set(key, pending);
  return pending;
}

async function ensureDefault(config) {
  const normalized = normalizeHeadroomConfig(config);
  if (!normalized.enabled || !isInstalled()) return null;
  return startProxy(normalized, {}, true);
}

async function upgradeIfNeeded(config, onProgress) {
  const normalized = normalizeHeadroomConfig(config);
  if (!normalized.enabled || !hasRuntime()) return null;
  if (compareVersions(installedVersion(), HEADROOM_VERSION) >= 0) return null;
  await install(normalized, onProgress);
  return getStatus(normalized);
}

async function acquire(config, options = {}) {
  const normalized = normalizeHeadroomConfig(config);
  if (!normalized.enabled) return null;
  const targets = options.engine === 'claude'
    ? { anthropicUrl: options.upstreamUrl || '' }
    : { openaiUrl: options.upstreamUrl || '' };
  const persistent = !options.upstreamUrl;
  const record = await startProxy(normalized, targets, persistent);
  return {
    baseUrl: isCodexProtocolEngine(options.engine)
      ? `http://127.0.0.1:${record.port}/v1`
      : `http://127.0.0.1:${record.port}`,
    close: persistent ? async () => {} : () => stopRecord(record),
    discard: () => stopRecord(record),
  };
}

async function stopAll() {
  processGeneration += 1;
  const active = [...processes.values()];
  const pending = [...starting.values()];
  processes.clear();
  await Promise.all(active.map(stopRecord));
  await Promise.allSettled(pending);
}

async function configure(config) {
  await stopAll();
  return ensureDefault(config);
}

async function getStatus(config) {
  const normalized = normalizeHeadroomConfig(config);
  const active = [...processes.values()].filter((record) => record.exitCode == null);
  const persistent = active.find((record) => record.persistent);
  const current = persistent || active[0];
  const runtimeVersion = hasRuntime() ? installedVersion() : '';
  return {
    enabled: normalized.enabled,
    installed: Boolean(runtimeVersion),
    version: runtimeVersion,
    needsUpgrade: Boolean(runtimeVersion) && compareVersions(runtimeVersion, HEADROOM_VERSION) < 0,
    starting: starting.size > 0,
    running: !!current && await requestHealth(current.port),
    port: current?.port || normalized.port,
    activeProcesses: active.length,
    installing: !!installPromise,
    error: lastError,
  };
}

module.exports = {
  HEADROOM_VERSION,
  acquire,
  buildProxyArgs,
  checkUpdate,
  compareVersions,
  configure,
  ensureDefault,
  getStatus,
  install,
  isInstalled,
  latestVersion,
  proxyEnv,
  progressFromPipOutput,
  stopAll,
  update,
  upgradeIfNeeded,
};
