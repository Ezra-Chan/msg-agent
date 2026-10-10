'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { CACHE_CATEGORY, BROWSER_CACHE_PATHS, createCacheManager, documentCacheDir, exportedPaths } = require('../lib/cache');

function fixture(context) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-cache-test-')));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'home');
  const temp = path.join(root, 'temp');
  for (const directory of [dataDir, home, temp]) fs.mkdirSync(directory);
  function write(target, content = 'cache') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  }
  return { root, dataDir, home, temp, write, manager: (options = {}) => createCacheManager({ dataDir, home, tempDirs: [temp], ...options }) };
}

test('缓存占用按类别统计，仅清理所选分类，保留会话附件与其他临时文件', async (context) => {
  const { dataDir, temp, write, manager } = fixture(context);
  const doc = write(path.join(documentCacheDir(dataDir), 'page.md'), 'document');
  const screenshot = write(path.join(temp, 'msg-agent-browser-screenshots', 'shot.png'));
  const log = write(path.join(dataDir, 'logs', 'audit.jsonl'), 'log');
  const output = write(path.join(dataDir, 'outputs', 'old.html'));
  const protectedFiles = [
    write(path.join(dataDir, 'conversations', 'conversation.json'), '{}'),
    write(path.join(dataDir, 'attachments', 'image.png')),
    write(path.join(dataDir, 'config.json')),
    write(path.join(dataDir, 'jd-auth.json')),
    write(path.join(dataDir, 'task-board', 'tasks.json')),
    write(path.join(temp, 'other-app.md')),
  ];
  const cache = manager();
  const before = await cache.scan();
  assert.equal(before.totalBytes, 21);
  assert.equal(before.categories.find((item) => item.id === CACHE_CATEGORY.DOCUMENTS).bytes, 8);
  const result = await cache.clear([CACHE_CATEGORY.DOCUMENTS, CACHE_CATEGORY.LOGS]);
  assert.equal(result.ok, true);
  assert.equal(result.releasedBytes, 11);
  assert.ok(!fs.existsSync(doc));
  assert.ok(!fs.existsSync(log));
  for (const target of [screenshot, output, ...protectedFiles]) assert.ok(fs.existsSync(target));
  assert.equal((await cache.scan()).totalBytes, 10);
});

test('未知分类与任务运行期间拒绝清理', async (context) => {
  const { dataDir, write, manager } = fixture(context);
  const log = write(path.join(dataDir, 'logs', 'run.log'));
  const cache = manager({ isBusy: () => true });
  assert.equal((await cache.scan()).busy, true);
  await assert.rejects(cache.clear(['../conversations']), /有效/);
  await assert.rejects(cache.clear([]), /有效/);
  await assert.rejects(cache.clear([CACHE_CATEGORY.LOGS]), /正在运行/);
  assert.ok(fs.existsSync(log));
});

test('不跟随缓存目录或内部文件的符号链接', async (context) => {
  const { root, dataDir, write, manager } = fixture(context);
  const outside = write(path.join(root, 'outside', 'secret.md'));
  fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  fs.symlinkSync(path.dirname(outside), path.join(dataDir, 'cache', 'joyspace'), 'dir');
  const log = write(path.join(dataDir, 'logs', 'run.log'));
  fs.symlinkSync(outside, path.join(dataDir, 'logs', 'external.md'));
  const cache = manager();
  assert.equal((await cache.scan()).totalBytes, 5);
  await cache.clear([CACHE_CATEGORY.DOCUMENTS, CACHE_CATEGORY.LOGS]);
  assert.ok(fs.existsSync(outside));
  assert.ok(!fs.existsSync(log));
});

test('历史文档仅取本产品关联会话中的实际导出调用，不取提示词或第三方会话', async (context) => {
  const { dataDir, home, temp, write, manager } = fixture(context);
  const owned = write(path.join(temp, 'owned.md'));
  const unrelated = write(path.join(temp, 'unrelated.md'));
  const userPrompt = write(path.join(temp, 'prompt.md'));
  write(path.join(dataDir, 'conversations', 'conversation.json'), JSON.stringify({ projectSessions: { project: { sessionId: 'session-owned' } } }));
  const call = (target) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', arguments: JSON.stringify({ cmd: `o2 launch webcli joyspace export abcdefgh1234 --output "${target}"` }) } });
  write(path.join(home, '.codex', 'sessions', '2026', 'rollout-session-owned.jsonl'), [
    call(owned),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: `webcli joyspace export abcdefgh1234 --output ${userPrompt}` } }),
  ].join('\n'));
  write(path.join(home, '.codex', 'sessions', 'rollout-unrelated.jsonl'), call(unrelated));
  const cache = manager();
  const category = (await cache.scan()).categories.find((item) => item.id === CACHE_CATEGORY.DOCUMENTS);
  assert.equal(category.count, 1);
  assert.ok(category.paths.includes(owned));
  await cache.clear([CACHE_CATEGORY.DOCUMENTS]);
  assert.ok(!fs.existsSync(owned));
  assert.ok(fs.existsSync(unrelated));
  assert.ok(fs.existsSync(userPrompt));
});

