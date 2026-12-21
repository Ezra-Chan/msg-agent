'use strict';
// 会话引擎枚举：路由、压缩、闲聊与 subAgent 派发统一使用当前选择的 CLI。

const ENGINE = {
  CLAUDE: 'claude',
  CODEX: 'codex',
  DEEPSEEK: 'deepseek',
  JOYCODE: 'joycode',
  CODEBUDDY: 'codebuddy',
};

const ENGINE_LABELS = {
  [ENGINE.CLAUDE]: 'Claude',
  [ENGINE.CODEX]: 'Codex',
  [ENGINE.DEEPSEEK]: 'DSH',
  [ENGINE.JOYCODE]: 'JoyCode',
  [ENGINE.CODEBUDDY]: 'CodeBuddy',
};

const DEFAULT_ENGINE = ENGINE.CLAUDE;

// joycode-cli 是 codex 的分支：CLI 参数、exec --json 事件流、TOML 覆盖语义完全一致，
// 因此 provider 代理桥接、headroom 注入、重试策略等都按同一条 codex 协议路径处理。
const CODEX_PROTOCOL_ENGINES = [ENGINE.CODEX, ENGINE.JOYCODE];

function isCodexProtocolEngine(v) {
  return CODEX_PROTOCOL_ENGINES.includes(normalizeEngine(v));
}

// 归一化：非法/空值回落默认引擎，避免上游误传字符串导致分流到不存在的封装。
function normalizeEngine(v) {
  const s = String(v || '').toLowerCase().trim();
  return Object.values(ENGINE).includes(s) ? s : DEFAULT_ENGINE;
}

module.exports = {
  ENGINE,
  ENGINE_LABELS,
  DEFAULT_ENGINE,
  CODEX_PROTOCOL_ENGINES,
  isCodexProtocolEngine,
  normalizeEngine,
};
