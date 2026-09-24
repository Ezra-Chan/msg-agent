'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('更新检查按四小时和当前版本生成缓存周期', async () => {
  const { UPDATE_CHECK_INTERVAL_MS, updateCheckPeriodKey } = await import('../app/renderer/src/utils/dailyUpdate.mjs');

  assert.equal(UPDATE_CHECK_INTERVAL_MS, 15 * 60 * 1000);
  assert.equal(updateCheckPeriodKey(new Date('2026-09-09T01:00:00'), '1.1.6'), '2026-9-9-0-1.1.6');
  assert.equal(updateCheckPeriodKey(new Date('2026-09-09T05:00:00'), '1.1.6'), '2026-9-9-1-1.1.6');
  assert.equal(updateCheckPeriodKey(new Date('2026-09-09T05:00:00'), '1.1.7'), '2026-9-9-1-1.1.7');
});

test('更新检查失败不会缓存整天且发现版本会主动提示', () => {
  const fs = require('fs');
  const source = fs.readFileSync('app/renderer/src/components/Header.jsx', 'utf8');
  const settings = fs.readFileSync('app/renderer/src/components/Settings.jsx', 'utf8');
  const updater = fs.readFileSync('lib/updater.js', 'utf8');

  assert.match(source, /const buildIdentity = \[env\?\.version, env\?\.commit\]\.filter\(Boolean\)\.join\('@'\)/);
  assert.match(source, /info\?\.sourceOk === false\) localStorage\.removeItem\(UPDATE_CHECK_CACHE_KEY\)/);
  assert.match(settings, /res && res\.ok[\s\S]*?localStorage\.removeItem\(UPDATE_CHECK_CACHE_KEY\)/);
  assert.match(source, /window\.setInterval\(checkDailyUpdate, UPDATE_CHECK_INTERVAL_MS\)/);
  assert.match(source, /const versionLabel = available\.latestVersion \|\|/);
  assert.match(source, /message\.info\(`发现新版本 \$\{versionLabel\}/);
  assert.match(updater, /git', \['show', 'origin\/main:package\.json'\]/);
});
