#!/usr/bin/env node
'use strict';

/**
 * JoyCode 网关终端守护进程
 *
 * 让裸终端的 codex / claude code 也能通过 JoyCode 登录态访问海外模型
 * （GPT-6 Sol / GPT-6 Astra / Claude-Opus-5-hq 等）。
 *
 * 复用 msg-agent 的 lib/joycode-gateway-proxy.js（v2.5.0 验证过的路径）：
 *   codex    → http://127.0.0.1:18789/v1/responses   (wire_api="responses")
 *   claude   → http://127.0.0.1:18789/v1/messages    (原生 Anthropic 协议)
 *
 * 用法：
 *   node scripts/joycode-gateway-term.js setup        # 一键接入：登录检查→启动代理→写 codex/claude/shell 配置
 *   node scripts/joycode-gateway-term.js start       # 后台启动代理（幂等）
 *   node scripts/joycode-gateway-term.js stop        # 停止
 *   node scripts/joycode-gateway-term.js restore     # 停止代理并还原终端配置
 *   node scripts/joycode-gateway-term.js status       # 查看状态
 *   node scripts/joycode-gateway-term.js env          # 打印终端接入用的环境变量/配置片段
 *   node scripts/joycode-gateway-term.js models       # 列出可用模型
 *   node scripts/joycode-gateway-term.js write-catalog # 刷新 codex 模型列表（只收 GPT 系）
 *
 * 数据文件：~/.joycode/gateway-term.json（端口 + token，0600）
 * 日志文件：~/.joycode/gateway-term.log
 *
 * setup 首次写入前备份到 ~/.joycode/gateway-term-backup.json，重复执行不覆盖备份：
 *   ~/.codex/config.toml                          [model_providers.joycode_gateway]
 *   ~/.codex/joycode.config.toml                  profile（codex 0.162+ 独立 profile 文件）
 *   ~/.codex/joycode-model-catalog.json           GPT 系模型目录
 *   ~/.claude/profiles/joycode-gateway.json        Anthropic 环境变量 + bypassPermissions
 *   ~/.zshrc / ~/.bashrc                          jcodex / jclaude 包装函数
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const { startJoyCodeGatewayProxy } = require(path.join(ROOT, 'lib/joycode-gateway-proxy'));
const { readJoyCodeState, setJoyCodeAuthPath } = require(path.join(ROOT, 'lib/joycode-gateway'));
const { JOYCODE_TERMINAL_ACTION } = require(path.join(ROOT, 'lib/joycode-terminal-constants'));

const DEFAULT_PORT = 18789;
const GATEWAY_HEALTH_SOURCE = 'joycode-gateway';
const STATE_FILE = path.join(os.homedir(), '.joycode', 'gateway-term.json');
const BACKUP_FILE = path.join(os.homedir(), '.joycode', 'gateway-term-backup.json');
const DAEMON_START_TIMEOUT_MS = 60000;
const CONFIG_FILES = Object.freeze([
  { relativePath: '.codex/config.toml', managed: true },
  { relativePath: '.zshrc', managed: true },
  { relativePath: '.bashrc', managed: true },
  { relativePath: '.codex/joycode.config.toml', managed: false },
  { relativePath: '.codex/joycode-model-catalog.json', managed: false },
  { relativePath: '.claude/profiles/joycode-gateway.json', managed: false },
]);
let terminalOperationRunning = false;

function daemonScriptPath() {
  return __filename.replace(/\.asar([/\\])/, '.asar.unpacked$1');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(STATE_FILE, 0o600); } catch (_) {}
}

function healthCheck(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: timeoutMs }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try {
          resolve(response.statusCode === 200 && JSON.parse(body).source === GATEWAY_HEALTH_SOURCE);
        } catch (_) { resolve(false); }
      });
    });
    request.on('error', () => resolve(false));
    request.on('timeout', () => { request.destroy(); resolve(false); });
  });
}

function fetchModels(port, token, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const request = http.get({
      host: '127.0.0.1', port, path: '/v1/models', timeout: timeoutMs,
      headers: { authorization: `Bearer ${token}` },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve((parsed.data || []).map((item) => item.id));
        } catch (_) { resolve([]); }
      });
    });
    request.on('error', () => resolve([]));
    request.on('timeout', () => { request.destroy(); resolve([]); });
  });
}

async function stopDaemon() {
  const state = readState();
  if (!state?.pid) return console.log('未发现运行中的守护进程');
  if (!await healthCheck(state.port)) {
    writeState({ ...state, pid: 0 });
    return console.log('终端代理已不在运行，已清理过期状态');
  }
  try {
    process.kill(state.pid, 'SIGTERM');
    console.log(`已停止守护进程 (pid ${state.pid})`);
  } catch (error) {
    if (error.code === 'ESRCH') console.log('守护进程已不在运行');
    else throw new Error(`停止失败：${error.message}`);
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!await healthCheck(state.port, 100)) break;
    if (attempt === 49) throw new Error('代理尚未停止，请稍后重试');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  writeState({ ...state, pid: 0 });
}

function listModelsCli() {
  // 复用 joycode-cli 拉模型（与设置面板「同步 JoyCode 模型」同源）
  const candidates = [process.env.MSG_AGENT_JOYCODE_BIN, path.join(os.homedir(), '.volta/bin/joycode-cli'), '/usr/local/bin/joycode-cli', path.join(os.homedir(), '.npm-global/bin/joycode-cli'), 'joycode-cli'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const stdout = require('child_process').execFileSync(candidate, ['models', '--json'], {
        encoding: 'utf8', timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const parsed = JSON.parse(stdout);
      const official = parsed.official || parsed.official_models || [];
      return official.map((item) => (typeof item === 'string' ? item : item.model)).filter(Boolean);
    } catch (_) {}
  }
  return [];
}

async function startDaemon({ foreground = false } = {}) {
  // 登录态预检：未登录直接给出引导，不拉起空代理
  try {
    readJoyCodeState({ force: true });
  } catch (error) {
    throw new Error(`${error.publicMessage || error.message}；请先执行 joycode-cli login`);
  }

  const existing = readState();
  if (existing?.port && await healthCheck(existing.port)) {
    console.log(`守护进程已在运行: http://127.0.0.1:${existing.port}/v1 (pid ${existing.pid})`);
    return existing;
  }

  if (!foreground) {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    const logPath = path.join(path.dirname(STATE_FILE), 'gateway-term.log');
    const logFd = fs.openSync(logPath, 'a');
    const env = { ...process.env, JOYCODE_GATEWAY_TERM_CHILD: '1', ELECTRON_RUN_AS_NODE: '1' };
    delete env.PKG_EXECPATH;
    let child;
    try {
      child = require('child_process').spawn(process.execPath, [daemonScriptPath(), 'start'], {
        env, detached: true, stdio: ['ignore', logFd, logFd],
      });
    } finally {
      fs.closeSync(logFd);
    }
    let startError = null;
    child.on('error', (error) => { startError = error; });
    child.on('exit', (code) => { startError = new Error(`代理进程退出（${code}）`); });
    child.unref();
    const deadline = Date.now() + DAEMON_START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (startError) throw new Error(`${startError.message}，查看日志：${logPath}`);
      const state = readState();
      if (state?.pid === child.pid && await healthCheck(state.port)) {
        console.log(`✓ 终端代理运行中: http://127.0.0.1:${state.port}/v1 (pid ${state.pid})`);
        return state;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    child.kill('SIGTERM');
    throw new Error(`代理启动超时，查看日志：${logPath}`);
  }

  const port = existing?.port || DEFAULT_PORT;
  // token 跨重启复用，保证 codex/claude 的一次性配置不因重启失效
  const token = existing?.token || require('crypto').randomUUID();

  const models = listModelsCli();
  if (!models.length) console.warn('! 未取到模型列表（不影响启动，/v1/models 将为空）');

  try {
    setJoyCodeAuthPath(require(path.join(ROOT, 'app/config')).loadConfig().joycodeAuthPath);
  } catch (_) {}

  const adapter = await startJoyCodeGatewayProxy({
    port,
    token,
    models,
    onError: (error) => {
      const message = error.publicMessage || error.message || '未知错误';
      console.error(`[joycode-gateway] ${new Date().toISOString()} ${message}`);
      if (error.statusCode === 401) {
        console.error('[joycode-gateway] 登录态可能已失效，可执行: joycode-cli login 后重启守护进程');
      }
    },
  });

  writeState({ port, token, pid: process.pid, startedAt: new Date().toISOString() });

  console.log(`✓ JoyCode 网关代理已启动: ${adapter.baseUrl}`);
  console.log(`  模型 ${models.length} 个 | 状态文件 ${STATE_FILE}`);

  const shutdown = () => {
    adapter.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return adapter;
}

async function printStatus() {
  const state = readState();
  const alive = state?.port ? await healthCheck(state.port) : false;
  if (alive) {
    console.log(`运行中: http://127.0.0.1:${state.port}/v1 (pid ${state.pid || '未知'})`);
  } else {
    console.log(state?.port
      ? `未运行 (端口 ${state.port} 无响应)。执行: node scripts/joycode-gateway-term.js start`
      : '未配置。执行: node scripts/joycode-gateway-term.js start');
    process.exitCode = 1;
  }
}

async function printEnv() {
  const state = readState();
  if (!state?.port || !await healthCheck(state.port)) {
    console.log('守护进程未运行，先执行: node scripts/joycode-gateway-term.js start');
    return;
  }
  const models = await fetchModels(state.port, state.token);
  const claudeModels = models.filter((id) => /^claude/i.test(id));
  const gptModels = models.filter((id) => /^gpt/i.test(id));

  console.log('# ===== JoyCode 网关终端接入 =====');
  console.log(`# 代理地址: http://127.0.0.1:${state.port}/v1`);
  console.log('');
  console.log('# ---- Claude Code ----');
  console.log('# 直接export（或包成 shell 函数，见下）:');
  console.log(`export ANTHROPIC_BASE_URL=http://127.0.0.1:${state.port}/v1`);
  console.log(`export ANTHROPIC_AUTH_TOKEN=${state.token}`);
  if (claudeModels.length) {
    console.log(`export ANTHROPIC_MODEL=${claudeModels[0]}`);
    if (claudeModels.length > 1) console.log(`export ANTHROPIC_SMALL_FAST_MODEL=${claudeModels[claudeModels.length - 1]}`);
  }
  console.log('');
  console.log('# ---- Codex (~/.codex/config.toml) ----');
  console.log('# [model_providers.joycode_gateway]');
  console.log(`# name = "JoyCode Gateway"`);
  console.log(`# base_url = "http://127.0.0.1:${state.port}/v1"`);
  console.log('# wire_api = "responses"');
  console.log('# experimental_bearer_token = "<上面的 token>"');
  console.log('# 启动: codex --profile joycode  (profile 需引用 model_provider 与 model)');
  console.log('');
  if (models.length) {
    console.log(`# 可用模型 (${models.length}): ${models.join(', ')}`);
  }
}

// codex 的 model_catalog_json 生成：字段结构对齐 dongcc-model-catalog.json
// （codex 0.162.0 会按 catalog 渲染 /model 列表，缺省 fallback 元数据则列表不全）
const CODEX_BASE_INSTRUCTIONS = 'You are Codex, a coding agent. You and the user share the same workspace and collaborate to achieve the user\'s goals.';

// 按 JoyCode 模型名推断推理档位：GPT/Claude 系给 low~max，国产模型给 none/high
function reasoningLevelsFor(modelId) {
  if (/^(gpt|claude|geminis|grok)/i.test(modelId)) {
    return [
      { description: 'Low', effort: 'low' },
      { description: 'Medium', effort: 'medium' },
      { description: 'High', effort: 'high' },
      { description: 'Maximum', effort: 'max' },
    ];
  }
  return [
    { description: 'Disable Thinking', effort: 'none' },
    { description: 'Enabled Thinking', effort: 'high' },
  ];
}

function buildCodexCatalogEntry(modelId) {
  return {
    slug: modelId,
    display_name: modelId,
    description: modelId,
    base_instructions: CODEX_BASE_INSTRUCTIONS,
    // JoyCode 网关不吐 usage 里的窗口信息，按 joycode-cli 自身窗口(272k)保守填
    context_window: 272000,
    max_context_window: 272000,
    effective_context_window_percent: 95,
    default_reasoning_level: 'high',
    default_reasoning_summary: 'none',
    supported_reasoning_levels: reasoningLevelsFor(modelId),
    supported_in_api: true,
    support_verbosity: false,
    supports_reasoning_summaries: true,
    supports_search_tool: false,
    supports_parallel_tool_calls: false,
    supports_image_detail_original: false,
    input_modalities: ['text', 'image'],
    experimental_supported_tools: [],
    additional_speed_tiers: [],
    service_tiers: [],
    availability_nux: null,
    shell_type: 'shell_command',
    truncation_policy: { limit: 10000, mode: 'bytes' },
    priority: 1000,
    upgrade: null,
    visibility: 'list',
  };
}

// codex 的 responses 端点实测只支持 GPT 系模型（Claude/国产模型走 responses 报 1032），
// 因此 catalog 只收录 GPT 系，避免 /model 列表出现不可用项。
function isCodexGatewayModel(modelId) {
  return /^gpt/i.test(modelId);
}

async function writeCodexCatalog(modelIds) {
  const state = readState();
  const models = modelIds || (state?.port && await healthCheck(state.port)
    ? await fetchModels(state.port, state.token)
    : listModelsCli());
  const codexModels = models.filter(isCodexGatewayModel);
  if (!codexModels.length) {
    throw new Error('未取到 GPT 系模型（JoyCode 模型列表为空或无 GPT 模型），未写入 catalog');
  }
  const catalog = { models: codexModels.map(buildCodexCatalogEntry) };
  const outPath = path.join(os.homedir(), '.codex', 'joycode-model-catalog.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(catalog, null, 2)}\n`);
  console.log(`✓ 已写入 codex 模型目录 (${codexModels.length}/${models.length} 个 GPT 系模型): ${outPath}`);
}

// ---- setup：一键接入 ----
const MANAGED_TOML_START = '# >>> msg-agent joycode gateway >>>';
const MANAGED_TOML_END = '# <<< msg-agent joycode gateway <<<';

function removeManagedBlock(text) {
  // 循环剥离所有旧块（可能因历史遗留出现重复标记，全部清干净）
  let base = text;
  for (;;) {
    const start = base.indexOf(MANAGED_TOML_START);
    const end = start >= 0 ? base.indexOf(MANAGED_TOML_END, start) : -1;
    if (start < 0 || end < 0) break;
    base = base.slice(0, start) + base.slice(end + MANAGED_TOML_END.length);
  }
  // 清掉历史遗留的游离结束标记（防止其反复堆积）
  base = base.split(MANAGED_TOML_END).join('');
  return base.trimEnd();
}

function replaceManagedBlock(text, block) {
  const base = removeManagedBlock(text);
  return `${base}${base ? '\n\n' : ''}${MANAGED_TOML_START}\n${block}\n${MANAGED_TOML_END}\n`;
}

function isGeneratedFile(relativePath, content) {
  if (relativePath === '.codex/joycode.config.toml') return content.includes('# JoyCode 网关 profile（由 msg-agent');
  try {
    const parsed = JSON.parse(content);
    if (relativePath === '.codex/joycode-model-catalog.json') {
      return Array.isArray(parsed.models) && parsed.models.every((model) => isCodexGatewayModel(model.slug) && model.base_instructions === CODEX_BASE_INSTRUCTIONS);
    }
    if (relativePath === '.claude/profiles/joycode-gateway.json') {
      return /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(parsed.env?.ANTHROPIC_BASE_URL || '') && !!parsed.env?.ANTHROPIC_AUTH_TOKEN;
    }
  } catch (_) {}
  return false;
}

function backupConfig() {
  if (fs.existsSync(BACKUP_FILE)) {
    readBackup();
    return;
  }
  const configPath = path.join(os.homedir(), '.codex', 'config.toml');
  const legacyConfigured = fs.existsSync(configPath) && fs.readFileSync(configPath, 'utf8').includes(MANAGED_TOML_START);
  const files = CONFIG_FILES.map(({ relativePath, managed }) => {
    const filePath = path.join(os.homedir(), relativePath);
    if (!fs.existsSync(filePath)) return { relativePath, existed: false };
    let content = fs.readFileSync(filePath);
    if (legacyConfigured && !managed && isGeneratedFile(relativePath, content.toString('utf8'))) return { relativePath, existed: false };
    if (managed && content.includes(MANAGED_TOML_START)) {
      const cleaned = removeManagedBlock(content.toString('utf8'));
      content = Buffer.from(cleaned ? `${cleaned}\n` : '');
    }
    return { relativePath, existed: true, content: content.toString('base64'), mode: fs.statSync(filePath).mode & 0o777 };
  });
  fs.mkdirSync(path.dirname(BACKUP_FILE), { recursive: true });
  fs.writeFileSync(BACKUP_FILE, `${JSON.stringify({ files }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
}

function readBackup() {
  if (!fs.existsSync(BACKUP_FILE)) return null;
  const backup = JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf8'));
  if (!Array.isArray(backup.files) || backup.files.length !== CONFIG_FILES.length || CONFIG_FILES.some(({ relativePath }) => {
    const matches = backup.files.filter((file) => file.relativePath === relativePath);
    return matches.length !== 1 || typeof matches[0].existed !== 'boolean' || (matches[0].existed && (typeof matches[0].content !== 'string' || !Number.isInteger(matches[0].mode)));
  })) throw new Error('终端配置备份无效，请先检查 ~/.joycode/gateway-term-backup.json');
  return backup;
}

async function restoreConfig() {
  const backup = readBackup();
  await stopDaemon();
  for (const { relativePath, managed } of CONFIG_FILES) {
    const filePath = path.join(os.homedir(), relativePath);
    const saved = backup?.files.find((file) => file.relativePath === relativePath);
    const original = saved?.existed ? Buffer.from(saved.content, 'base64') : null;
    const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    if (managed) {
      if (current === null) continue;
      const cleaned = removeManagedBlock(current);
      if (original && cleaned === removeManagedBlock(original.toString('utf8'))) {
        fs.writeFileSync(filePath, original);
        fs.chmodSync(filePath, saved.mode);
      } else if (current.includes(MANAGED_TOML_START)) {
        if (!cleaned && saved && !saved.existed) fs.unlinkSync(filePath);
        else fs.writeFileSync(filePath, cleaned ? `${cleaned}\n` : '');
      }
    } else if (original) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, original, { mode: saved.mode });
      fs.chmodSync(filePath, saved.mode);
    } else if (current !== null && (saved || isGeneratedFile(relativePath, current))) {
      fs.unlinkSync(filePath);
    }
  }
  if (backup) fs.unlinkSync(BACKUP_FILE);
  return backup
    ? '已还原终端配置并停止代理；共享配置中的其他改动保留。请重开终端。'
    : '已清理旧版终端接入配置并停止代理；旧版未备份，无法找回此前被覆盖的同名文件。请重开终端。';
}

async function terminalStatus() {
  const state = readState();
  const configPath = path.join(os.homedir(), '.codex', 'config.toml');
  return {
    configured: fs.existsSync(configPath) && fs.readFileSync(configPath, 'utf8').includes(MANAGED_TOML_START),
    backedUp: fs.existsSync(BACKUP_FILE),
    running: !!state?.port && await healthCheck(state.port),
    port: state?.port || DEFAULT_PORT,
  };
}

async function syncTerminalCatalog(models) {
  if (!(await terminalStatus()).configured) return false;
  if (terminalOperationRunning) throw new Error('终端接入操作进行中，请稍后重新同步模型');
  backupConfig();
  await writeCodexCatalog(models.map((model) => model.model));
  return true;
}

function setupCodex(state, models) {
  const codexDir = path.join(os.homedir(), '.codex');
  fs.mkdirSync(codexDir, { recursive: true });

  // 1. config.toml: provider（managed 块方式追加，不碰其他内容）
  const configPath = path.join(codexDir, 'config.toml');
  const current = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const providerBlock = [
    `[model_providers.joycode_gateway]`,
    `name = "JoyCode Gateway"`,
    `base_url = "http://127.0.0.1:${state.port}/v1"`,
    `wire_api = "responses"`,
    `supports_websockets = false`,
    `experimental_bearer_token = "${state.token}"`,
  ].join('\n');
  fs.writeFileSync(configPath, replaceManagedBlock(current, providerBlock));

  // 2. joycode.config.toml: profile（codex 0.162+ 要求 profile 独立文件，整体覆盖即可）
  const profilePath = path.join(codexDir, 'joycode.config.toml');
  const gptModels = models.filter(isCodexGatewayModel);
  const defaultGpt = gptModels.includes('GPT-6 Sol') ? 'GPT-6 Sol' : (gptModels[0] || 'GPT-6 Sol');
  fs.writeFileSync(profilePath, [
    `# JoyCode 网关 profile（由 msg-agent scripts/joycode-gateway-term.js setup 生成）`,
    `# 刷新模型列表: 在 msg-agent 设置中点击「同步 JoyCode 模型」`,
    `model = "${defaultGpt}"`,
    `model_provider = "joycode_gateway"`,
    `model_reasoning_effort = "high"`,
    `model_catalog_json = "joycode-model-catalog.json"`,
    ``,
  ].join('\n'));

  return { configPath, profilePath };
}

async function setupClaude(state, claudeModel) {
  const profileDir = path.join(os.homedir(), '.claude', 'profiles');
  fs.mkdirSync(profileDir, { recursive: true });
  const profilePath = path.join(profileDir, 'joycode-gateway.json');
  const settings = {
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${state.port}/v1`,
      ANTHROPIC_AUTH_TOKEN: state.token,
      ...(claudeModel ? {
        ANTHROPIC_MODEL: claudeModel,
        ANTHROPIC_SMALL_FAST_MODEL: claudeModel,
      } : {}),
    },
    permissions: { defaultMode: 'bypassPermissions' },
  };
  fs.writeFileSync(profilePath, `${JSON.stringify(settings, null, 2)}\n`);
  return profilePath;
}

function setupShell() {
  const scriptPath = daemonScriptPath();
  const startCommand = process.versions.electron
    ? `ELECTRON_RUN_AS_NODE=1 ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} start`
    : `node ${JSON.stringify(scriptPath)} start`;
  const port = readState()?.port || DEFAULT_PORT;
  // 注意：block 不带首尾标记，由 replaceManagedBlock 统一包裹
  const block = [
    `# 海外模型直连：jcodex (GPT) / jclaude (Claude)，代理未运行会自动拉起`,
    `# 管理: 在 msg-agent 设置中配置、启动、停止或还原`,
    `_jc_ensure_daemon() {`,
    `  curl -fsS -m 1 http://127.0.0.1:${port}/healthz >/dev/null 2>&1 || \\`,
    `    ${startCommand} >/dev/null`,
    `}`,
    `jcodex() { _jc_ensure_daemon && command codex --profile joycode "$@"; }`,
    `jclaude() { _jc_ensure_daemon && command claude --settings ~/.claude/profiles/joycode-gateway.json "$@"; }`,
  ].join('\n');

  const written = [];
  for (const rcName of ['.zshrc', '.bashrc']) {
    const rcPath = path.join(os.homedir(), rcName);
    if (!fs.existsSync(rcPath)) continue;
    const current = fs.readFileSync(rcPath, 'utf8');
    fs.writeFileSync(rcPath, replaceManagedBlock(current, block));
    written.push(rcPath);
  }
  return written;
}

async function runSetup(options = {}) {
  console.log('== JoyCode 网关终端接入 setup ==\n');

  // 0. 登录态检查（startDaemon 内部也会查，这里提前给出友好提示）
  try {
    readJoyCodeState({ force: true });
  } catch (error) {
    throw new Error(`${error.publicMessage || error.message}；请先完成 JoyCode 登录后重试`);
  }
  console.log('✓ JoyCode 登录态有效');

  // 1. 启动代理（幂等）
  await startDaemon();
  const state = readState();
  if (!state?.port || !await healthCheck(state.port)) {
    throw new Error('代理启动失败，查看日志: ~/.joycode/gateway-term.log');
  }
  console.log(`✓ 网关代理运行中: http://127.0.0.1:${state.port}/v1`);

  // 2. 拉模型列表，确定默认模型
  const models = options.models || await fetchModels(state.port, state.token);
  const claudeModels = models.filter((id) => /^claude/i.test(id));
  const claudeModel = claudeModels[0] || '';
  if (!claudeModels.length) console.warn('! 模型列表无 Claude 系，jclaude 将用 codex 默认模型名（可能不可用）');
  if (!models.some(isCodexGatewayModel)) console.warn('! 模型列表无 GPT 系，jcodex /model 列表将为空');

  if (!models.some(isCodexGatewayModel)) throw new Error('未获取到 GPT 系模型，终端配置未修改，请同步 JoyCode 模型后重试');
  backupConfig();

  // 3. 写 codex 配置 + catalog
  setupCodex(state, models);
  await writeCodexCatalog(models);
  console.log(`✓ Codex: ~/.codex/config.toml (provider) + joycode.config.toml (profile) + 模型目录已写入`);

  // 4. 写 claude 配置
  const claudeProfilePath = await setupClaude(state, claudeModel);
  console.log(`✓ Claude: ${claudeProfilePath} (bypassPermissions)`);

  // 5. 写 shell 包装
  const rcs = setupShell();
  if (rcs.length) console.log(`✓ Shell: ${rcs.map((rc) => path.basename(rc)).join(' / ')} 已加 jcodex/jclaude`);

  console.log(`\n== 完成 ==`);
  console.log(`新开终端后即可使用: jcodex  /  jclaude`);
  console.log(`当前终端立即生效: source ~/.zshrc  (bash: source ~/.bashrc)`);
  if (claudeModel) console.log(`Claude 默认模型: ${claudeModel}`);
  const gptList = models.filter(isCodexGatewayModel);
  if (gptList.length) console.log(`Codex  可选模型: ${gptList.join(' / ')}`);
  return '终端接入配置完成，代理已启动。请重开终端后使用 jcodex / jclaude（jclaude 默认跳过权限确认）。';
}

async function terminalAction(action, options = {}) {
  if (!Object.values(JOYCODE_TERMINAL_ACTION).includes(action)) throw new Error('不支持的终端接入操作');
  if (terminalOperationRunning) throw new Error('终端接入操作进行中，请稍后重试');
  terminalOperationRunning = true;
  try {
    let message;
    switch (action) {
      case JOYCODE_TERMINAL_ACTION.SETUP: message = await runSetup(options); break;
      case JOYCODE_TERMINAL_ACTION.START: await startDaemon(); message = '终端代理已启动'; break;
      case JOYCODE_TERMINAL_ACTION.STOP: await stopDaemon(); message = '终端代理已停止，配置保留'; break;
      case JOYCODE_TERMINAL_ACTION.RESTORE: message = await restoreConfig(); break;
    }
    return { message, status: await terminalStatus() };
  } finally {
    terminalOperationRunning = false;
  }
}

async function main() {
  const command = process.argv[2] || 'status';
  switch (command) {
    case 'start': return startDaemon({ foreground: process.env.JOYCODE_GATEWAY_TERM_CHILD === '1' });
    case 'stop': return stopDaemon();
    case 'status': return printStatus();
    case 'env': return printEnv();
    case 'write-catalog': return writeCodexCatalog();
    case 'setup': return runSetup();
    case 'restore': return console.log(await restoreConfig());
    case 'models': {
      const state = readState();
      if (!state?.port || !await healthCheck(state.port)) return console.log('守护进程未运行');
      const models = await fetchModels(state.port, state.token);
      console.log(models.length ? models.join('\n') : '(空)');
      return undefined;
    }
    default:
      console.log('用法: node scripts/joycode-gateway-term.js setup|start|stop|restore|status|env|models|write-catalog');
      return process.exit(1);
  }
}

if (require.main === module) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { terminalAction, terminalStatus, syncTerminalCatalog };
