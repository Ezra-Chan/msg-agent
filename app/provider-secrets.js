'use strict';

const fs = require('fs');
const { dataPath } = require('../lib/paths');

const SECRETS_PATH = dataPath('provider-secrets.json');

function readSecrets() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SECRETS_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeSecrets(secrets) {
  fs.writeFileSync(SECRETS_PATH, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(SECRETS_PATH, 0o600); } catch (_) {}
}

function ensureEncryption(safeStorage) {
  if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
    throw new Error('当前系统无法使用安全存储，请先配置系统钥匙串');
  }
}

function setProviderApiKey(providerId, apiKey, safeStorage) {
  ensureEncryption(safeStorage);
  const id = String(providerId || '').trim();
  if (!id) throw new Error('Provider ID 不能为空');
  const secrets = readSecrets();
  const value = String(apiKey || '').trim();
  if (value) secrets[id] = safeStorage.encryptString(value).toString('base64');
  else delete secrets[id];
  writeSecrets(secrets);
  return { ok: true, configured: !!value };
}

function getProviderApiKey(providerId, safeStorage) {
  const encrypted = readSecrets()[String(providerId || '').trim()];
  if (!encrypted) return '';
  ensureEncryption(safeStorage);
  return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
}

function getProviderSecretStatus(providerIds) {
  const secrets = readSecrets();
  return Object.fromEntries((providerIds || []).map((id) => [id, !!secrets[id]]));
}

module.exports = {
  SECRETS_PATH,
  setProviderApiKey,
  getProviderApiKey,
  getProviderSecretStatus,
};