test('历史 /tmp 别名规范化且不清理别名中指向外部的链接', async (context) => {
  const { root, dataDir, temp, write, manager } = fixture(context);
  const alias = path.join(root, 'temp-alias');
  fs.symlinkSync(temp, alias, 'dir');
  const doc = write(path.join(temp, 'owned.md'));
  const outside = write(path.join(root, 'outside.md'));
  fs.symlinkSync(outside, path.join(temp, 'link.md'));
  write(path.join(dataDir, 'conversations', 'old.json'), JSON.stringify({ messages: [{ stages: [
    { stage: 'activity', detail: { label: `执行 webcli joyspace export abcdefgh --output ${alias}/owned.md` } },
    { stage: 'activity', detail: { label: `执行 webcli joyspace export abcdefgh --output ${alias}/link.md` } },
  ] }] }));
  const cache = manager({ tempDirs: [alias, temp] });
  assert.equal((await cache.scan()).totalBytes, 5);
  await cache.clear([CACHE_CATEGORY.DOCUMENTS]);
  assert.ok(!fs.existsSync(doc));
  assert.ok(fs.existsSync(outside));
});

test('浏览器缓存通过 Session API 清理，保留 Cookie 和登录存储', async (context) => {
  const { dataDir, write, manager } = fixture(context);
  const calls = [];
  const browserRoot = path.join(dataDir, 'Partitions', 'browser');
  const caches = BROWSER_CACHE_PATHS.map((name) => write(path.join(browserRoot, name, 'cache')));
  const cookie = write(path.join(browserRoot, 'Cookies'));
  const storage = write(path.join(browserRoot, 'Local Storage', 'data'));
  const browserSession = {
    getStoragePath: () => browserRoot,
    async clearCache() { calls.push('cache'); for (const target of caches) fs.unlinkSync(target); },
    async clearCodeCaches(options) { calls.push(options); },
    async clearStorageData(options) { calls.push(options); },
  };
  const cache = manager({ browserSessions: () => [browserSession] });
  const result = await cache.clear([CACHE_CATEGORY.BROWSER]);
  assert.equal(result.releasedBytes, 25);
  assert.deepEqual(calls, ['cache', {}, { storages: ['shadercache'] }]);
  assert.ok(fs.existsSync(cookie));
  assert.ok(fs.existsSync(storage));
});

test('只识别真实绝对路径的文档导出，不清理项目文件和通配符', () => {
  assert.deepEqual(exportedPaths('webcli joyspace export abcdefgh --output /tmp/doc.md', ['/tmp']), ['/tmp/doc.md']);
  assert.deepEqual(exportedPaths('webcli joyspace export abcdefgh --output /project/doc.md', ['/tmp']), []);
  assert.deepEqual(exportedPaths('webcli joyspace export abcdefgh --output /tmp/$name.md', ['/tmp']), []);
  assert.deepEqual(exportedPaths('webcli joyspace export --help', ['/tmp']), []);
});

test('所有分类清理只清除本产品识别的临时文件，不删除第三方模型', async (context) => {
  const { dataDir, home, temp, write, manager } = fixture(context);
  const owned = [
    write(path.join(documentCacheDir(dataDir), 'export.md')),
    write(path.join(temp, 'msg-agent-browser-screenshots', 'screenshot.png')),
    write(path.join(temp, 'msg-agent-clipboard', 'clipboard.png')),
    write(path.join(temp, 'msg-doc-upload', 'doc.md')),
    write(path.join(temp, 'msg-agent-update-test', 'package.zip')),
    write(path.join(temp, 'msgagent-rec-123.wav')),
    write(path.join(temp, 'msgagent-rec-123.out.json')),
    write(path.join(dataDir, 'logs', 'run.log')),
    write(path.join(dataDir, 'outputs', 'old.html')),
  ];
  const model = write(path.join(home, '.cache', 'whisper', 'ggml-small.bin'));
  const foreign = write(path.join(temp, 'other-product', 'file.md'));
  const cache = manager();
  assert.equal((await cache.clear(Object.values(CACHE_CATEGORY))).ok, true);
  for (const target of owned) assert.ok(!fs.existsSync(target));
  assert.ok(fs.existsSync(model));
  assert.ok(fs.existsSync(foreign));
  assert.equal((await cache.scan()).totalBytes, 0);
});

test('符号链接不能作为新文档缓存的输出目录', (context) => {
  const { root, dataDir } = fixture(context);
  fs.symlinkSync(root, path.join(dataDir, 'cache'), 'dir');
  assert.throws(() => documentCacheDir(dataDir), /符号链接/);
});

test('统计和清理将重叠目录规范化，避免重复统计', async (context) => {
  const { root, dataDir, write, manager } = fixture(context);
  const log = write(path.join(dataDir, 'logs', 'run.log'));
  const alias = path.join(root, 'data-alias');
  fs.symlinkSync(dataDir, alias, 'dir');
  const cache = manager({ userDataDir: alias });
  assert.equal((await cache.scan()).totalBytes, 5);
  const result = await cache.clear([CACHE_CATEGORY.LOGS]);
  assert.equal(result.releasedBytes, 5);
  assert.ok(!fs.existsSync(log));
});

test('清理遇到部分失败会报告错误，不能伪报成功', async (context) => {
  const { dataDir, write, manager } = fixture(context);
  write(path.join(dataDir, 'outputs', 'old.html'));
  const cache = manager();
  context.mock.method(fs.promises, 'unlink', async () => { throw new Error('无权限'); });
  const result = await cache.clear([CACHE_CATEGORY.LEGACY_RESULTS]);
  assert.equal(result.ok, false);
  assert.equal(result.releasedBytes, 0);
  assert.match(result.errors.join(' '), /无权限/);
});
