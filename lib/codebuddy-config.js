'use strict';

// CodeBuddy 引擎可选模型：合并展示 WorkBuddy 当前模型与 CodeBuddy 独有模型。
// 模型 ID 直接传给 --model，显示名只用于界面；重复 ID 只保留一次。
const CODEBUDDY_MODELS = Object.freeze([
  // WorkBuddy
  { model: 'auto', label: 'Fast (WorkBuddy)' },
  { model: 'max-model', label: 'Max' },
  { model: 'hy4std', label: 'Hy4' },
  { model: 'hy4.1-flash', label: 'Hy4.1-Flash' },
  { model: 'hy4.1-flash-paid', label: 'Hy4.1-Flash-Paid' },
  { model: 'deepseek-v4.1-flash-sg', label: 'DeepSeek-V4.1-Flash-SG' },
  { model: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash' },
  { model: 'kimi-k3.2-flash', label: 'Kimi-K3.2-Flash' },
  { model: 'kimi-k3.2-flash-paid', label: 'Kimi-K3.2-Flash-Paid' },
  { model: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
  { model: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
  { model: 'gpt-6-astra', label: 'GPT-6-Astra' },
  { model: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
  { model: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
  { model: 'gpt-6-sol', label: 'GPT-6-Sol' },
  { model: 'gpt-6.1-terra', label: 'GPT-6.1-Terra' },
  { model: 'gpt-6-luna', label: 'GPT-6-Luna' },
  { model: 'gemini-4-carbon', label: 'Gemini-4-Carbon' },
  { model: 'gemini-4-neon', label: 'Gemini-4-Neon' },
  { model: 'gemini-helium', label: 'Gemini-Helium' },
  { model: 'gemini-4-hydrogen', label: 'Gemini-4-Hydrogen' },
  { model: 'gemini-4-argon', label: 'Gemini-4-Argon' },
  { model: 'glm-5.4', label: 'GLM-5.4' },
  { model: 'glm-5.3', label: 'GLM-5.3' },
  { model: 'glm-5.3-flash', label: 'GLM-5.3-Flash' },
  { model: 'kimi-k3.1-pro', label: 'Kimi-K3.1-Pro' },
  { model: 'kimi-k3.1-pro-highspeed', label: 'Kimi-K3.1-Pro-Highspeed' },
  { model: 'kimi-k3', label: 'Kimi-K3' },
  { model: 'minimax-m4', label: 'MiniMax-M4' },
  { model: 'minimax-m3.1-flash', label: 'MiniMax-M3.1-Flash' },
  { model: 'qwen4-max', label: 'Qwen4-Max' },
  { model: 'step-5', label: 'Step-5' },
  { model: 'grok-4.7', label: 'Grok-4.7' },
  { model: 'hy4flash-free', label: 'Hy4-Flash-Free' },
  { model: 'hy4flash', label: 'Hy4-Flash' },

  // CodeBuddy 独有模型
  { model: 'default-model', label: 'Auto' },
  { model: 'fast-model', label: 'Fast' },
  { model: 'balanced-model', label: 'Balanced' },
  { model: 'primary-model', label: 'Primary' },
  { model: 'hy4-preview', label: 'Hy4 Preview' },
  { model: 'hy3', label: 'Hy3' },
  { model: 'gpt-5.6-sol', label: 'GPT-5.6-Sol' },
  { model: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
  { model: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' },
  { model: 'gpt-5.5', label: 'GPT-5.5' },
  { model: 'gpt-5.4', label: 'GPT-5.4' },
  { model: 'gemini-3.8-flash', label: 'Gemini-3.8-Flash' },
  { model: 'glm-5.2', label: 'GLM-5.2' },
]);

function codebuddyModelCatalog() {
  return [
    { value: '', label: '跟随 CodeBuddy 配置', target: '' },
    ...CODEBUDDY_MODELS.map((model) => ({
      value: model.model,
      label: model.label,
      target: model.model,
      source: 'codebuddy-official',
    })),
  ];
}

module.exports = { CODEBUDDY_MODELS, codebuddyModelCatalog };
