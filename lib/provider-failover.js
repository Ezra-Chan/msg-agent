'use strict';

const QUOTA_EXHAUSTED_MESSAGE = 'API Key请求当前模型配额已用尽';

function providerCandidates(provider, apiKey) {
  const configured = Array.isArray(provider?.failoverCandidates)
    ? provider.failoverCandidates
    : [];
  const candidates = configured.length
    ? configured
      .filter((candidate) => candidate?.baseUrl)
      .map((candidate) => ({
        provider: { ...provider, ...candidate, failoverCandidates: undefined },
        apiKey: String(candidate.apiKey || ''),
      }))
    : [{ provider, apiKey: String(apiKey || '') }];
  const cursor = Number.isInteger(provider?.failoverCursor)
    ? Math.max(0, Math.min(provider.failoverCursor, candidates.length - 1))
    : 0;
  return [...candidates.slice(cursor), ...candidates.slice(0, cursor)]
    .map((candidate, offset) => ({
      ...candidate,
      index: (cursor + offset) % candidates.length,
    }));
}

async function isQuotaExhaustedResponse(response) {
  if (!response) return false;
  const contentType = response.headers?.get?.('content-type') || '';
  if (response.ok && !contentType.includes('json')) return false;
  try {
    return (await response.clone().text()).includes(QUOTA_EXHAUSTED_MESSAGE);
  } catch (_) {
    return false;
  }
}

async function fetchWithProviderFailover(provider, apiKey, request) {
  const candidates = providerCandidates(provider, apiKey);
  let response = null;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    response = await request(candidate.provider, candidate.apiKey);
    const canSwitch = provider?.autoFailover !== false && index < candidates.length - 1;
    if (!await isQuotaExhaustedResponse(response)) {
      provider.failoverCursor = candidate.index;
      return response;
    }
    if (!canSwitch) return response;
    provider.failoverCursor = candidates[index + 1].index;
  }
  return response;
}

module.exports = {
  QUOTA_EXHAUSTED_MESSAGE,
  fetchWithProviderFailover,
  isQuotaExhaustedResponse,
  providerCandidates,
};
