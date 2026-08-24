'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { dataPath } = require('./paths');
const { createPipDownloadTracker } = require('./download-progress');

const DEEPSEEK_SDK_VERSION = '0.1.1rc1';
const RUNTIME_DIR = dataPath('runtimes', 'deepseek-harness');

function runtimePythonPath() {
  if (process.env.DSH_PYTHON_BIN) return process.env.DSH_PYTHON_BIN;
  return process.platform === 'win32'
    ? path.join(RUNTIME_DIR, 'Scripts', 'python.exe')
    : path.join(RUNTIME_DIR, 'bin', 'python');
}

function platformSupported() {
  if (process.env.DSH_PYTHON_BIN) return true;
  return process.platform === 'linux' || (process.platform === 'darwin' && process.arch === 'arm64');
}

function run(command, args, timeoutMs = 15000, onOutput) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(command, args, { env: process.env, windowsHide: true });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) {}
      finish({ ok: false, error: '执行超时' });
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout += chunk; onOutput?.(String(chunk)); });
    child.stderr?.on('data', (chunk) => { stderr += chunk; onOutput?.(String(chunk)); });
    child.on('error', (error) => finish({ ok: false, error: error.message }));
    child.on('close', (code) => finish({ ok: code === 0, code }));
  });
}

function pythonCandidates() {
  if (process.platform === 'win32') return ['py', 'python3', 'python'];
  return [process.env.PYTHON_BIN, 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3'].filter(Boolean);
}

async function resolveSystemPython() {
  for (const command of pythonCandidates()) {
    const argsPrefix = command === 'py' ? ['-3'] : [];
    const result = await run(command, [...argsPrefix, '--version']);
    const version = `${result.stdout}\n${result.stderr}`.match(/Python\s+(\d+)\.(\d+)/i);
    if (result.ok && version && (Number(version[1]) > 3 || Number(version[2]) >= 10)) {
      return { command, argsPrefix };
    }
  }
  return null;
}

async function checkDeepSeekRuntime() {
  if (!platformSupported()) {
    return {
      installed: false,
      supported: false,
      version: '',
      error: '官方运行时暂不支持当前平台，可通过 DSH_PYTHON_BIN 指向自备 Python SDK 环境',
    };
  }
  const python = runtimePythonPath();
  if (!process.env.DSH_PYTHON_BIN && !fs.existsSync(python)) return { installed: false, supported: true, version: '' };
  const result = await run(python, ['-c', 'import importlib.metadata as m; print(m.version("deepseek-harness-sdk"))']);
  return {
    installed: result.ok,
    supported: true,
    version: result.ok ? String(result.stdout).trim().split(/\r?\n/)[0] : '',
    error: result.ok ? '' : String(result.stderr || result.error || '').trim().slice(-1000),
  };
}

function pipProgress(text, currentPercent) {
  const value = String(text || '');
  if (/Successfully installed/i.test(value)) return 95;
  if (/Installing collected packages/i.test(value)) return Math.max(currentPercent, 85);
  if (/Using cached/i.test(value)) return Math.max(currentPercent, 55);
  if (/Downloading/i.test(value)) return currentPercent;
  if (/Collecting|Requirement already satisfied/i.test(value)) return Math.max(currentPercent, 40);
  return currentPercent;
}

async function installDeepSeekRuntime(onProgress) {
  let currentPercent = 0;
  const report = (step, percent, details) => {
    currentPercent = Math.max(currentPercent, percent);
    onProgress?.({ step, percent: currentPercent, ...details });
  };
  report('检查 DeepSeek Harness 运行环境…', 5);
  if (!platformSupported()) throw new Error('DeepSeek Harness 官方运行时目前仅支持 macOS ARM64 与 Linux ARM64/x64');
  if (process.env.DSH_PYTHON_BIN) {
    report('检查自定义 Python SDK 环境…', 60);
    const status = await checkDeepSeekRuntime();
    if (!status.installed) throw new Error('DSH_PYTHON_BIN 指向的 Python 未安装 deepseek-harness-sdk');
    report('DeepSeek Harness 已就绪', 100);
    return status;
  }

  const python = await resolveSystemPython();
  if (!python) throw new Error('未检测到 Python 3.10 或更高版本');
  report('Python 环境已就绪', 15);
  fs.mkdirSync(path.dirname(RUNTIME_DIR), { recursive: true });
  if (!fs.existsSync(runtimePythonPath())) {
    report('创建 DeepSeek Harness 隔离环境…', 20);
    const created = await run(python.command, [...python.argsPrefix, '-m', 'venv', RUNTIME_DIR], 2 * 60 * 1000);
    if (!created.ok) throw new Error(String(created.stderr || created.error || '创建隔离环境失败').trim());
  }
  report('隔离环境已就绪', 30);
  report(`安装 DeepSeek Harness ${DEEPSEEK_SDK_VERSION}…`, 35);
  const trackDownload = createPipDownloadTracker((progress) => {
    report(`正在下载 ${progress.downloadName || 'DeepSeek Harness 组件'}…`, currentPercent, progress);
  });
  const installed = await run(runtimePythonPath(), [
    '-m', 'pip', 'install', '--disable-pip-version-check', '--upgrade',
    '--progress-bar', 'raw',
    '--index-url', 'https://pypi.org/simple',
    `deepseek-harness-sdk==${DEEPSEEK_SDK_VERSION}`,
  ], 20 * 60 * 1000, (output) => {
    trackDownload(output);
    const percent = pipProgress(output, currentPercent);
    if (percent > currentPercent) report('下载并安装 DeepSeek Harness…', percent);
  });
  if (!installed.ok) throw new Error(String(installed.stderr || installed.error || '安装失败').trim().slice(-1200));
  report('验证 DeepSeek Harness…', 98);
  const status = await checkDeepSeekRuntime();
  if (status.installed) report('DeepSeek Harness 安装完成', 100);
  return status;
}

module.exports = {
  DEEPSEEK_SDK_VERSION,
  checkDeepSeekRuntime,
  installDeepSeekRuntime,
  pipProgress,
  platformSupported,
  runtimePythonPath,
};
