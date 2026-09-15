import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Tooltip } from 'antd';
import { ClearOutlined, CloseOutlined, ReloadOutlined } from '@ant-design/icons';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

const TERMINAL_FONT = "'MesloLGS NF', 'JetBrainsMono Nerd Font', 'SFMono-Regular', Menlo, Monaco, Consolas, monospace";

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

export default function TerminalPanel({ convId, open, onClose, panelRef, height }) {
  const terminalHostRef = useRef(null);
  const terminalRef = useRef(null);
  const fitAddonRef = useRef(null);
  const startedRef = useRef(false);
  const openRef = useRef(open);
  const [running, setRunning] = useState(false);
  const [cwd, setCwd] = useState('');
  openRef.current = open;

  const fitTerminal = useCallback(() => {
    const terminal = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    if (!terminal || !fitAddon || !openRef.current) return;
    fitAddon.fit();
  }, []);

  const start = useCallback(async (restart = false) => {
    const terminal = terminalRef.current;
    if (!convId || !terminal) return;
    if (restart) {
      await window.agent.workspaceTerminalStop(convId);
      startedRef.current = false;
      terminal.reset();
    }
    const result = await window.agent.workspaceTerminalStart(convId, {
      cols: terminal.cols,
      rows: terminal.rows,
    });
    if (!result?.ok) {
      terminal.writeln(`\r\n${result?.error || '终端启动失败'}`);
      return;
    }
    if (result.buffer) terminal.write(result.buffer);
    startedRef.current = true;
    setRunning(true);
    setCwd(result.cwd || '');
    terminal.focus();
    window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
  }, [convId]);

  const closeTerminal = useCallback(async () => {
    const result = await window.agent.workspaceTerminalStop(convId);
    if (!result?.ok) {
      terminalRef.current?.writeln(`\r\n${result?.error || '终端关闭失败'}`);
      return;
    }
    startedRef.current = false;
    setRunning(false);
    setCwd('');
    terminalRef.current?.reset();
    window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
    onClose();
  }, [convId, onClose]);

  useEffect(() => {
    const host = terminalHostRef.current;
    if (!host) return undefined;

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
      const result = await window.agent.workspaceTerminalWrite(convId, data);
      if (!result?.ok) terminal.writeln(`\r\n${result?.error || '命令发送失败'}`);
    });
    const resizeDisposable = terminal.onResize(({ cols, rows }) => {
      if (startedRef.current) window.agent.workspaceTerminalResize(convId, cols, rows);
    });
    const offData = window.agent.onWorkspaceTerminalData((payload) => {
      if (payload?.id === convId) terminal.write(payload.data);
    });
    const offExit = window.agent.onWorkspaceTerminalExit((payload) => {
      if (payload?.id !== convId) return;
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
      window.agent.workspaceTerminalDetach(convId);
      window.dispatchEvent(new CustomEvent('workspace-terminals-changed'));
    };
  }, [convId, fitTerminal, start]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      fitTerminal();
      terminalRef.current?.focus();
      if (!startedRef.current) start();
    });
  }, [fitTerminal, open, start]);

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

        <Tooltip title="中断当前命令 (Ctrl+C)">
          <Button type="text" size="small" disabled={!running} onClick={() => window.agent.workspaceTerminalInterrupt(convId)}>^C</Button>
        </Tooltip>

        <Tooltip title="清空输出">
          <Button type="text" size="small" icon={<ClearOutlined />} onClick={() => terminalRef.current?.clear()} />
        </Tooltip>

        <Tooltip title="重启终端">
          <Button type="text" size="small" icon={<ReloadOutlined />} onClick={() => start(true)} />
        </Tooltip>

        <Tooltip title="关闭终端">
          <Button type="text" size="small" icon={<CloseOutlined />} onClick={closeTerminal} />
        </Tooltip>
      </header>
      <div ref={terminalHostRef} className="code-terminal-output" />
    </section>
  );
}
