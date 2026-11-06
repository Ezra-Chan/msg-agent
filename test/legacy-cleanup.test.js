'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  runRemovedPluginCleanup,
  stripRemovedConfigKeys,
  removeWhisperModels,
  LEGACY_DATA_FILES,
  CLEANUP_VERSION,
  MARKER_FILE,
} = require('../lib/legacy-cleanup');

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-legacy-cleanup-'));
  const data = path.join(root, 'data');
  const tmp = path.join(root, 'tmp');
  const models = path.join(root, 'cache', 'whisper');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.mkdirSync(models, { recursive: true });
  return {
    root,
    data,
    tmp,
    models,
    configFile: path.join(data, 'config.json'),
    markerFile: path.join(data, MARKER_FILE),
  };
}

function cleanup(dirs) {
  return runRemovedPluginCleanup({
    dataDirs: [dirs.data],
    tmpDir: dirs.tmp,
    configFile: dirs.configFile,
    markerFile: dirs.markerFile,
    whisperModelDir: dirs.models,
  });
}

test('升级后清掉邮件/语音插件的配置键、数据文件、录音临时文件和语音模型', () => {
  const dirs = workspace();
  fs.writeFileSync(dirs.configFile, JSON.stringify({
    notify: true,
    mailBridge: { mode: 'auto', whitelist: ['a@jd.com'], secret: '#agent' },
    voice: { enabled: true, model: 'small' },
    shortcuts: { search: 'CommandOrControl+F' },
  }, null, 2));
  for (const name of LEGACY_DATA_FILES) fs.writeFileSync(path.join(dirs.data, name), '{}');
  fs.writeFileSync(path.join(dirs.data, 'projects.json'), '[]');
  for (const name of ['msgagent-rec-1700000000000.wav', 'msgagent-rec-1700000000000.out.json', 'keep.txt']) {
    fs.writeFileSync(path.join(dirs.tmp, name), 'x');
  }
  for (const name of ['ggml-small.bin', 'ggml-large-v3.bin.downloading', 'notes.txt']) {
    fs.writeFileSync(path.join(dirs.models, name), 'model');
  }

  const result = cleanup(dirs);

  assert.equal(result.ran, true);
  assert.ok(result.removed.includes(dirs.configFile));
  const saved = JSON.parse(fs.readFileSync(dirs.configFile, 'utf8'));
  assert.equal(saved.mailBridge, undefined);
  assert.equal(saved.voice, undefined);
  assert.equal(saved.notify, true);
  assert.deepEqual(saved.shortcuts, { search: 'CommandOrControl+F' });
  for (const name of LEGACY_DATA_FILES) assert.equal(fs.existsSync(path.join(dirs.data, name)), false);
  assert.equal(fs.existsSync(path.join(dirs.data, 'projects.json')), true);
  assert.equal(fs.existsSync(path.join(dirs.tmp, 'msgagent-rec-1700000000000.wav')), false);
  assert.equal(fs.existsSync(path.join(dirs.tmp, 'msgagent-rec-1700000000000.out.json')), false);
  assert.equal(fs.existsSync(path.join(dirs.tmp, 'keep.txt')), true);
  // 模型删掉，目录里其它文件保留，目录也因此保留（whisper-cli 命令由 brew 管，不在这清理）
  assert.equal(fs.existsSync(path.join(dirs.models, 'ggml-small.bin')), false);
  assert.equal(fs.existsSync(path.join(dirs.models, 'ggml-large-v3.bin.downloading')), false);
  assert.equal(fs.existsSync(path.join(dirs.models, 'notes.txt')), true);
  assert.equal(fs.existsSync(dirs.models), true);
  assert.equal(fs.existsSync(dirs.markerFile), true);
});

test('模型目录清空后连目录一起去掉', () => {
  const dirs = workspace();
  fs.writeFileSync(path.join(dirs.models, 'ggml-base.bin'), 'model');
  const removed = removeWhisperModels(dirs.models);
  assert.deepEqual(removed, [path.join(dirs.models, 'ggml-base.bin')]);
  assert.equal(fs.existsSync(dirs.models), false);
  assert.deepEqual(removeWhisperModels(dirs.models), []);
});

test('清理只执行一次：有标记后不再动文件', () => {
  const dirs = workspace();
  const first = cleanup(dirs);
  assert.equal(first.ran, true);
  fs.writeFileSync(path.join(dirs.data, 'mail-threads.json'), '{"lastConvId":"c1"}');
  fs.writeFileSync(path.join(dirs.models, 'ggml-small.bin'), 'model');
  const again = cleanup(dirs);
  assert.equal(again.ran, false);
  assert.deepEqual(again.removed, []);
  assert.equal(fs.existsSync(path.join(dirs.data, 'mail-threads.json')), true);
  assert.equal(fs.existsSync(path.join(dirs.models, 'ggml-small.bin')), true);
});

test('旧版本标记会补跑一次，补齐新加的清理项', () => {
  const dirs = workspace();
  fs.writeFileSync(dirs.markerFile, JSON.stringify({ version: CLEANUP_VERSION - 1, at: 1 }));
  fs.writeFileSync(path.join(dirs.models, 'ggml-small.bin'), 'model');
  const result = cleanup(dirs);
  assert.equal(result.ran, true);
  assert.equal(fs.existsSync(path.join(dirs.models, 'ggml-small.bin')), false);
  const marker = JSON.parse(fs.readFileSync(dirs.markerFile, 'utf8'));
  assert.equal(marker.version, CLEANUP_VERSION);
  assert.equal(cleanup(dirs).ran, false);
});

test('配置对象里摘掉已删除插件的键，返回是否发生变化', () => {
  const config = { notify: true, mailBridge: { mode: 'off' }, voice: { enabled: false } };
  assert.equal(stripRemovedConfigKeys(config), true);
  assert.deepEqual(config, { notify: true });
  assert.equal(stripRemovedConfigKeys(config), false);
});

test('读配置时不再返回邮件/语音插件配置，启动时接入一次性清理', () => {
  const config = fs.readFileSync('app/config.js', 'utf8');
  const main = fs.readFileSync('app/main.js', 'utf8');
  assert.match(config, /stripRemovedConfigKeys\(cfg\)/);
  assert.match(config, /stripRemovedConfigKeys\(merged\)/);
  assert.match(main, /runRemovedPluginCleanup\(\{/);
  assert.match(main, /markerFile: path\.join\(DATA_DIR, '\.removed-plugins-cleanup'\)/);
});
