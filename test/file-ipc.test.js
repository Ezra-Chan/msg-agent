const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { discardClipboardTemp } = require('../app/file-ipc');

test('发送附件后只清理剪贴板临时文件', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-file-ipc-'));
  const clipboardDir = path.join(tempDir, 'msg-agent-clipboard');
  const clipboardFile = path.join(clipboardDir, 'capture.png');
  const externalFile = path.join(tempDir, 'keep.png');
  fs.mkdirSync(clipboardDir, { recursive: true });
  fs.writeFileSync(clipboardFile, 'clipboard');
  fs.writeFileSync(externalFile, 'external');

  const app = { getPath: (name) => {
    assert.equal(name, 'temp');
    return tempDir;
  } };

  assert.equal(discardClipboardTemp(app, clipboardFile), true);
  assert.equal(fs.existsSync(clipboardFile), false);
  assert.equal(discardClipboardTemp(app, externalFile), false);
  assert.equal(fs.existsSync(externalFile), true);

  fs.rmSync(tempDir, { recursive: true, force: true });
});
