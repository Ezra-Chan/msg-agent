'use strict';

// CodeBuddy CLI 内置模型。模型 ID 直接传给 --model，显示名只用于界面。
const CODEBUDDY_MODELS = Object.freeze([
  { model: 'default-model', label: 'Auto' },
  { model: 'fast-model', label: 'Fast' },
  { model: 'balanced-model', label: 'Balanced' },
  { model: 'primary-model', label: 'Primary' },
  { model: 'hy4-preview', label: 'Hy4 Preview' },
  { model: 'hy3', label: 'Hy3' },
  { model: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash' },
  { model: 'deepseek-v4.1-flash-sg', label: 'DeepSeek-V4.1-Flash-SG' },
  { model: 'gpt-6-astra', label: 'GPT-6-Astra' },
  { model: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
  { model: 'gpt-6-sol', label: 'GPT-6-Sol' },
  { model: 'gpt-6-luna', label: 'GPT-6-Luna' },
  { model: 'gpt-5.6-sol', label: 'GPT-5.6-Sol' },
  { model: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
  { model: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' },
  { model: 'gpt-5.5', label: 'GPT-5.5' },
  { model: 'gpt-5.4', label: 'GPT-5.4' },
  { model: 'grok-4.7', label: 'Grok-4.7' },
  { model: 'gemini-3.8-flash', label: 'Gemini-3.8-Flash' },
  { model: 'glm-5.3-flash', label: 'GLM-5.3-Flash' },
  { model: 'glm-5.3', label: 'GLM-5.3' },
  { model: 'glm-5.2', label: 'GLM-5.2' },
  { model: 'minimax-m3.1-flash', label: 'MiniMax-M3.1-Flash' },
  { model: 'kimi-k3.1-pro', label: 'Kimi-K3.1-Pro' },
  { model: 'kimi-k3.1-pro-highspeed', label: 'Kimi-K3.1-Pro-Highspeed' },
  { model: 'kimi-k3', label: 'Kimi-K3' },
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
