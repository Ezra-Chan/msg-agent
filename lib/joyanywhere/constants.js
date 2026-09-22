'use strict';

const JOYANYWHERE_STATUS = Object.freeze({
  DISABLED: 'disabled',
  MISSING_RUNTIME: 'missing_runtime',
  MISSING_CONFIG: 'missing_config',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  OFFLINE: 'offline',
  ERROR: 'error',
});

const DELIVERY_STATUS = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  RETRY_WAIT: 'retry_wait',
  COMPLETED: 'completed',
  RECOVERY_REQUIRED: 'recovery_required',
  REJECTED: 'rejected',
});

const ACK_STATUS = Object.freeze({
  ACCEPTED: 'accepted',
  DUPLICATE: 'duplicate',
  REJECTED: 'rejected',
});

const DELIVERY_RECOVERY_ACTION = Object.freeze({
  REPLAY: 'replay',
  RESUME: 'resume',
  COMPLETE: 'complete',
  MANUAL: 'manual',
});

const PACKAGE_KIND = Object.freeze({
  CLAUDE: 'claude',
  CODEX: 'codex',
  JOYCODE: 'joycode',
});

const PACKAGE_DEFINITIONS = Object.freeze({
  [PACKAGE_KIND.CLAUDE]: Object.freeze({
    name: '@jd/joyanywhere-hook',
    version: '0.1.4',
    command: 'joyanywhere',
    requiredExports: Object.freeze(['sessionStart', 'reportMessage', 'pullMessages', 'ackMessage', 'sessionEnd', 'DEVICE_ID']),
  }),
  [PACKAGE_KIND.CODEX]: Object.freeze({
    name: '@jd/joyanywhere-hook-codex',
    version: '0.2.0',
    command: 'joyanywhere-cd',
    requiredExports: Object.freeze(['sessionStart', 'reportMessage', 'sessionEnd', 'DEVICE_ID']),
  }),
  [PACKAGE_KIND.JOYCODE]: Object.freeze({
    name: '@jd/joyanywhere-hook-joycode',
    version: '0.1.1',
    command: 'joyanywhere-jc',
    requiredExports: Object.freeze([]),
  }),
});

const DEFAULT_JOYANYWHERE_CONFIG = Object.freeze({
  enabled: false,
  connectionMode: 'websocket',
  pollIntervalMs: 2000,
  permissionPolicy: 'inherit',
  reportProgress: true,
});

module.exports = {
  ACK_STATUS,
  DEFAULT_JOYANYWHERE_CONFIG,
  DELIVERY_RECOVERY_ACTION,
  DELIVERY_STATUS,
  JOYANYWHERE_STATUS,
  PACKAGE_DEFINITIONS,
  PACKAGE_KIND,
};
