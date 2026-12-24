// 引擎 / 模型预设（renderer 侧单一数据源，供 Chat/Settings 共享）。
// 后端分流只依赖 lib/engines.js 的 normalizeEngine；模型目录与联动是纯 UI 逻辑，放这里。
export const ENGINE_LABEL = { '': '跟随默认', claude: 'Claude', codex: 'Codex', deepseek: 'DSH', joycode: 'JoyCode', codebuddy: 'CodeBuddy' };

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
  codebuddy: [
    { value: '', label: '跟随 CodeBuddy 配置', target: '' },
    { value: 'auto', label: 'Fast (WorkBuddy)', target: 'auto' },
    { value: 'max-model', label: 'Max', target: 'max-model' },
    { value: 'hy4std', label: 'Hy4', target: 'hy4std' },
    { value: 'hy4.1-flash', label: 'Hy4.1-Flash', target: 'hy4.1-flash' },
    { value: 'hy4.1-flash-paid', label: 'Hy4.1-Flash-Paid', target: 'hy4.1-flash-paid' },
    { value: 'deepseek-v4.1-flash-sg', label: 'DeepSeek-V4.1-Flash-SG', target: 'deepseek-v4.1-flash-sg' },
    { value: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash', target: 'deepseek-v4.1-flash' },
    { value: 'kimi-k3.2-flash', label: 'Kimi-K3.2-Flash', target: 'kimi-k3.2-flash' },
    { value: 'kimi-k3.2-flash-paid', label: 'Kimi-K3.2-Flash-Paid', target: 'kimi-k3.2-flash-paid' },
    { value: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', target: 'gpt-6.3-astra' },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', target: 'gpt-6.2-astra' },
    { value: 'gpt-6-astra', label: 'GPT-6-Astra', target: 'gpt-6-astra' },
    { value: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', target: 'gpt-6.2-sol' },
    { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', target: 'gpt-6.1-sol' },
    { value: 'gpt-6-sol', label: 'GPT-6-Sol', target: 'gpt-6-sol' },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1-Terra', target: 'gpt-6.1-terra' },
    { value: 'gpt-6-luna', label: 'GPT-6-Luna', target: 'gpt-6-luna' },
    { value: 'gemini-4-carbon', label: 'Gemini-4-Carbon', target: 'gemini-4-carbon' },
    { value: 'gemini-4-neon', label: 'Gemini-4-Neon', target: 'gemini-4-neon' },
    { value: 'gemini-helium', label: 'Gemini-Helium', target: 'gemini-helium' },
    { value: 'gemini-4-hydrogen', label: 'Gemini-4-Hydrogen', target: 'gemini-4-hydrogen' },
    { value: 'gemini-4-argon', label: 'Gemini-4-Argon', target: 'gemini-4-argon' },
    { value: 'glm-5.4', label: 'GLM-5.4', target: 'glm-5.4' },
    { value: 'glm-5.3', label: 'GLM-5.3', target: 'glm-5.3' },
    { value: 'glm-5.3-flash', label: 'GLM-5.3-Flash', target: 'glm-5.3-flash' },
    { value: 'kimi-k3.1-pro', label: 'Kimi-K3.1-Pro', target: 'kimi-k3.1-pro' },
    { value: 'kimi-k3.1-pro-highspeed', label: 'Kimi-K3.1-Pro-Highspeed', target: 'kimi-k3.1-pro-highspeed' },
    { value: 'kimi-k3', label: 'Kimi-K3', target: 'kimi-k3' },
    { value: 'minimax-m4', label: 'MiniMax-M4', target: 'minimax-m4' },
    { value: 'minimax-m3.1-flash', label: 'MiniMax-M3.1-Flash', target: 'minimax-m3.1-flash' },
    { value: 'qwen4-max', label: 'Qwen4-Max', target: 'qwen4-max' },
    { value: 'step-5', label: 'Step-5', target: 'step-5' },
    { value: 'grok-4.7', label: 'Grok-4.7', target: 'grok-4.7' },
    { value: 'hy4flash-free', label: 'Hy4-Flash-Free', target: 'hy4flash-free' },
    { value: 'hy4flash', label: 'Hy4-Flash', target: 'hy4flash' },
    { value: 'default-model', label: 'Auto', target: 'default-model' },
    { value: 'fast-model', label: 'Fast', target: 'fast-model' },
    { value: 'balanced-model', label: 'Balanced', target: 'balanced-model' },
    { value: 'primary-model', label: 'Primary', target: 'primary-model' },
    { value: 'hy4-preview', label: 'Hy4 Preview', target: 'hy4-preview' },
    { value: 'hy3', label: 'Hy3', target: 'hy3' },
    { value: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', target: 'gpt-5.6-sol' },
    { value: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', target: 'gpt-5.6-terra' },
    { value: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', target: 'gpt-5.6-luna' },
    { value: 'gpt-5.5', label: 'GPT-5.5', target: 'gpt-5.5' },
    { value: 'gpt-5.4', label: 'GPT-5.4', target: 'gpt-5.4' },
    { value: 'gemini-3.8-flash', label: 'Gemini-3.8-Flash', target: 'gemini-3.8-flash' },
    { value: 'glm-5.2', label: 'GLM-5.2', target: 'glm-5.2' },
  ],
};

export const ENGINE_DEFAULT_MODEL = { claude: '', codex: '', deepseek: 'deepseek-v4-flash', joycode: '', codebuddy: '' };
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
  codebuddy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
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
  return (s === 'claude' || s === 'codex' || s === 'deepseek' || s === 'joycode' || s === 'codebuddy') ? s : 'claude';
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
  const normalizedEngine = normalizeEngine(engine);
  const models = modelsForEngine(normalizedEngine, modelCatalog);
  const hit = models.find((item) => item.value === (model || ''));
  if (hit?.target) return normalizedEngine === 'codebuddy' ? (hit.label || hit.target) : hit.target;
  if (!model && cliModel) {
    const cliHit = models.find((item) => item.value === cliModel);
    return normalizedEngine === 'codebuddy'
      ? (cliHit?.label || cliModel)
      : (cliHit?.target || cliModel);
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
