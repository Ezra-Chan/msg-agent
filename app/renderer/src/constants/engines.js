// 引擎 / 模型预设（renderer 侧单一数据源，供 Chat/Settings 共用）。
// 后端分流只需 lib/engines.js 的 normalizeEngine；模型预设与联动是纯 UI 逻辑，放这里。
// 不同引擎的模型完全不同，故按引擎分列；切引擎时用 modelForEngine 归一化当前模型。

export const ENGINE_LABEL = { '': '跟随默认', claude: 'Claude', codex: 'Codex' };

// 每引擎可选模型。value='' 表示用该引擎 CLI 的默认模型(不显式传 -m)。
// claude: opus/sonnet/haiku 是 claude CLI 别名；
// codex: 不在此列候选——用户手改 ~/.codex/config.toml 的 model 字段切模型，
// UI 只展示"跟随 Codex 配置（当前: X）"，X 由 store.codexCurrentModel 实时读 toml 注入。
export const ENGINE_MODELS = {
  claude: [
    { value: '', label: 'CLI默认' },
    { value: 'opus', label: 'Opus' },
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'haiku', label: 'Haiku' },
  ],
  codex: [
    { value: '', label: '跟随 Codex 配置' },
  ],
};

// 每引擎默认模型：切引擎且当前模型在新引擎不可选时回落到它。
// codex 回落 ''（跟随 Codex 配置），不硬编码具体模型。
export const ENGINE_DEFAULT_MODEL = { claude: '', codex: '' };

export function normalizeEngine(v) {
  const s = String(v || '').toLowerCase().trim();
  return (s === 'claude' || s === 'codex') ? s : 'claude';
}

// 某引擎下某模型是否可选。
export function isModelValidFor(engine, model) {
  const list = ENGINE_MODELS[normalizeEngine(engine)] || [];
  return list.some((m) => m.value === (model || ''));
}

// 切引擎后归一化模型：当前模型在新引擎不可选则回落新引擎默认模型。
export function modelForEngine(engine, model) {
  const e = normalizeEngine(engine);
  return isModelValidFor(e, model) ? (model || '') : (ENGINE_DEFAULT_MODEL[e] || '');
}

// 引擎+模型 → 展示用模型标签。
export function modelLabel(engine, model) {
  const list = ENGINE_MODELS[normalizeEngine(engine)] || [];
  const hit = list.find((m) => m.value === (model || ''));
  return hit ? hit.label : (model || '跟随默认');
}
