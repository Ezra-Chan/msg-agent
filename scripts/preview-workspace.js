'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { app, dialog, shell } = require('electron');

const sourceData = path.join(app.getPath('appData'), 'msg-agent');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-agent-workspace-preview-'));
fs.chmodSync(directory, 0o700);
const authFile = path.join(sourceData, 'jd-auth.json');
if (fs.existsSync(authFile)) fs.copyFileSync(authFile, path.join(directory, 'jd-auth.json'));
app.setPath('userData', directory);
process.env.MSG_AGENT_DATA = directory;
process.env.MSG_AGENT_WORKSPACE_PREVIEW = '1';
delete process.env.MSG_AGENT_BROWSER_BRIDGE_PORT;
delete process.env.MSG_AGENT_BROWSER_BRIDGE_TOKEN;

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', async () => {
    window.setTitle('msg-agent · 工作台预览（隔离数据）');
    window.setSize(1440, 900);
    window.center();
    const { ElectronBrowserAdapter } = require('../app/browser/electron-browser-adapter');
    const { BrowserService } = require('../app/browser/browser-service');
    const { createBrowserBridgeServer } = require('../app/browser/browser-bridge-server');
    class PreviewInspector extends ElectronBrowserAdapter {
      constructor() {
        super({ shell, dialog });
        this.mainWindow = window;
        const tab = { id: 'workspace-preview', view: { webContents: window.webContents, setBackgroundColor() {} }, consoleLogs: [], requests: new Map(), requestOrder: [], responseBodies: new Map(), responseBodyPromises: new Map(), responseBodyBytes: 0, snapshotRefs: new Map(), agentAllowed: true, lastError: '', appPreview: true, appPreviewUrl: window.webContents.getURL() };
        this.tabs.set(tab.id, tab);
        this.activeTabId = tab.id;
        this.attached = true;
        this.bindView(tab);
      }
      attachActiveView() { return this.ensureActiveTab(); }
      detachViews() {}
      show() { window.show(); window.focus(); this.attached = true; }
      hide() {}
      async openApp() { return this.getState(); }
      async navigate() { throw new Error('预览检查器仅操作产品页面，请通过页签地址栏打开网页'); }
      async createTab() { throw new Error('请通过产品顶部 + 创建网页页签'); }
    }
    const bridge = createBrowserBridgeServer(new BrowserService(new PreviewInspector()));
    const connection = await bridge.start();
    fs.writeFileSync(path.join(directory, 'inspector.json'), JSON.stringify(connection), { mode: 0o600 });
    console.log(`WORKSPACE_PREVIEW=${directory}`);
    app.once('before-quit', () => { bridge.stop(); });
  });
});

require('../app/main');
