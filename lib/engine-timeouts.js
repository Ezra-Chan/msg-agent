'use strict';

const ENGINE_DEFAULT_TIMEOUT_MS = Object.freeze({
  CLAUDE: 10 * 60 * 1000,
  CODEX: 10 * 60 * 1000,
  DEEPSEEK: 60 * 60 * 1000,
  JOYCODE: 10 * 60 * 1000,
  CODEBUDDY: 10 * 60 * 1000,
});

module.exports = { ENGINE_DEFAULT_TIMEOUT_MS };
