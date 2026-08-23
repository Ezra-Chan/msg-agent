'use strict';

function tokenCount(value) {
  return Math.max(0, Number(value) || 0);
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    input_tokens: tokenCount(usage.input_tokens),
    output_tokens: tokenCount(usage.output_tokens),
    cache_creation_input_tokens: tokenCount(usage.cache_creation_input_tokens),
    cache_read_input_tokens: tokenCount(usage.cache_read_input_tokens),
  };
}

function normalizeModelUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const camelCase = usage.inputTokens != null
    || usage.outputTokens != null
    || usage.cacheCreationInputTokens != null
    || usage.cacheReadInputTokens != null;
  if (!camelCase) return normalizeUsage(usage);
  return {
    input_tokens: tokenCount(usage.inputTokens),
    output_tokens: tokenCount(usage.outputTokens),
    cache_creation_input_tokens: tokenCount(usage.cacheCreationInputTokens),
    cache_read_input_tokens: tokenCount(usage.cacheReadInputTokens),
  };
}

function normalizeCodexUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const camelCase = usage.inputTokens != null
    || usage.cachedInputTokens != null
    || usage.cacheWriteInputTokens != null
    || usage.outputTokens != null;
  const input = tokenCount(camelCase ? usage.inputTokens : usage.input_tokens);
  const cacheRead = tokenCount(camelCase ? usage.cachedInputTokens : usage.cached_input_tokens);
  const cacheCreate = tokenCount(camelCase ? usage.cacheWriteInputTokens : usage.cache_write_input_tokens);

  return {
    input_tokens: Math.max(0, input - cacheRead - cacheCreate),
    output_tokens: tokenCount(camelCase ? usage.outputTokens : usage.output_tokens),
    cache_creation_input_tokens: cacheCreate,
    cache_read_input_tokens: cacheRead,
  };
}

function addUsage(...usages) {
  const total = {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  let found = false;

  for (const usage of usages.flat()) {
    const normalized = normalizeUsage(usage);
    if (!normalized) continue;
    found = true;
    for (const key of Object.keys(total)) total[key] += normalized[key];
  }

  return found ? total : null;
}

function usageBreakdown(usage) {
  const normalized = normalizeUsage(usage);
  if (!normalized) return null;
  return {
    input: normalized.input_tokens,
    output: normalized.output_tokens,
    cacheCreate: normalized.cache_creation_input_tokens,
    cacheRead: normalized.cache_read_input_tokens,
  };
}

function usageTotal(usage) {
  const breakdown = usageBreakdown(usage);
  if (!breakdown) return 0;
  return breakdown.input + breakdown.output + breakdown.cacheCreate + breakdown.cacheRead;
}

module.exports = {
  addUsage,
  normalizeCodexUsage,
  normalizeModelUsage,
  normalizeUsage,
  usageBreakdown,
  usageTotal,
};
