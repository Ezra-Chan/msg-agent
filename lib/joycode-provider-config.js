'use strict';

const os = require('os');
const path = require('path');
const { createProviderConfigSync } = require('./codex-provider-config');

// joycode-cli 是 codex fork，配置文件同为 TOML，但 home 目录是 ~/.joycode，
// 环境变量覆盖用 JOYCODE_HOME。keychain 账户独立，避免与 codex 互相覆盖。
function joycodeHome(env = process.env) {
  return env.JOYCODE_HOME || path.join(os.homedir(), '.joycode');
}

const { syncProviderConfig, prepareProviderConfig } = createProviderConfigSync({
  home: joycodeHome,
  homeEnvKey: 'JOYCODE_HOME',
  keychainService: 'com.msg-agent.joycode-provider',
  logPrefix: 'joycode-provider',
});

module.exports = {
  joycodeHome,
  syncJoycodeProviderConfig: syncProviderConfig,
  prepareJoycodeProviderConfig: prepareProviderConfig,
};
