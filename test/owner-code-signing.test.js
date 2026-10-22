'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_IDENTITY_NAME,
  PUBLIC_IDENTITY_ENV_NAME,
  ensurePublicCodeSigningIdentity,
  findIdentity,
  parseCodeSigningIdentities,
  validatePinnedIdentity,
} = require('../scripts/owner-code-signing');

const FIXED_HASH = '0123456789ABCDEF0123456789ABCDEF01234567';
const fixedIdentity = { hash: FIXED_HASH, name: DEFAULT_IDENTITY_NAME };

test('解析 macOS 有效代码签名身份', () => {
  const identities = parseCodeSigningIdentities(`
  1) 0123456789abcdef0123456789abcdef01234567 "${DEFAULT_IDENTITY_NAME}"
  2) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "Another Identity"
     2 valid identities found
  `);

  assert.deepEqual(identities, [
    {
      hash: '0123456789ABCDEF0123456789ABCDEF01234567',
      name: DEFAULT_IDENTITY_NAME,
    },
    {
      hash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
      name: 'Another Identity',
    },
  ]);
});

test('固定签名身份可按名称或哈希复用', () => {
  const identities = [fixedIdentity];

  assert.equal(findIdentity(identities, DEFAULT_IDENTITY_NAME), identities[0]);
  assert.equal(findIdentity(identities, identities[0].hash.toLowerCase()), identities[0]);
  assert.equal(findIdentity(identities, 'Missing Identity'), null);
});

test('公开版 pin 只接受证书 SHA-1，拒绝证书名称', () => {
  assert.equal(validatePinnedIdentity(` ${FIXED_HASH.toLowerCase()} `), FIXED_HASH);
  assert.equal(validatePinnedIdentity(''), '');
  assert.throws(
    () => validatePinnedIdentity(DEFAULT_IDENTITY_NAME),
    new RegExp(PUBLIC_IDENTITY_ENV_NAME),
  );
});

test('公开版按 pin 找到证书后才出包', () => {
  const resolved = ensurePublicCodeSigningIdentity({
    identity: FIXED_HASH,
    readIdentities: () => [fixedIdentity],
  });

  assert.equal(resolved, FIXED_HASH);
});

test('公开版 pin 与本机证书不一致时拒绝出包', () => {
  assert.throws(
    () => ensurePublicCodeSigningIdentity({
      identity: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
      readIdentities: () => [fixedIdentity],
    }),
    /找不到/,
  );
});

test('公开发行版缺少 pin 时拒绝退回 adhoc 签名', () => {
  assert.throws(
    () => ensurePublicCodeSigningIdentity({
      identity: '',
      requirePin: true,
      readIdentities: () => [fixedIdentity],
    }),
    new RegExp(`${FIXED_HASH} npm run release:build`),
  );
});

test('公开版找不到固定证书时拒绝退回 adhoc 签名', () => {
  assert.throws(
    () => ensurePublicCodeSigningIdentity({ identity: '', readIdentities: () => [] }),
    /拒绝退回 adhoc/,
  );
});

test('打包脚本对公开版也用固定证书并先签原生 helper', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'build-distribution.js'),
    'utf8',
  );

  assert.doesNotMatch(source, /: '-'/);
  assert.match(source, /ensurePublicCodeSigningIdentity\(\{/);
  assert.match(source, /requirePin: releaseBuild/);
  assert.match(source, /signBundledHelpers\(appPath, signingIdentity\)/);
  assert.match(source, /'--sign', signingIdentity/);
});
