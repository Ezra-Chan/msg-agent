// 引擎 / 模型预设（renderer 侧单一数据源，供 Chat/Settings 共享）。
// 后端分流只依赖 lib/engines.js 的 normalizeEngine；模型目录与联动是纯 UI 逻辑，放这里。
export const ENGINE_LABEL = { '': '跟随默认', claude: 'Claude', codex: 'Codex', deepseek: 'DSH', joycode: 'JoyCode' };

export const ENGINE_MODELS = {
  claude: [
    { value: '', label: 'CLI 默认', target: '' },
    { value: 'opus', label: 'Opus', target: '' },
    { value: 'sonnet', label: 'Sonnet', target: '' },
    { value: 'haiku', label: 'Haiku', target: '' },
  ],
  codex: [
    { value: '', label: '跟随 Codex 配置', target: '' },
  ],
  deepseek: [

    { value: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', target: 'deepseek-v4-flash' },

  ],
  joycode: [
    { value: '', label: '跟随 JoyCode 配置', target: '' },
  ],
};

export const ENGINE_DEFAULT_MODEL = { claude: '', codex: '', deepseek: 'deepseek-v4-flash', joycode: '' };
export const ENGINE_CAPABILITIES_PENDING = Object.freeze({
  engines: Object.freeze({ joycode: false }),
});

export function isEngineAvailable(capabilities, engine) {
  return capabilities?.engines?.[engine] !== false;
}

export const REASONING_EFFORT_LABEL = {
  none: '极低',
  low: '轻度',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
};

export const MULTI_AGENT_MODE = { STANDARD: 'standard', ULTRA: 'ultra' };
export const MULTI_AGENT_MODE_LABEL = { standard: '标准', ultra: 'Ultra' };

export const ENGINE_REASONING_EFFORTS = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  deepseek: [],
  joycode: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
};

// joycode-cli 是 codex 分支，同样支持 --enable multi_agent
const MULTI_AGENT_ENGINES = ['codex', 'joycode'];

export function effortsForEngine(engine) {
  return ENGINE_REASONING_EFFORTS[normalizeEngine(engine)] || [];
}

export function effortForEngine(engine, effort) {
  const value = String(effort || '').toLowerCase().trim();
  return effortsForEngine(engine).includes(value) ? value : '';
}

export function multiAgentModesForEngine(engine) {
  return MULTI_AGENT_ENGINES.includes(normalizeEngine(engine)) ? Object.values(MULTI_AGENT_MODE) : [];
}

export function multiAgentModeForEngine(engine, mode) {
  return MULTI_AGENT_ENGINES.includes(normalizeEngine(engine)) && Object.values(MULTI_AGENT_MODE).includes(mode)
    ? mode
    : '';
}

export function normalizeEngine(v) {
  const s = String(v || '').toLowerCase().trim();
  return (s === 'claude' || s === 'codex' || s === 'deepseek' || s === 'joycode') ? s : 'claude';
}

export function modelsForEngine(engine, modelCatalog) {
  const normalizedEngine = normalizeEngine(engine);
  const entry = modelCatalog?.[normalizedEngine];
  const configured = entry?.models;
  if (entry?.replaceDefaults === true && Array.isArray(configured)) return configured;
  return Array.isArray(configured) && configured.length
    ? configured
    : (ENGINE_MODELS[normalizedEngine] || []);
}

export function engineModelCatalog(modelCatalog) {
  return Object.fromEntries(Object.keys(ENGINE_MODELS).map((engine) => [
    engine,
    modelsForEngine(engine, modelCatalog),
  ]));
}

export function isModelValidFor(engine, model, modelCatalog) {
  return modelsForEngine(engine, modelCatalog).some((item) => item.value === (model || ''));
}

export function modelForEngine(engine, model, modelCatalog) {
  const normalizedEngine = normalizeEngine(engine);
  return isModelValidFor(normalizedEngine, model, modelCatalog)
    ? (model || '')
    : (modelsForEngine(normalizedEngine, modelCatalog)[0]?.value ?? ENGINE_DEFAULT_MODEL[normalizedEngine] ?? '');
}

export function modelLabel(engine, model, modelCatalog, cliModel = '') {
  const models = modelsForEngine(engine, modelCatalog);
  const hit = models.find((item) => item.value === (model || ''));
  if (hit?.target) return hit.target;
  if (!model && cliModel) {
    return models.find((item) => item.value === cliModel)?.target || cliModel;
  }
  return hit?.label || model || '跟随默认';
}

export function modelChoicesForEngine(engine, modelCatalog, cliModel = '', selectedModel = '') {
  const choices = new Map();
  for (const model of modelsForEngine(engine, modelCatalog)) {
    const identity = model.modelRef || (model.target
      ? JSON.stringify([model.target, model.provider || '', model.protocol || ''])
      : model.value);
    if (!choices.has(identity) || model.value === selectedModel) {
      choices.set(identity, { ...model, label: modelLabel(engine, model.value, modelCatalog, cliModel) });
    }
  }
  return [...choices.values()];
}
