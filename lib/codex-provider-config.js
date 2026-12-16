'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildCodexProvider, codexProviderName } = require('./provider-runtime');

const MANAGED_START = '# >>> msg-agent managed model providers >>>';
const MANAGED_END = '# <<< msg-agent managed model providers <<<';
const KEYCHAIN_SERVICE = 'com.msg-agent.codex-provider';
const PROVIDER_NAME_PATTERN = /^msg_agent_[a-f0-9]{12}$/;
const SESSION_META_MAX_BYTES = 2 * 1024 * 1024;

function tomlString(value) {
  return JSON.stringify(String(value));
}

function codexHome(env = process.env, home = os.homedir()) {
  return env.CODEX_HOME || path.join(home, '.codex');
}

function readJson(filePath, fallback) {
  try {
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return value && typeof value === 'object' ? value : fallback;
  } catch (_) {
    return fallback;
  }
}

function readSessionProvider(filePath) {
  let descriptor;
  try {
    descriptor = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(SESSION_META_MAX_BYTES);
    const size = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    const newlineIndex = buffer.indexOf(0x0a, 0);
    const firstLine = buffer.subarray(0, newlineIndex >= 0 ? newlineIndex : size).toString('utf8');
    const provider = JSON.parse(firstLine)?.payload?.model_provider;
    return PROVIDER_NAME_PATTERN.test(provider) ? provider : '';
  } catch (_) {
    return '';
  } finally {
    if (descriptor != null) fs.closeSync(descriptor);
  }
}

function collectLegacyProviderNames(root) {
  const names = new Set();
  const visit = (directory) => {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const provider = readSessionProvider(target);
        if (provider) names.add(provider);
      }
    }
  };
  visit(path.join(root, 'sessions'));
  visit(path.join(root, 'archived_sessions'));
  return [...names].sort();
}

function saveKeychainToken(providerName, apiKey, run = spawnSync, service = KEYCHAIN_SERVICE) {
  if (process.platform !== 'darwin' || !apiKey) return false;
  const result = run('/usr/bin/security', [
    'add-generic-password',
    '-U',
    '-a', providerName,
    '-s', service,
    '-w', apiKey,
  ], { encoding: 'utf8', stdio: 'pipe' });
  return result.status === 0;
}

function providerToml(provider, service = KEYCHAIN_SERVICE) {
  const lines = [
    `[model_providers.${provider.name}]`,
    `name = ${tomlString(provider.label || provider.name)}`,
    `base_url = ${tomlString(provider.baseUrl)}`,
    'wire_api = "responses"',
  ];
  if (provider.auth === 'keychain') {
    lines.push(
      '',
      `[model_providers.${provider.name}.auth]`,
      'command = "/usr/bin/security"',
      `args = ["find-generic-password", "-w", "-a", ${tomlString(provider.name)}, "-s", ${tomlString(service)}]`,
    );
  } else if (provider.requiresOpenAIAuth) {
    lines.push('requires_openai_auth = true');
  }
  return lines.join('\n');
}

const MANAGED_PROVIDER_HEADER = /^\[\[?\s*model_providers\s*\.\s*"?msg_agent_[a-f0-9]{12}"?\s*(?:\.\s*"?auth"?\s*)?\]\]?$/;

// 第三方工具（如 cc-switch）重写 config.toml 时会丢掉注释标记，
// 把受管 Provider 变成普通表；若不清理，下次同步会重复定义同名表导致
// “duplicate key” 加载失败。这里清掉所有游离的 msg-agent Provider 表。
function stripManagedProviderTables(text) {
  const kept = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (/^\[\[?[^\]]+\]\]?\s*(?:#.*)?$/.test(trimmed)) {
      skipping = MANAGED_PROVIDER_HEADER.test(trimmed);
      if (skipping) {
        while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
        continue;
      }
    }
    // 标记行必须保留，否则受管区块边界丢失，后续同步会把文件尾部当成表内容吞掉。
    if (trimmed === MANAGED_START || trimmed === MANAGED_END) {
      kept.push(line);
      if (trimmed === MANAGED_END) skipping = false;
      continue;
    }
    if (!skipping) kept.push(line);
  }
  return kept.join('\n');
}

function replaceManagedBlock(configText, block) {
  const start = configText.indexOf(MANAGED_START);
  const end = configText.indexOf(MANAGED_END);
  let base = configText.trimEnd();
  if (start >= 0 && end >= start) {
    base = `${configText.slice(0, start)}${configText.slice(end + MANAGED_END.length)}`.trimEnd();
  }
  base = stripManagedProviderTables(base).trimEnd();
  return `${base}${base ? '\n\n' : ''}${MANAGED_START}\n${block}\n${MANAGED_END}\n`;
}

