import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Tooltip } from 'antd';
import { ClearOutlined, CloseOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { useResizable } from '../utils/useResizable.js';

const TERMINAL_FONT = "'MesloLGS NF', 'JetBrainsMono Nerd Font', 'SFMono-Regular', Menlo, Monaco, Consolas, monospace";
const TERMINAL_TABS_WIDTH = 112;

function terminalTheme(element) {
  const styles = getComputedStyle(element);
  const color = styles.getPropertyValue('--ant-color-text').trim() || '#f5f5f5';
  const background = styles.getPropertyValue('--ant-color-bg-container').trim() || '#141414';
  return {
    background,
    foreground: color,
    cursor: color,
    cursorAccent: background,
    selectionBackground: styles.getPropertyValue('--ant-color-primary-bg').trim() || '#264f78',
  };
}

function terminalName(terminal, index) {
  return String(terminal.shell || '').split(/[\\/]/).pop() || `终端 ${index + 1}`;
}

export default function TerminalPanel({ convId, open, onClose, panelRef, height }) {
  const terminalHostRef = useRef(null);
  const terminalRef = useRef(null);
  const fitAddonRef = useRef(null);
  const startedRef = useRef(false);
  const startSequenceRef = useRef(0);
  const openRef = useRef(open);
  const terminalsRef = useRef([]);
  const activeTerminalIdRef = useRef(convId);
  const pendingTerminalIdsRef = useRef(new Set());
  const [running, setRunning] = useState(false);
  const [cwd, setCwd] = useState('');
  const [terminals, setTerminals] = useState([]);
  const [activeTerminalId, setActiveTerminalId] = useState(convId);
  const [initialized, setInitialized] = useState(false);
  const tabs = useResizable({ storageKey: 'codeTerminalTabsW', defaultWidth: TERMINAL_TABS_WIDTH, min: 0, max: 360, dir: -1 });
  openRef.current = open;

  const updateTerminals = useCallback((items) => {
    terminalsRef.current = items;
    setTerminals(items);
  }, []);

  const selectTerminal = useCallback((terminalId) => {
    activeTerminalIdRef.current = terminalId;
    setActiveTerminalId(terminalId);
  }, []);

  const refreshTerminals = useCallback(async () => {
    const result = await window.agent.workspaceTerminalList().catch(() => []);
    const runningItems = (Array.isArray(result) ? result : []).filter((item) => (item.conversationId || item.id) === convId);
    const runningIds = new Set(runningItems.map((item) => item.id));
    const pendingItems = terminalsRef.current.filter((item) => pendingTerminalIdsRef.current.has(item.id) && !runningIds.has(item.id));
    const items = [...runningItems, ...pendingItems];
    updateTerminals(items);
    if (items.length && !items.some((item) => item.id === activeTerminalIdRef.current)) selectTerminal(items[0].id);
    setInitialized(true);
    return items;
  }, [convId, selectTerminal, updateTerminals]);

  const fitTerminal = useCallback(() => {
    const terminal = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    if (!terminal || !fitAddon || !openRef.current) return;
    fitAddon.fit();
  }, []);

  const start = useCallback(async (restart = false) => {
    const terminal = terminalRef.current;
    const terminalId = activeTerminalIdRef.current;
    const sequence = ++startSequenceRef.current;
    if (!convId || !terminal) return;
    if (restart) {
      await window.agent.workspaceTerminalStop(terminalId);
      startedRef.current = false;
      terminal.reset();
    }
    if (sequence !== startSequenceRef.current) return;
    const result = await window.agent.workspaceTerminalStart(convId, {
      cols: terminal.cols,
      rows: terminal.rows,
    }, terminalId);
    if (sequence !== startSequenceRef.current) return;
    if (!result?.ok) {
      setRunning(false);
      terminal.writeln(`\r\n${result?.error || '终端启动失败'}`);
      return;
    }
    pendingTerminalIdsRef.current.delete(terminalId);
    if (result.buffer) terminal.write(result.buffer);
    const next = terminalsRef.current.some((item) => item.id === terminalId)
      ? terminalsRef.current.map((item) => item.id === terminalId ? { ...item, ...result } : item)
      : [...terminalsRef.current, result];
    updateTerminals(next);
    startedRef.current = true;
    setRunning(true);
    setCwd(result.cwd || '');
    terminal.focus();
    window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
  }, [convId, updateTerminals]);

  const createTerminal = useCallback(() => {
    const terminalId = window.crypto.randomUUID();
    pendingTerminalIdsRef.current.add(terminalId);
    updateTerminals([...terminalsRef.current, { id: terminalId, conversationId: convId, shell: '', cwd: '' }]);
    setRunning(false);
    setCwd('');
    selectTerminal(terminalId);
  }, [convId, selectTerminal, updateTerminals]);

  const closeTerminal = useCallback(async (terminalId = activeTerminalIdRef.current) => {
    const result = await window.agent.workspaceTerminalStop(terminalId);
    if (!result?.ok) {
      terminalRef.current?.writeln(`\r\n${result?.error || '终端关闭失败'}`);
      return;
    }
    pendingTerminalIdsRef.current.delete(terminalId);
    const remaining = terminalsRef.current.filter((item) => item.id !== terminalId);
    updateTerminals(remaining);
    if (activeTerminalIdRef.current === terminalId) {
      startSequenceRef.current += 1;
      startedRef.current = false;
      setRunning(false);
      setCwd('');
      terminalRef.current?.reset();
      if (remaining.length) selectTerminal(remaining[0].id);
      else {
        selectTerminal(convId);
        onClose();
      }
    }
    window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
  }, [convId, onClose, selectTerminal, updateTerminals]);

  useEffect(() => {
    refreshTerminals();
    const handleChange = () => refreshTerminals();
    const handleOpen = (event) => {
      if (event.detail?.terminalId) selectTerminal(event.detail.terminalId);
    };
    window.addEventListener('workspace-terminals-changed', handleChange);
    window.addEventListener('code-workspace:open-terminal', handleOpen);
    return () => {
      window.removeEventListener('workspace-terminals-changed', handleChange);
      window.removeEventListener('code-workspace:open-terminal', handleOpen);
    };
  }, [refreshTerminals, selectTerminal]);

  useEffect(() => {
    const host = terminalHostRef.current;
    if (!host) return undefined;
    const terminalId = activeTerminalId;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: TERMINAL_FONT,
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: terminalTheme(host),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(host);
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;

    const inputDisposable = terminal.onData(async (data) => {
      if (!startedRef.current) await start();
      if (!startedRef.current) return;
      const result = await window.agent.workspaceTerminalWrite(terminalId, data);
      if (!result?.ok) terminal.writeln(`\r\n${result?.error || '命令发送失败'}`);
    });
    const resizeDisposable = terminal.onResize(({ cols, rows }) => {
      if (startedRef.current) window.agent.workspaceTerminalResize(terminalId, cols, rows);
    });
    const offData = window.agent.onWorkspaceTerminalData((payload) => {
      if (payload?.id === terminalId) terminal.write(payload.data);
    });
    const offExit = window.agent.onWorkspaceTerminalExit((payload) => {
      if (payload?.id !== terminalId) return;
      startedRef.current = false;
      setRunning(false);
      terminal.writeln(`\r\n[进程已退出${payload.signal ? `：${payload.signal}` : `，退出码 ${payload.code ?? 0}`}]`);
      window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
    });
    const resizeObserver = new ResizeObserver(() => fitTerminal());
    resizeObserver.observe(host);
    const themeObserver = new MutationObserver(() => {
      terminal.options.theme = terminalTheme(host);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });

    requestAnimationFrame(() => fitTerminal());
    return () => {
      startSequenceRef.current += 1;
      offData?.();
      offExit?.();
      inputDisposable.dispose();
      resizeDisposable.dispose();
      resizeObserver.disconnect();
      themeObserver.disconnect();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      startedRef.current = false;
      window.agent.workspaceTerminalDetach(terminalId);
      window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
    };
  }, [activeTerminalId, fitTerminal, start]);

  useEffect(() => {
    if (!open || !initialized) return;
    requestAnimationFrame(() => {
      fitTerminal();
      terminalRef.current?.focus();
      if (!startedRef.current) start();
    });
  }, [activeTerminalId, fitTerminal, initialized, open, start]);

  return (
    <section
      ref={panelRef}
      className={`code-terminal${open ? ' is-open' : ''}`}
      style={{ height, flexBasis: height }}
      aria-hidden={!open}
    >
      <header className="code-terminal-header">
        <strong>终端</strong>
        <span title={cwd}>{cwd || '正在启动…'}</span>
        <i className={running ? 'is-running' : ''}>{running ? '运行中' : '已停止'}</i>

        <Tooltip title="新建终端">
          <Button type="text" size="small" aria-label="新建终端" disabled={!initialized} icon={<PlusOutlined />} onClick={createTerminal} />
        </Tooltip>

        <Tooltip title="中断当前命令 (Ctrl+C)">
          <Button type="text" size="small" disabled={!running} onClick={() => window.agent.workspaceTerminalInterrupt(activeTerminalId)}>^C</Button>
        </Tooltip>

        <Tooltip title="清空输出">
          <Button type="text" size="small" icon={<ClearOutlined />} onClick={() => terminalRef.current?.clear()} />
        </Tooltip>

        <Tooltip title="重启终端">
          <Button type="text" size="small" icon={<ReloadOutlined />} onClick={() => start(true)} />
        </Tooltip>

        <Tooltip title="关闭终端">
          <Button type="text" size="small" icon={<CloseOutlined />} onClick={() => closeTerminal()} />
        </Tooltip>
      </header>
      <div className="code-terminal-body">
        <div ref={terminalHostRef} className="code-terminal-output" />
        {terminals.length ? <>
          <div
            className={`code-terminal-tabs-resize${tabs.dragging ? ' is-dragging' : ''}`}
            role="separator"
            aria-label="调整终端列表宽度"
            aria-orientation="vertical"
            title="拖动调整宽度，双击收起/展开"
            tabIndex={0}
            onMouseDown={tabs.handleProps.onMouseDown}
            onDoubleClick={() => tabs.setWidth(tabs.width > 0 ? 0 : TERMINAL_TABS_WIDTH)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              tabs.setWidth(tabs.width + (event.key === 'ArrowLeft' ? 16 : -16));
            }}
          />
          <div
            ref={tabs.panelRef}
            className={`code-terminal-tabs${tabs.width === 0 ? ' is-collapsed' : ''}`}
            style={{ width: tabs.width, minWidth: tabs.width, maxWidth: tabs.width, flex: `0 0 ${tabs.width}px` }}
            role="tablist"
            aria-label="终端列表"
          >
            {terminals.map((item, index) => {
              const name = terminalName(item, index);
              return <div
                key={item.id}
                className={`code-terminal-tab${item.id === activeTerminalId ? ' is-active' : ''}`}
                role="tab"
                aria-selected={item.id === activeTerminalId}
                aria-label={`切换到 ${name}`}
                tabIndex={0}
                title={item.cwd || name}
                onClick={() => selectTerminal(item.id)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  selectTerminal(item.id);
                }}
              >
                <span className="code-terminal-tab-label">{name}</span>
                <Button type="text" size="small" aria-label={`关闭 ${name}`} icon={<CloseOutlined />} onClick={(event) => {
                  event.stopPropagation();
                  closeTerminal(item.id);
                }} />
              </div>;
            })}
          </div>
        </> : null}
      </div>
    </section>
  );
}
