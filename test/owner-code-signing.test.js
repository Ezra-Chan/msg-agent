'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_IDENTITY_NAME,
  findIdentity,
  parseCodeSigningIdentities,
} = require('../scripts/owner-code-signing');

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
  const identities = [{
    hash: '0123456789ABCDEF0123456789ABCDEF01234567',
    name: DEFAULT_IDENTITY_NAME,
  }];

  assert.equal(findIdentity(identities, DEFAULT_IDENTITY_NAME), identities[0]);
  assert.equal(findIdentity(identities, identities[0].hash.toLowerCase()), identities[0]);
  assert.equal(findIdentity(identities, 'Missing Identity'), null);
});

test('个人版使用固定身份且公开版继续使用临时签名', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'build-distribution.js'),
    'utf8',
  );

  assert.match(source, /edition === 'owner' \? ensureOwnerCodeSigningIdentity\(\) : '-'/);
  assert.match(source, /'--sign', signingIdentity/);
});
