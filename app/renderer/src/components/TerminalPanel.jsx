import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Tooltip } from 'antd';
import { ClearOutlined, CloseOutlined, ReloadOutlined } from '@ant-design/icons';

const MAX_OUTPUT_LENGTH = 200000;

function cleanOutput(value) {
  return String(value || '')
    .replace(/\x1B\][^\x07]*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r(?!\n)/g, '\n');
}

export default function TerminalPanel({ convId, open, onClose, panelRef, height }) {
  const outputRef = useRef(null);
  const historyRef = useRef([]);
  const historyIndexRef = useRef(0);
  const startedRef = useRef(false);
  const [output, setOutput] = useState('');
  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [cwd, setCwd] = useState('');

  const appendOutput = useCallback((text) => {
    setOutput((current) => `${current}${cleanOutput(text)}`.slice(-MAX_OUTPUT_LENGTH));
  }, []);

  const start = useCallback(async (restart = false) => {
    if (!convId) return;
    if (restart) {
      await window.agent.workspaceTerminalStop(convId);
      startedRef.current = false;
      setOutput('');
    }
    const result = await window.agent.workspaceTerminalStart(convId);
    if (!result?.ok) {
      appendOutput(`${result?.error || '终端启动失败'}\n`);
      return;
    }
    startedRef.current = true;
    setRunning(true);
    setCwd(result.cwd || '');
  }, [appendOutput, convId]);

  useEffect(() => {
    setOutput('');
    setCommand('');
    setCwd('');
    setRunning(false);
    startedRef.current = false;

    const offData = window.agent.onWorkspaceTerminalData((payload) => {
      if (payload?.id === convId) appendOutput(payload.data);
    });
    const offExit = window.agent.onWorkspaceTerminalExit((payload) => {
      if (payload?.id !== convId) return;
      startedRef.current = false;
      setRunning(false);
      appendOutput(`\n[进程已退出${payload.signal ? `：${payload.signal}` : `，退出码 ${payload.code ?? 0}`} ]\n`);
    });

    return () => {
      offData?.();
      offExit?.();
      window.agent.workspaceTerminalStop(convId);
    };
  }, [appendOutput, convId]);

  useEffect(() => {
    if (open && !startedRef.current) start();
  }, [open, start]);

  useEffect(() => {
    if (!open || !outputRef.current) return;
    outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [open, output]);

  const submit = async () => {
    const value = command;
    if (!value.trim()) return;
    if (!startedRef.current) await start();
    historyRef.current = [...historyRef.current.filter((item) => item !== value), value].slice(-100);
    historyIndexRef.current = historyRef.current.length;
    setCommand('');
    appendOutput(`$ ${value}\n`);
    const result = await window.agent.workspaceTerminalWrite(convId, `${value}\n`);
    if (!result?.ok) appendOutput(`${result?.error || '命令发送失败'}\n`);
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const offset = event.key === 'ArrowUp' ? -1 : 1;
      const next = Math.max(0, Math.min(historyRef.current.length, historyIndexRef.current + offset));
      historyIndexRef.current = next;
      setCommand(historyRef.current[next] || '');
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !command) {
      event.preventDefault();
      window.agent.workspaceTerminalInterrupt(convId);
      appendOutput('^C\n');
    }
  };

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
          <Button type="text" size="small" icon={<ClearOutlined />} onClick={() => setOutput('')} />
        </Tooltip>
        <Tooltip title="重启终端">
          <Button type="text" size="small" icon={<ReloadOutlined />} onClick={() => start(true)} />
        </Tooltip>
        <Tooltip title="隐藏终端">
          <Button type="text" size="small" icon={<CloseOutlined />} onClick={onClose} />
        </Tooltip>
      </header>
      <pre ref={outputRef} className="code-terminal-output">{output || '终端已就绪，可在下方输入命令。\n'}</pre>
      <div className="code-terminal-command">
        <span>$</span>
        <Input
          variant="borderless"
          value={command}
          placeholder="输入命令并按 Enter 执行"
          spellCheck={false}
          onChange={(event) => setCommand(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
    </section>
  );
}
