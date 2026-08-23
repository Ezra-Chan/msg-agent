'use strict';
// 会话引擎枚举：路由、压缩、闲聊与 subAgent 派发统一使用当前选择的 CLI。

const ENGINE = {
  CLAUDE: 'claude',
  CODEX: 'codex',
  DEEPSEEK: 'deepseek',
};

const ENGINE_LABELS = {
  [ENGINE.CLAUDE]: 'Claude',
  [ENGINE.CODEX]: 'Codex',

  [ENGINE.DEEPSEEK]: 'DeepSeek',
};

const DEFAULT_ENGINE = ENGINE.CLAUDE;

// 归一化：非法/空值回落默认引擎，避免上游误传字符串导致分流到不存在的封装。
function normalizeEngine(v) {
  const s = String(v || '').toLowerCase().trim();
  return Object.values(ENGINE).includes(s) ? s : DEFAULT_ENGINE;
}

module.exports = { ENGINE, ENGINE_LABELS, DEFAULT_ENGINE, normalizeEngine };
