const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { discardClipboardTemp, registerFileIpc } = require('../app/file-ipc');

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

test('选择单个文件返回路径，取消时返回 null', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (name, handler) => handlers.set(name, handler) };
  let dialogResult = { canceled: false, filePaths: ['/tmp/joycode-auth.json'] };
  registerFileIpc({
    app: { getPath: () => os.tmpdir() },
    clipboard: {},
    dialog: { showOpenDialog: async () => dialogResult },
    getMainWindow: () => ({}),
    ipcMain,
    nativeImage: {},
    shell: {},
    store: {},
  });
  const pickFile = handlers.get('dialog:pickFile');
  assert.equal(await pickFile(null, { title: '选择 JoyCode 登录态文件', filters: [{ name: 'JSON', extensions: ['json'] }] }), '/tmp/joycode-auth.json');
  dialogResult = { canceled: true, filePaths: [] };
  assert.equal(await pickFile(null, {}), null);
});
