'use strict';

const profile = require('./product-profile.json');

function createCapabilities({ isPackaged = false } = {}) {
  const ownerDevelopment = !isPackaged && process.env.MSG_AGENT_SELF_DEV === '1';
  const edition = ownerDevelopment ? 'owner' : (profile.edition || 'public');
  return Object.freeze({
    edition,
    platform: process.platform,
    selfDev: edition === 'owner' && (profile.selfDev === true || ownerDevelopment),
    plugins: Object.freeze({
      mailBridge: true,
      voice: process.platform === 'darwin',
    }),
  });
}

module.exports = { createCapabilities };
