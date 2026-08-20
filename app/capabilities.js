'use strict';

const profile = require('./product-profile.json');

function createCapabilities({ isPackaged = false } = {}) {
  const ownerDevelopment = !isPackaged && process.env.MSG_AGENT_SELF_DEV === '1';
  return Object.freeze({
    edition: profile.edition || 'public',
    platform: process.platform,
    selfDev: profile.selfDev === true || ownerDevelopment,
    plugins: Object.freeze({
      mailBridge: true,
      voice: process.platform === 'darwin',
    }),
  });
}

module.exports = { createCapabilities };
