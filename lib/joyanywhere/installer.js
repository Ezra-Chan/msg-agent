'use strict';

const { spawn } = require('child_process');
const { PACKAGE_DEFINITIONS, PACKAGE_KIND } = require('./constants');
const { inspectRuntime } = require('./runtime');

const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const PACKAGE_ORDER = Object.freeze([PACKAGE_KIND.CLAUDE, PACKAGE_KIND.CODEX, PACKAGE_KIND.JOYCODE]);

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(command, args, {
      env: options.env || process.env,
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: '安装超时' });
    }, options.timeoutMs || INSTALL_TIMEOUT_MS);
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

function packageReady(kind, component) {
  if (!component?.installed) return false;
  return kind !== PACKAGE_KIND.CLAUDE || component.publicEntryAvailable;
}

async function installJoyAnywherePackages(onProgress, options = {}) {
  const inspect = options.inspectRuntime || inspectRuntime;
  const runCommand = options.run || run;
  const npmCommand = options.npmCommand || (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const runtimeOptions = options.runtimeOptions || {};
  let runtime = inspect(runtimeOptions);
  const pending = PACKAGE_ORDER.filter((kind) => !packageReady(kind, runtime.components?.[kind]));

  if (!pending.length) {
    onProgress?.({ status: 'completed', percent: 100, step: 'JoyAnywhere 组件已安装' });
    return runtime;
  }

  for (const [index, kind] of pending.entries()) {
    const definition = PACKAGE_DEFINITIONS[kind];
    const spec = `${definition.name}@${definition.version}`;
    const basePercent = Math.round((index / pending.length) * 100);
    const itemWeight = 100 / pending.length;
    const report = (itemPercent, step) => onProgress?.({
      status: 'installing',
      package: definition.name,
      current: index + 1,
      total: pending.length,
      percent: Math.min(99, Math.round(basePercent + (itemPercent / 100) * itemWeight)),
      step,
    });

    report(0, `检测 ${definition.name}…`);
    const result = await runCommand(
      npmCommand,
      ['install', '--global', spec, '--no-audit', '--no-fund'],
      {
        env: options.env || process.env,
        timeoutMs: options.timeoutMs || INSTALL_TIMEOUT_MS,
        onOutput: () => report(55, `正在安装 ${definition.name}…`),
      },
    );

    runtime = inspect(runtimeOptions);
    if (!packageReady(kind, runtime.components?.[kind])) {
      const detail = String(result.stderr || result.stdout || result.error || '安装失败').trim().slice(-1200);
      onProgress?.({
        status: 'failed',
        package: definition.name,
        current: index + 1,
        total: pending.length,
        percent: basePercent,
        step: `${definition.name} 安装失败`,
      });
      throw new Error(detail || `${definition.name} 安装失败`);
    }
    report(100, `${definition.name} 已安装`);
  }

  runtime = inspect(runtimeOptions);
  onProgress?.({ status: 'completed', percent: 100, step: 'JoyAnywhere 组件安装完成' });
  return runtime;
}

module.exports = { INSTALL_TIMEOUT_MS, PACKAGE_ORDER, installJoyAnywherePackages, packageReady, run };
