#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEFAULT_IDENTITY_NAME = 'msg-agent Local Development Code Signing';
const IDENTITY_ENV_NAME = 'MSG_AGENT_OWNER_SIGNING_IDENTITY';
const PUBLIC_IDENTITY_ENV_NAME = 'MSG_AGENT_PUBLIC_SIGNING_IDENTITY';
const KEYCHAIN_ENV_NAME = 'MSG_AGENT_SIGNING_KEYCHAIN';
const SHA1_PATTERN = /^[0-9A-F]{40}$/;

function defaultKeychainPath() {
  return path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
}

function resolveKeychainPath(options = {}) {
  return options.keychainPath || process.env[KEYCHAIN_ENV_NAME] || defaultKeychainPath();
}

// 公开版必须按 SHA-1 pin 住证书。证书名称在不同构建机上会重复，但证书根不同，
// 一旦用错，用户更新后 identifier 不变、证书根变了，TCC 授权会整体失效且极难排查。
function validatePinnedIdentity(value) {
  const pinned = String(value || '').trim().toUpperCase();
  if (pinned && !SHA1_PATTERN.test(pinned)) {
    throw new Error(
      `${PUBLIC_IDENTITY_ENV_NAME} 必须是证书 SHA-1（40 位十六进制），不能填证书名称`
      + '：同名证书在不同构建机上证书根不同，用户更新后辅助功能/屏幕录制授权会全部失效。',
    );
  }
  return pinned;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: options.stdio || 'pipe',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const details = String(result.stderr || '').trim();
    throw new Error(`${command} 执行失败${details ? `：${details}` : ''}`);
  }
  return String(result.stdout || '');
}

function parseCodeSigningIdentities(output) {
  return String(output || '')
    .split('\n')
    .map((line) => line.match(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/i))
    .filter(Boolean)
    .map((match) => ({ hash: match[1].toUpperCase(), name: match[2] }));
}

function findIdentity(identities, requestedIdentity) {
  const normalized = String(requestedIdentity || '').trim();
  return identities.find(({ hash, name }) => (
    hash === normalized.toUpperCase() || name === normalized
  )) || null;
}

function listCodeSigningIdentities(keychainPath) {
  return parseCodeSigningIdentities(run('security', [
    'find-identity',
    '-v',
    '-p',
    'codesigning',
    keychainPath,
  ]));
}

function createLocalIdentity(identityName, keychainPath) {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-signing-'));
  const privateKeyPath = path.join(tempDirectory, 'private-key.pem');
  const certificatePath = path.join(tempDirectory, 'certificate.pem');
  const archivePath = path.join(tempDirectory, 'identity.p12');
  const archivePassword = crypto.randomBytes(24).toString('hex');

  try {
    run('openssl', [
      'req',
      '-newkey', 'rsa:2048',
      '-x509',
      '-sha256',
      '-days', '3650',
      '-nodes',
      '-subj', `/CN=${identityName}/O=msg-agent Development`,
      '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'keyUsage=critical,digitalSignature',
      '-addext', 'extendedKeyUsage=critical,codeSigning',
      '-keyout', privateKeyPath,
      '-out', certificatePath,
    ], { stdio: 'inherit' });
    run('openssl', [
      'pkcs12',
      '-export',
      '-legacy',
      '-name', identityName,
      '-inkey', privateKeyPath,
      '-in', certificatePath,
      '-out', archivePath,
      '-passout', `pass:${archivePassword}`,
    ], { stdio: 'inherit' });
    run('security', [
      'import', archivePath,
      '-k', keychainPath,
      '-P', archivePassword,
      '-T', '/usr/bin/codesign',
      '-T', '/usr/bin/security',
    ], { stdio: 'inherit' });
    run('security', [
      'add-trusted-cert',
      '-r', 'trustRoot',
      '-p', 'codeSign',
      '-k', keychainPath,
      certificatePath,
    ], { stdio: 'inherit' });
  } finally {
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
}

function ensureOwnerCodeSigningIdentity(options = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('个人开发版固定签名仅支持 macOS');
  }

  const keychainPath = resolveKeychainPath(options);
  const configuredIdentity = String(
    options.identity || process.env[IDENTITY_ENV_NAME] || DEFAULT_IDENTITY_NAME,
  ).trim();
  let identity = findIdentity(listCodeSigningIdentities(keychainPath), configuredIdentity);

  if (!identity && process.env[IDENTITY_ENV_NAME]) {
    throw new Error(`找不到 ${IDENTITY_ENV_NAME} 指定的代码签名身份：${configuredIdentity}`);
  }

  if (!identity) {
    console.log(`首次创建个人开发版固定签名：${configuredIdentity}`);
    createLocalIdentity(configuredIdentity, keychainPath);
    console.log('首次实际签名若出现钥匙串提示，请选择“始终允许”。');
    identity = findIdentity(listCodeSigningIdentities(keychainPath), configuredIdentity);
  }

  if (!identity) {
    throw new Error(`固定签名创建后仍不可用：${configuredIdentity}`);
  }

  console.log(`个人开发版使用固定签名：${identity.name} (${identity.hash})`);
  return identity.hash;
}

function ensurePublicCodeSigningIdentity(options = {}) {
  if (process.platform !== 'darwin') {
    throw new Error('公开版固定签名仅支持 macOS');
  }

  const keychainPath = resolveKeychainPath(options);
  const pinned = validatePinnedIdentity(
    options.identity !== undefined ? options.identity : process.env[PUBLIC_IDENTITY_ENV_NAME],
  );
  const readIdentities = options.readIdentities || (() => listCodeSigningIdentities(keychainPath));
  const identity = findIdentity(readIdentities(), pinned || DEFAULT_IDENTITY_NAME);

  if (pinned && !identity) {
    throw new Error(
      `找不到 ${PUBLIC_IDENTITY_ENV_NAME} 指定的签名身份：${pinned}。`
      + '请先把证书导入构建机的钥匙串（见 docs/releasing.md），不能退回 adhoc 签名。',
    );
  }

  if (!pinned && options.requirePin) {
    const hint = identity
      ? `本机已有固定证书，请显式指定：${PUBLIC_IDENTITY_ENV_NAME}=${identity.hash} npm run release:build`
      : '本机还没有固定证书，请先执行 npm run setup:owner-signing，再设置 ' + PUBLIC_IDENTITY_ENV_NAME;
    throw new Error(
      `公开发行版必须显式指定固定签名身份，拒绝退回 adhoc 签名。${hint}。`,
    );
  }

  if (!identity) {
    throw new Error(
      '公开版构建未找到固定签名身份，拒绝退回 adhoc 签名。'
      + `请先执行 npm run setup:owner-signing，并设置 ${PUBLIC_IDENTITY_ENV_NAME}=<证书 SHA-1>。`,
    );
  }

  console.log(`公开版使用固定签名：${identity.name} (${identity.hash})`);
  return identity.hash;
}

if (require.main === module) {
  try {
    ensureOwnerCodeSigningIdentity();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_IDENTITY_NAME,
  IDENTITY_ENV_NAME,
  KEYCHAIN_ENV_NAME,
  PUBLIC_IDENTITY_ENV_NAME,
  ensureOwnerCodeSigningIdentity,
  ensurePublicCodeSigningIdentity,
  findIdentity,
  parseCodeSigningIdentities,
  validatePinnedIdentity,
};
