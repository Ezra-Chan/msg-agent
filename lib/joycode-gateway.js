'use strict';

/**
 * JoyCode 网关集成
 *
 * 从 ~/.joycode/auth.json（可用 MSG_AGENT_JOYCODE_AUTH_JSON 覆盖）读取 joycode-cli 的登录态（无需 JoyCode 桌面端），
 * 将 OpenAI 兼容请求转发到 JoyCode Color Gateway。
 *
 * 移植自 ~/Downloads/scripts/server.js + logging.js + model-aliases.js，
 * 适配 msg-agent 的 Electron 环境：
 *   - 登录态改为从 ~/.joycode/auth.json 读取（joycode-cli 登录后生成）
 *   - 模型列表通过 joycode-cli models --json 获取
 *   - 保留 state.vscdb 路径作为 JoyCode 桌面端回退
 */

const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const JOYCODE_STATE_KEY = 'JoyCode.joycoder-editor';
const JOYCODE_FUNCTION_ID_CHAT = 'chat_completions';
const JOYCODE_FUNCTION_ID_RESPONSES = 'responses_completions';
const JOYCODE_FUNCTION_ID_ANTHROPIC = 'anthropic_completions';
const ANTHROPIC_API_VERSION = '2023-06-01';
const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;
const JOYCODE_RESERVED_CACHE_BREAKPOINTS = 1;
const JOYCODE_PROTOCOL = Object.freeze({ CHAT: 'chat', RESPONSES: 'responses', ANTHROPIC: 'anthropic' });
const JOYCODE_AUTH_ERROR = Object.freeze({
  STATUS: 401,
  TYPE: 'authentication_error',
  CODE: 'joycode_login_required',
  MESSAGE: '尚未登录 JoyCode 或登录态已失效，请前往「设置 → 执行 → 模型来源」打开 JoyCode 登录页，登录后重试当前任务。终端也可运行 joycode-cli login。',
});
const JOYCODE_GATEWAY_APP_ID = 'joycode_ide';
const JOYCODE_GATEWAY_SIGNING_KEY = '0691a3f0b37b4a85aeb63ad0fc7db3ed';

// JoyCode 桌面端 state.vscdb 路径（回退用）
const JOYCODE_STATE_DB = path.join(
  os.homedir(),
  'Library/Application Support/JoyCode/User/globalStorage/state.vscdb',
);

// joycode-cli 登录态文件
const JOYCODE_AUTH_JSON = path.join(os.homedir(), '.joycode', 'auth.json');

// 应用设置指定的登录态文件；空=使用默认 ~/.joycode/auth.json（用户自己的登录态）
let authPathSetting = '';