// codex 与 joycode-cli(codex fork)共用同一份 TOML 同步逻辑，仅 home 目录与 keychain
// service 不同：用 profile 参数化后由两边各自的 provider-config 模块绑定。
function createProviderConfigSync(profile) {
  const homeResolver = profile.home;
  const homeOption = profile.homeEnvKey === 'JOYCODE_HOME' ? 'joycodeHome' : 'codexHome';
  const keychainService = profile.keychainService;
  const logPrefix = profile.logPrefix;

  function syncProviderConfig(provider, apiKey, options = {}) {
    return syncProviderConfigInner(provider, apiKey, options, {
      homeResolver, homeOption, keychainService,
    });
  }

  function prepareProviderConfig(provider, apiKey, options = {}) {
    const synced = syncProviderConfig(provider, apiKey, options);
    const runtimeApiKey = synced.auth === 'keychain' ? '' : apiKey;
    return { synced, runtime: buildCodexProvider(provider, runtimeApiKey), logPrefix };
  }

  return { syncProviderConfig, prepareProviderConfig };
}

function syncProviderConfigInner(provider, apiKey, options, profile) {
  if (!provider?.id || !provider?.baseUrl) return { ok: false, reason: 'missing-provider' };
  const root = options[profile.homeOption] || options.codexHome || profile.homeResolver(options.env, options.home);
  const configPath = path.join(root, 'config.toml');
  const statePath = path.join(root, 'msg-agent-model-providers.json');
  fs.mkdirSync(root, { recursive: true });

  const source = provider.codexConfig || provider;
  const name = codexProviderName(source.id || provider.id);
  const persistentApiKey = source.apiKey || apiKey;
  const keychainSaved = !source.ephemeralAuth && (options.saveKeychainToken
    ? options.saveKeychainToken(name, persistentApiKey)
    : saveKeychainToken(name, persistentApiKey, options.spawnSync || spawnSync, profile.keychainService));
  const state = readJson(statePath, { providers: {} });
  if (!state.providers || typeof state.providers !== 'object') state.providers = {};
  const definition = {
    name,
    label: source.label || provider.label || name,
    baseUrl: source.baseUrl || provider.baseUrl,
    auth: keychainSaved ? 'keychain' : '',
    requiresOpenAIAuth: !keychainSaved && source.requiresOpenAIAuth === true,
  };
  state.providers[name] = definition;

  const aliases = options.includeLegacyAliases === false ? [] : collectLegacyProviderNames(root);
  for (const alias of aliases) {
    // 只为尚未登记的旧会话 Provider 补别名；已登记的 Provider 可能属于其他
    // 并发任务，不能用当前任务的钥匙串凭证覆盖它。
    if (alias === name || state.providers[alias]) continue;
    state.providers[alias] = { ...definition, name: alias };
    if (keychainSaved) {
      const saved = options.saveKeychainToken
        ? options.saveKeychainToken(alias, persistentApiKey)
        : saveKeychainToken(alias, persistentApiKey, options.spawnSync || spawnSync, profile.keychainService);
      if (saved) state.providers[alias].auth = 'keychain';
    }
  }

  const providers = Object.values(state.providers)
    .filter((item) => PROVIDER_NAME_PATTERN.test(item?.name) && item.baseUrl)
    .sort((left, right) => left.name.localeCompare(right.name));
  fs.writeFileSync(statePath, `${JSON.stringify({ providers: Object.fromEntries(providers.map((item) => [item.name, item])) }, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(statePath, 0o600); } catch (_) {}

  const current = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const managed = providers.map((item) => providerToml(item, profile.keychainService)).join('\n\n');
  fs.writeFileSync(configPath, replaceManagedBlock(current, managed));
  return { ok: true, name, aliases, auth: definition.auth };
}

const codexSync = createProviderConfigSync({
  home: codexHome,
  homeEnvKey: 'CODEX_HOME',
  keychainService: KEYCHAIN_SERVICE,
  logPrefix: 'codex-provider',
});
const syncCodexProviderConfig = codexSync.syncProviderConfig;
const prepareCodexProviderConfig = codexSync.prepareProviderConfig;

module.exports = {
  KEYCHAIN_SERVICE,
  MANAGED_END,
  MANAGED_START,
  collectLegacyProviderNames,
  createProviderConfigSync,
  prepareCodexProviderConfig,
  replaceManagedBlock,
  stripManagedProviderTables,
  syncCodexProviderConfig,
};
