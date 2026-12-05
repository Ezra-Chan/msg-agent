const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { Window } = require('happy-dom');
const { transformWithOxc } = require('vite');

async function loadTerminalPanel() {
  const filename = 'app/renderer/src/components/TerminalPanel.jsx';
  let source = fs.readFileSync(filename, 'utf8');
  source = source.replace("from 'react'", `from '${pathToFileURL(require.resolve('react')).href}'`);
  source = source.replace("import { Button, Tooltip } from 'antd';", `
    const Button = ({ icon, children, type, size, ...props }) => React.createElement('button', props, icon, children);
    const Tooltip = ({ children }) => children;
  `);
  source = source.replace("import { ClearOutlined, CloseOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';", `
    const ClearOutlined = () => null;
    const CloseOutlined = () => null;
    const PlusOutlined = () => null;
    const ReloadOutlined = () => null;
  `);
  source = source.replace("import { Terminal } from '@xterm/xterm';", `
    class Terminal {
      constructor() { this.cols = 80; this.rows = 24; }
      loadAddon() {}
      open() {}
      onData() { return { dispose() {} }; }
      onResize() { return { dispose() {} }; }
      write() {}
      writeln() {}
      focus() {}
      reset() {}
      clear() {}
      dispose() {}
    }
  `);
  source = source.replace("import { FitAddon } from '@xterm/addon-fit';", 'class FitAddon { fit() {} }');
  source = source.replace("import '@xterm/xterm/css/xterm.css';", '');
  source = source.replace("import { useResizable } from '../utils/useResizable.js';", `
    const useResizable = ({ defaultWidth }) => {
      const [width, setWidth] = React.useState(defaultWidth);
      return { width, dragging: false, handleProps: { onMouseDown() {} }, panelRef: React.useRef(null), setWidth };
    };
  `);
  const transformed = await transformWithOxc(source, filename, { lang: 'jsx', format: 'esm' });
  const jsxRuntimeUrl = pathToFileURL(require.resolve('react/jsx-runtime')).href;
  const code = transformed.code.replaceAll('from "react/jsx-runtime"', `from "${jsxRuntimeUrl}"`);
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return (await import(url)).default;
}

function installDom(window) {
  const keys = ['window', 'document', 'navigator', 'getComputedStyle', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'HTMLElement', 'Node'];
  const descriptors = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const values = {
    window,
    document: window.document,
    navigator: window.navigator,
    getComputedStyle: window.getComputedStyle.bind(window),
    CustomEvent: window.CustomEvent,
    MouseEvent: window.MouseEvent,
    MutationObserver: window.MutationObserver,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (callback) => setTimeout(() => callback(Date.now()), 0),
    cancelAnimationFrame: clearTimeout,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
  };
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: values[key] });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return () => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  };
}

async function flush() {
  for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

test('新建终端启动完成前刷新列表不会删除占位或切回旧终端', async () => {
  const TerminalPanel = await loadTerminalPanel();
  const dom = new Window({ url: 'http://localhost' });
  const restoreDom = installDom(dom.window);
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  const root = createRoot(container);
  const conversationId = 'conversation-1';
  const oldTerminal = { id: 'terminal-old', conversationId, shell: '/bin/zsh', cwd: '/repo', ok: true };
  const terminalId = 'terminal-new';
  let backendItems = [oldTerminal];
  let finishNewStart;
  const newStart = new Promise((resolve) => { finishNewStart = resolve; });
  Object.defineProperty(dom.window.crypto, 'randomUUID', { configurable: true, value: () => terminalId });
  dom.window.agent = {
    workspaceTerminalList: async () => backendItems,
    workspaceTerminalStart: async (id, dimensions, requestedTerminalId) => requestedTerminalId === terminalId ? newStart : { ...oldTerminal, buffer: '' },
    workspaceTerminalStop: async () => ({ ok: true }),
    workspaceTerminalDetach: async () => ({ ok: true }),
    workspaceTerminalWrite: async () => ({ ok: true }),
    workspaceTerminalResize: async () => ({ ok: true }),
    workspaceTerminalInterrupt: async () => ({ ok: true }),
    onWorkspaceTerminalData: () => () => {},
    onWorkspaceTerminalExit: () => () => {},
  };

  try {
    await act(async () => {
      root.render(React.createElement(TerminalPanel, { convId: conversationId, open: true, onClose() {}, height: 240 }));
      await flush();
    });
    const createButton = container.querySelector('button[aria-label="新建终端"]');
    assert.equal(createButton.disabled, false);
    assert.equal(container.querySelectorAll('[role="tab"]').length, 1);

    await act(async () => {
      createButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      await flush();
      dom.window.dispatchEvent(new dom.window.CustomEvent('workspace-terminals-changed'));
      await flush();
    });

    let tabs = [...container.querySelectorAll('[role="tab"]')];
    assert.equal(tabs.length, 2);
    assert.equal(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label'), '切换到 终端 2');
    assert.ok(tabs.some((tab) => tab.getAttribute('aria-label') === '切换到 zsh'));

    const startedTerminal = { id: terminalId, conversationId, shell: '/bin/bash', cwd: '/repo', ok: true, buffer: '' };
    backendItems = [oldTerminal, startedTerminal];
    await act(async () => {
      finishNewStart(startedTerminal);
      await flush();
    });

    tabs = [...container.querySelectorAll('[role="tab"]')];
    assert.equal(tabs.length, 2);
    assert.equal(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label'), '切换到 bash');
    assert.equal(tabs.some((tab) => tab.getAttribute('aria-label') === '切换到 终端 2'), false);
  } finally {
    finishNewStart({ ok: false, error: '测试结束' });
    await act(async () => {
      root.unmount();
      await flush();
    });
    container.remove();
    await dom.happyDOM.close();
    restoreDom();
  }
});
