import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Empty, Input, List, Modal, Select, Space, Spin, Tabs, Tag, Typography } from 'antd';
import { ImportOutlined, ReloadOutlined } from '@ant-design/icons';

const ENGINE_OPTIONS = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
];

const ENGINE_LABEL = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
});

function sourceLabel(source) {
  const value = String(source || '').toLowerCase();
  if (value.includes('vscode')) return '官方 App / VS Code';
  if (value.includes('cli')) return '终端';
  return source || '本机会话';
}

function SessionItem({ session, selected, onSelect }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(session)}
      style={{
        width: '100%',
        padding: '10px 12px',
        borderRadius: 8,
        border: `1px solid ${selected ? 'var(--ant-color-primary)' : 'var(--ant-color-border-secondary)'}`,
        background: selected ? 'var(--ant-color-primary-bg)' : 'var(--ant-color-bg-container)',
        color: 'inherit',
        textAlign: 'left',
        cursor: 'pointer',
      }}
    >
      <Space size={6} wrap>
        <Tag color={session.engine === 'codex' ? 'blue' : 'purple'}>{ENGINE_LABEL[session.engine] || session.engine}</Tag>
        <Typography.Text strong>{session.title || '未命名会话'}</Typography.Text>
      </Space>
      <Typography.Paragraph ellipsis={{ rows: 1 }} type="secondary" style={{ margin: '6px 0 2px' }}>
        {session.cwd}
      </Typography.Paragraph>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {sourceLabel(session.source)} · {new Date(session.updatedAt).toLocaleString()}
        {session.projectName ? ` · ${session.projectName}` : ''}
      </Typography.Text>
    </button>
  );
}

export default function ExternalSessionImportModal({ open, onCancel, onImported }) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [selected, setSelected] = useState(null);
  const [keyword, setKeyword] = useState('');
  const [input, setInput] = useState('');
  const [engine, setEngine] = useState('claude');
  const [error, setError] = useState('');

  const loadSessions = async () => {
    setLoading(true);
    setError('');
    try {
      const result = await window.agent.listExternalSessions();
      if (!result?.ok) throw new Error(result?.error || '读取本机会话失败');
      setSessions(result.sessions || []);
    } catch (loadError) {
      setError(loadError.message || '读取本机会话失败');
      setSessions([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSelected(null);
    setKeyword('');
    setInput('');
    setError('');
    loadSessions();
  }, [open]);

  const filteredSessions = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return sessions;
    return sessions.filter((session) => `${session.title} ${session.cwd} ${session.engine} ${session.projectName || ''}`.toLowerCase().includes(query));
  }, [sessions, keyword]);

  const inspect = async () => {
    setInspecting(true);
    setError('');
    setSelected(null);
    try {
      const result = await window.agent.inspectExternalSession({ input, engine });
      if (!result?.ok) throw new Error(result?.error || '无法识别会话');
      setSelected(result.session);
    } catch (inspectError) {
      setError(inspectError.message || '无法识别会话');
    } finally {
      setInspecting(false);
    }
  };

  const importSession = async () => {
    if (!selected?.canImport) return;
    setImporting(true);
    setError('');
    try {
      const result = await window.agent.importExternalSession({
        engine: selected.engine,
        sessionId: selected.sessionId,
        projectId: selected.projectId,
      });
      if (!result?.ok) throw new Error(result?.error || '导入失败');
      await onImported(result.conversation, result.reused === true);
    } catch (importError) {
      setError(importError.message || '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const recentContent = loading ? (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: 240 }}><Spin /></div>
  ) : (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Input
        allowClear
        placeholder="搜索标题、项目或目录"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        suffix={<Button type="text" size="small" icon={<ReloadOutlined />} onClick={loadSessions} />}
      />
      {filteredSessions.length ? (
        <List
          dataSource={filteredSessions}
          style={{ maxHeight: 330, overflowY: 'auto' }}
          renderItem={(session) => (
            <List.Item style={{ padding: '4px 0', border: 0 }}>
              <SessionItem session={session} selected={selected?.id === session.id} onSelect={(value) => { setSelected(value); setError(''); }} />
            </List.Item>
          )}
        />
      ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有找到本机可识别的会话" />}
    </Space>
  );

  const pasteContent = (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Typography.Text type="secondary">
        粘贴完整续接命令，或选择类型后输入 Session ID。
      </Typography.Text>
      <Select value={engine} options={ENGINE_OPTIONS} onChange={setEngine} style={{ width: 160 }} />
      <Input.TextArea
        autoSize={{ minRows: 4, maxRows: 8 }}
        value={input}
        onChange={(event) => setInput(event.target.value)}
        placeholder={'例如：\ncd /path/to/project && claude --resume <session-id>\ncd /path/to/project && codex exec resume <session-id>'}
      />
      <Button type="primary" loading={inspecting} disabled={!input.trim()} onClick={inspect}>识别会话</Button>
    </Space>
  );

  return (
    <Modal
      open={open}
      title={<Space><ImportOutlined />续接 Codex / Claude 会话</Space>}
      width={720}
      centered
      destroyOnHidden
      okText="导入并继续"
      cancelText="取消"
      confirmLoading={importing}
      okButtonProps={{ disabled: !selected?.canImport }}
      onOk={importSession}
      onCancel={onCancel}
    >
      <Tabs
        items={[
          { key: 'recent', label: '本机最近会话', children: recentContent },
          { key: 'paste', label: '粘贴命令 / Session ID', children: pasteContent },
        ]}
      />
      {error ? <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} /> : null}
      {selected ? (
        <Alert
          type={selected.canImport ? 'success' : 'warning'}
          showIcon
          style={{ marginTop: 12 }}
          message={selected.canImport ? `将在「${selected.projectName}」中续接` : selected.unavailableReason}
          description={`${ENGINE_LABEL[selected.engine]} · ${selected.cwd}`}
        />
      ) : null}
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '12px 0 0' }}>
        导入只固定 Agent 的启动项目和工作目录，不会额外限制按任务需要访问其他目录；实际权限仍由会话权限模式决定。
      </Typography.Paragraph>
    </Modal>
  );
}
