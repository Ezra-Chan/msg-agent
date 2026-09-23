'use strict';

const profile = require('./product-profile.json');

const JOYCODE_INTEL_MAC_DISABLED_REASON = 'JoyCode 暂不支持 Intel Mac';

function isEngineAvailable(capabilities, engine) {
  if (engine !== 'joycode') return true;
  return !(capabilities?.edition === 'public'
    && capabilities?.platform === 'darwin'
    && capabilities?.arch === 'x64');
}

function engineAvailabilityError(capabilities, engine) {
  return isEngineAvailable(capabilities, engine) ? null : JOYCODE_INTEL_MAC_DISABLED_REASON;
}

function createCapabilities({
  isPackaged = false,
  platform = process.platform,
  arch = process.arch,
  runningUnderARM64Translation = false,
} = {}) {
  const ownerDevelopment = !isPackaged && process.env.MSG_AGENT_SELF_DEV === '1';
  const edition = ownerDevelopment ? 'owner' : (profile.edition || 'public');
  const nativeArch = platform === 'darwin' && runningUnderARM64Translation ? 'arm64' : arch;
  const base = { edition, platform, arch: nativeArch };
  return Object.freeze({
    ...base,
    selfDev: edition === 'owner' && (profile.selfDev === true || ownerDevelopment),
    engines: Object.freeze({
      joycode: isEngineAvailable(base, 'joycode'),
    }),
    plugins: Object.freeze({
      mailBridge: true,
      voice: platform === 'darwin',
    }),
  });
}

module.exports = { createCapabilities, engineAvailabilityError, isEngineAvailable, JOYCODE_INTEL_MAC_DISABLED_REASON };
