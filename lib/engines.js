'use strict';
// 执行引擎枚举：subAgent 派发任务时用哪个 CLI。
// 路由/压缩/闲聊始终用 claude(见 router.js / main.js compact / pipeline chatFallback)，只有派发受此控制。

const ENGINE = {
  CLAUDE: 'claude',
  CODEX: 'codex',
};

const ENGINE_LABELS = {
  [ENGINE.CLAUDE]: 'Claude',
  [ENGINE.CODEX]: 'Codex',
};

const DEFAULT_ENGINE = ENGINE.CLAUDE;

// 归一化：非法/空值回落默认引擎，避免上游误传字符串导致分流到不存在的封装。
function normalizeEngine(v) {
  const s = String(v || '').toLowerCase().trim();
  return Object.values(ENGINE).includes(s) ? s : DEFAULT_ENGINE;
}

module.exports = { ENGINE, ENGINE_LABELS, DEFAULT_ENGINE, normalizeEngine };
