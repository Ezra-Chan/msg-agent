'use strict';

const crypto = require('crypto');

function tomlString(value) {
  return JSON.stringify(String(value));
}

function codexProviderName(providerId) {
  const suffix = crypto.createHash('sha1').update(String(providerId)).digest('hex').slice(0, 12);
  return `msg_agent_${suffix}`;
}

function providerApiKeyEnv(providerId) {
  const suffix = crypto.createHash('sha1').update(String(providerId)).digest('hex').slice(0, 12).toUpperCase();
  return `MSG_AGENT_PROVIDER_KEY_${suffix}`;
}

function buildCodexProvider(provider, apiKey) {
  if (!provider) return { args: [], env: {}, name: null };
  const name = codexProviderName(provider.id);
  const envKey = providerApiKeyEnv(provider.id);
  const args = [
    '-c', `model_provider=${tomlString(name)}`,
    '-c', `model_providers.${name}.name=${tomlString(provider.label || provider.id)}`,
    '-c', `model_providers.${name}.base_url=${tomlString(provider.baseUrl)}`,
    '-c', `model_providers.${name}.wire_api="responses"`,
  ];
  if (apiKey) args.push('-c', `model_providers.${name}.env_key=${tomlString(envKey)}`);
  if (provider.requiresOpenAIAuth) args.push('-c', `model_providers.${name}.requires_openai_auth=true`);
  return { args, env: apiKey ? { [envKey]: apiKey } : {}, name };
}

function applyClaudeProviderEnv(baseEnv, provider, apiKey) {
  if (!provider) return { ...baseEnv };
  if (provider.protocol !== 'anthropic') {
    throw new Error(`Claude 不支持 ${provider.protocol} 协议，请选择 Anthropic Messages Provider`);
  }
  return {
    ...baseEnv,
    ANTHROPIC_BASE_URL: provider.baseUrl,
    ...(apiKey ? { ANTHROPIC_AUTH_TOKEN: apiKey } : {}),
    ...(provider.enableToolSearch ? { ENABLE_TOOL_SEARCH: 'true' } : {}),
  };
}

module.exports = {
  buildCodexProvider,
  applyClaudeProviderEnv,
  codexProviderName,
};