function expandAuthPath(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function setJoyCodeAuthPath(value) {
  const next = typeof value === 'string' ? value.trim() : '';
  if (next !== authPathSetting) clearJoyCodeLoginCache();
  authPathSetting = next;
}

// 应用设置优先，避免界面上的“恢复我的登录态”被遗留环境变量覆盖；未设置时再读环境变量
function configuredJoyCodeAuthPath(env) {
  if (authPathSetting) return expandAuthPath(authPathSetting);
  const source = env || (typeof process !== 'undefined' && process.env ? process.env : {});
  const override = typeof source.MSG_AGENT_JOYCODE_AUTH_JSON === 'string'
    ? source.MSG_AGENT_JOYCODE_AUTH_JSON.trim()
    : '';
  return override ? expandAuthPath(override) : '';
}

function resolveJoyCodeAuthPath(env) {
  return configuredJoyCodeAuthPath(env) || JOYCODE_AUTH_JSON;
}

function joyCodeAuthPathInfo(env) {
  const source = env || (typeof process !== 'undefined' && process.env ? process.env : {});
  const envValue = typeof source.MSG_AGENT_JOYCODE_AUTH_JSON === 'string'
    ? source.MSG_AGENT_JOYCODE_AUTH_JSON.trim()
    : '';
  const value = authPathSetting || envValue;
  const resolved = value ? expandAuthPath(value) : JOYCODE_AUTH_JSON;
  return {
    path: resolved,
    source: authPathSetting ? 'setting' : envValue ? 'env' : 'default',
    exists: fs.existsSync(resolved),
    defaultPath: JOYCODE_AUTH_JSON,
    envOverridden: !!(authPathSetting && envValue && expandAuthPath(authPathSetting) !== expandAuthPath(envValue)),
  };
}

// ---- 模型别名 ----
// joycode-cli models --json 返回的模型名已是网关接受的格式（如 "GPT-6 Sol"），
// 不再需要硬编码别名。仅保留驼峰→空格风格的小写容错。

function resolveJoyCodeModel(model) {
  if (!model) return model;
  // 如果传入的是去掉后缀的小写形式（如 gpt-6-sol），尝试还原为 "GPT-6 Sol" 风格
  // 但网关本身能接受 models --json 返回的原始名称，所以一般不需要转换
  return model;
}

// ---- 读取 JoyCode 登录态 ----

let cachedLogin = null;
let cachedAt = 0;
let cachedAuthPath = '';
const CACHE_TTL = 30_000; // 30 秒缓存

function clearJoyCodeLoginCache() {
  cachedLogin = null;
  cachedAt = 0;
  cachedAuthPath = '';
}

function createJoyCodeAuthError() {
  const error = new GatewayError(JOYCODE_AUTH_ERROR.STATUS, JOYCODE_AUTH_ERROR.MESSAGE);
  error.code = JOYCODE_AUTH_ERROR.CODE;
  return error;
}

/**
 * 读取 JoyCode 登录态。
 *
 * 优先从 ~/.joycode/auth.json（joycode-cli 登录生成）读取，
 * 回退到 JoyCode 桌面端的 state.vscdb（sqlite3 CLI）。
 *
 * 两个来源的返回格式统一为与 scripts 中 jdhLoginInfo 相同的结构：
 * { ptKey, loginType, colorBaseUrl, masterBaseUrl, base_url, tenant, orgFullName, userId }
 */
function readJoyCodeState(options = {}) {
  const now = Date.now();
  const customAuthPath = configuredJoyCodeAuthPath();
  const authPath = customAuthPath || JOYCODE_AUTH_JSON;
  if (cachedLogin && cachedAuthPath === authPath && now - cachedAt < CACHE_TTL && !options.force) {
    return cachedLogin;
  }

  let login;

  // 优先从 auth.json 读取
  try {
    login = readAuthJson(authPath);
  } catch (authError) {
    // 显式指定登录态文件时，不再回退 JoyCode 桌面端登录态，避免误用本机账号
    if (customAuthPath) {
      clearJoyCodeLoginCache();
      throw createJoyCodeAuthError();
    }
    // 回退到 state.vscdb
    try {
      login = (options.readStateVscDb || readStateVscDb)(options.joyCodeStateDb);
    } catch (dbError) {
      clearJoyCodeLoginCache();
      throw createJoyCodeAuthError();
    }
  }

  cachedLogin = login;
  cachedAt = now;
  cachedAuthPath = authPath;
  return login;
}

/**
 * 从登录态文件（默认 ~/.joycode/auth.json）读取登录态，转换为统一的 jdhLoginInfo 结构。
 */
function readAuthJson(authPath = resolveJoyCodeAuthPath()) {
  const raw = fs.readFileSync(authPath, 'utf8');
  const auth = JSON.parse(raw);
  const tokens = auth.tokens || {};

  const login = {
    ptKey: tokens.access_token || '',
    loginType: auth.login_type || '',
    colorBaseUrl: auth.color_base_url || auth.colorBaseUrl || '',
    masterBaseUrl: auth.masterBaseUrl || auth.base_url || '',
    base_url: auth.base_url || '',
    tenant: auth.tenant || '',
    orgFullName: auth.orgFullName || '',
    userId: auth.userId || '',
    userName: auth.userName || '',
    erp: auth.erp || '',
  };

  if (!login.ptKey || !login.loginType) {
    throw createJoyCodeAuthError();
  }

  return { jdhLoginInfo: login };
}

/**
 * 从 JoyCode 桌面端的 state.vscdb 读取登录态（回退路径）。
 */
function readStateVscDb(databasePath = JOYCODE_STATE_DB) {
  let raw;
  try {
    const escapedPath = databasePath.replace(/'/g, "''");
    const sql = `SELECT value FROM ItemTable WHERE key = '${JOYCODE_STATE_KEY}'`;
    raw = execSync(`sqlite3 '${escapedPath}' "${sql}"`, {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new GatewayError(503, `无法读取 JoyCode 桌面端 state.vscdb：${error.message}`);
  }

  if (!raw || !raw.trim()) {
    throw new GatewayError(503, 'JoyCode 桌面端登录态为空');
  }

  const state = JSON.parse(raw.trim());
  if (!state?.jdhLoginInfo?.ptKey) {
    throw createJoyCodeAuthError();
  }
  return state;
}

/**
 * 提取登录信息，校验必要字段。
 */
function extractLogin(state) {
  const login = state?.jdhLoginInfo ?? state ?? {};
  if (!login.ptKey || !login.loginType) {
    throw createJoyCodeAuthError();
  }

  const baseUrl = login.colorBaseUrl || login.masterBaseUrl || login.base_url;
  if (!baseUrl) {
    throw new GatewayError(503, 'JoyCode 登录态中没有可用的网关 URL');
  }

  return { login, baseUrl };
}

// ---- 构造上游请求 ----

function createColorGatewayUrl(origin, functionId) {
  const query = {
    appid: JOYCODE_GATEWAY_APP_ID,
    functionId,
    t: Date.now(),
  };
  const signingText = Object.keys(query)
    .sort()
    .map((key) => query[key])
    .filter(hasValue)
    .join('&');
  const sign = crypto
    .createHmac('sha256', JOYCODE_GATEWAY_SIGNING_KEY)
    .update(signingText)
    .digest('hex');
  const url = new URL('/api', origin);
  for (const [key, value] of Object.entries({ ...query, sign })) {
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function limitAnthropicCacheBreakpoints(body) {
  const groups = [body.tools, body.system, ...(body.messages || []).map(message => message.content)].filter(Array.isArray);
  const clientLimit = ANTHROPIC_MAX_CACHE_BREAKPOINTS - JOYCODE_RESERVED_CACHE_BREAKPOINTS;
  const excess = new Set(groups.flat().filter(block => block?.cache_control).slice(0, -clientLimit));
  if (!excess.size) return;
  const trimBlock = (block) => {
    if (!excess.has(block)) return block;
    const { cache_control, ...content } = block;
    return content;
  };
  if (Array.isArray(body.tools)) body.tools = body.tools.map(trimBlock);
  if (Array.isArray(body.system)) body.system = body.system.map(trimBlock);
  if (Array.isArray(body.messages)) {
    body.messages = body.messages.map(message => Array.isArray(message.content)
      ? { ...message, content: message.content.map(trimBlock) } : message);
  }
}

/**
 * 构造发送给 JoyCode 网关的请求（URL + headers + body）。
 */
function createJoyCodeDesktopRequest(payload, requestId, protocol, options = {}) {
  const state = readJoyCodeState(options);
  const { login, baseUrl } = extractLogin(state);

  const functionId = protocol === JOYCODE_PROTOCOL.ANTHROPIC ? JOYCODE_FUNCTION_ID_ANTHROPIC
    : protocol === JOYCODE_PROTOCOL.RESPONSES ? JOYCODE_FUNCTION_ID_RESPONSES : JOYCODE_FUNCTION_ID_CHAT;
  const rawPath = protocol === JOYCODE_PROTOCOL.ANTHROPIC ? '/api/saas/anthropic/v1/messages'
    : protocol === JOYCODE_PROTOCOL.RESPONSES ? '/api/saas/openai/v1/responses' : '/api/saas/openai/v2/chat/completions';
  const url = login.colorBaseUrl
    ? createColorGatewayUrl(baseUrl, functionId)
    : new URL(rawPath, baseUrl).toString();

  const body = { ...payload, model: resolveJoyCodeModel(payload.model) };
  if (protocol === JOYCODE_PROTOCOL.ANTHROPIC) delete body.context_management;
  if (protocol === JOYCODE_PROTOCOL.ANTHROPIC && Array.isArray(body.messages)) {
    const systemMessages = body.messages.filter((message) => message.role === 'system');
    if (systemMessages.length) {
      body.messages = body.messages.filter((message) => message.role !== 'system');
      body.system = [
        ...(typeof body.system === 'string' ? [{ type: 'text', text: body.system }] : body.system || []),
        ...systemMessages.flatMap((message) => typeof message.content === 'string'
          ? [{ type: 'text', text: message.content }]
          : message.content),
      ];
    }
  }
  if (protocol === JOYCODE_PROTOCOL.ANTHROPIC) limitAnthropicCacheBreakpoints(body);
  for (const key of Object.keys(body)) {
    if (key.toLowerCase() === 'chatid') delete body[key];
  }
  body.tenant = login.tenant ?? '';
  body.orgFullName = login.orgFullName ?? '';
  body.userId = login.userId ?? '';
  body.client = 'JoyCode-Gateway-Proxy';
  body.clientVersion = '1.0.0';
  body.language = body.language ?? 'UNKNOWN';
  body.sendSource = body.sendSource ?? 'msg-agent-proxy';
  if (protocol === JOYCODE_PROTOCOL.CHAT && body.stream && body.stream_options === undefined) {
    body.stream_options = { include_usage: true };
  }

  return {
    url,
    body,
    protocol,
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      accept: body.stream ? 'text/event-stream' : 'application/json',
      'x-ms-client-request-id': requestId,
      'source-type': 'joycoder-ide',
      ...(protocol === JOYCODE_PROTOCOL.ANTHROPIC ? {
        'anthropic-version': options.anthropicVersion || ANTHROPIC_API_VERSION,
        ...(options.anthropicBeta ? { 'anthropic-beta': options.anthropicBeta } : {}),
      } : {}),
      ptKey: login.ptKey,
      loginType: login.loginType,
      tenant: encodeURIComponent(login.tenant ?? ''),
    },
  };
}

// ---- Responses SSE 拆包 ----

class JoyCodeResponsesSseUnwrapper {
  #buffer = '';
  #decoder = new TextDecoder();
  #awaitingEventData = false;

  add(chunk) {
    this.#buffer += this.#decoder.decode(chunk, { stream: true });
    return this.#consumeLines(false);
  }

  finish() {
    this.#buffer += this.#decoder.decode();
    return this.#consumeLines(true);
  }

  #consumeLines(flush) {
    const lines = this.#buffer.split(/\r?\n/);
    if (flush) {
      this.#buffer = '';
    } else {
      this.#buffer = lines.pop() ?? '';
    }
    const unwrapped = [];
    for (const line of lines) {
      if (this.#awaitingEventData && !line) continue;
      this.#awaitingEventData = line.startsWith('data: event:');
      unwrapped.push(unwrapJoyCodeSseUnwrapper(line));
    }
    return unwrapped.join('\n') + (!flush && unwrapped.length ? '\n' : '');
  }
}

function unwrapJoyCodeSseUnwrapper(line) {
  if (line.startsWith('data: event:') || line.startsWith('data: data:')) {
    return line.slice('data: '.length);
  }
  return line;
}

// ---- 提取日志文本 ----

const LOG_CHAR_LIMIT = 1000;

function truncateForLog(value, limit = LOG_CHAR_LIMIT) {
  const chars = Array.from(String(value ?? ''));
  return {
    text: chars.slice(0, limit).join(''),
    truncated: chars.length > limit,
  };
}

function extractCompletionText(value) {
  const choices = Array.isArray(value?.choices) ? value.choices : [];
  const parts = [];
  for (const choice of choices) {
    const message = choice?.message ?? choice?.delta;
    appendContent(parts, message?.reasoning_content);
    appendContent(parts, message?.content);
  }
  return parts.join('');
}

function appendContent(parts, content) {
  if (typeof content === 'string') {
    parts.push(content);
    return;
  }
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (typeof item === 'string') parts.push(item);
    else if (typeof item?.text === 'string') parts.push(item.text);
  }
}

// ---- 错误类 ----

class GatewayError extends Error {
  constructor(statusCode, publicMessage) {
    super(publicMessage);
    this.statusCode = statusCode;
    this.publicMessage = publicMessage;
  }
}

function hasValue(value) {
  return value !== '' && value !== undefined && value !== null;
}

module.exports = {
  JOYCODE_AUTH_ERROR,
  createJoyCodeAuthError,
  clearJoyCodeLoginCache,
  JOYCODE_PROTOCOL,
  JOYCODE_STATE_DB,
  JOYCODE_AUTH_JSON,
  setJoyCodeAuthPath,
  resolveJoyCodeAuthPath,
  joyCodeAuthPathInfo,
  JOYCODE_GATEWAY_APP_ID,
  readJoyCodeState,
  extractLogin,
  resolveJoyCodeModel,
  createJoyCodeDesktopRequest,
  createColorGatewayUrl,
  JoyCodeResponsesSseUnwrapper,
  GatewayError,
  truncateForLog,
  extractCompletionText,
};
