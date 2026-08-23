'use strict';

const HEADROOM_MODE = Object.freeze({
  CACHE: 'cache',
  TOKEN: 'token',
});

const DEFAULT_HEADROOM_CONFIG = Object.freeze({
  enabled: false,
  port: 8787,
  mode: HEADROOM_MODE.TOKEN,
  targetRatio: null,
  hfEndpoint: '',
});

function normalizeHeadroomConfig(value) {
  const input = value && typeof value === 'object' ? value : {};
  const port = Number.parseInt(input.port, 10);
  const ratio = input.targetRatio === '' || input.targetRatio == null
    ? null
    : Number(input.targetRatio);
  return {
    enabled: input.enabled === true,
    port: Number.isInteger(port) && port >= 1024 && port <= 65535
      ? port
      : DEFAULT_HEADROOM_CONFIG.port,
    mode: Object.values(HEADROOM_MODE).includes(input.mode)
      ? input.mode
      : DEFAULT_HEADROOM_CONFIG.mode,
    targetRatio: Number.isFinite(ratio) && ratio >= 0.1 && ratio <= 1 ? ratio : null,
    hfEndpoint: typeof input.hfEndpoint === 'string' ? input.hfEndpoint.trim() : '',
  };
}

module.exports = { DEFAULT_HEADROOM_CONFIG, HEADROOM_MODE, normalizeHeadroomConfig };
