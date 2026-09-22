import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Collapse, Empty, Input, List, Modal, Select, Space, Spin, Tabs, Tag, Typography } from 'antd';
import { FolderOpenOutlined, ImportOutlined, ReloadOutlined } from '@ant-design/icons';

const ENGINE_OPTIONS = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'joycode', label: 'JoyCode' },
];

const ENGINE_LABEL = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
  joycode: 'JoyCode',
});

const ENGINE_TAG_COLOR = Object.freeze({ codex: 'blue', joycode: 'geekblue', claude: 'purple' });

function sourceLabel(source) {
  const value = String(source || '').toLowerCase();
  if (value.includes('vscode')) return '官方 App / VS Code';
  if (value.includes('cli')) return '终端';
  return source || '本机会话';
}

function directoryName(cwd) {
  return String(cwd || '').split(/[\\/]+/).filter(Boolean).pop() || cwd || '未知目录';
}

function SessionItem({ session, selected, onToggle }) {
  return (
    <div
      role="checkbox"
      tabIndex={0}
      aria-checked={selected}
      onClick={() => onToggle(session)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onToggle(session);
      }}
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
      <Space size={8} wrap>
        <Checkbox checked={selected} style={{ pointerEvents: 'none' }} />
        <Tag color={ENGINE_TAG_COLOR[session.engine] || 'purple'}>{ENGINE_LABEL[session.engine] || session.engine}</Tag>
        <Typography.Text strong>{session.title || '未命名会话'}</Typography.Text>
      </Space>
      <Typography.Paragraph ellipsis={{ rows: 1 }} type="secondary" style={{ margin: '6px 0 2px' }}>
        {session.cwd}
      </Typography.Paragraph>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {sourceLabel(session.source)} · {new Date(session.updatedAt).toLocaleString()}
        {session.projectName ? ` · ${session.projectName}` : ''}
      </Typography.Text>
    </div>
  );
}

export default function ExternalSessionImportModal({ open, onCancel, onImported }) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [activeTab, setActiveTab] = useState('recent');
  const [selectedIds, setSelectedIds] = useState([]);
  const [inspectedSession, setInspectedSession] = useState(null);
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
      setSelectedIds((ids) => ids.filter((id) => result.sessions?.some((session) => session.id === id)));
    } catch (loadError) {
      setError(loadError.message || '读取本机会话失败');
      setSessions([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setActiveTab('recent');
    setSelectedIds([]);
    setInspectedSession(null);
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

  const groupedSessions = useMemo(() => {
    const groups = new Map();
    for (const session of filteredSessions) {
      const key = session.cwd || 'unknown';
      if (!groups.has(key)) groups.set(key, { key, cwd: session.cwd, projectName: session.projectName, sessions: [] });
      groups.get(key).sessions.push(session);
    }
    return [...groups.values()].sort((left, right) => (
      (right.sessions[0]?.updatedAt || 0) - (left.sessions[0]?.updatedAt || 0)
    ));
  }, [filteredSessions]);

  const selectedSessions = useMemo(() => {
    const selected = new Set(selectedIds);
    return sessions.filter((session) => selected.has(session.id));
  }, [sessions, selectedIds]);

  const toggleSession = (session) => {
    setSelectedIds((ids) => ids.includes(session.id)
      ? ids.filter((id) => id !== session.id)
      : [...ids, session.id]);
    setError('');
  };

  const inspect = async () => {
    setInspecting(true);
    setError('');
    setInspectedSession(null);
    try {
      const result = await window.agent.inspectExternalSession({ input, engine });
      if (!result?.ok) throw new Error(result?.error || '无法识别会话');
      setInspectedSession(result.session);
    } catch (inspectError) {
      setError(inspectError.message || '无法识别会话');
    } finally {
      setInspecting(false);
    }
  };

  const importSession = async () => {
    const targets = activeTab === 'recent' ? selectedSessions : (inspectedSession ? [inspectedSession] : []);
    if (!targets.length || targets.some((session) => !session.canImport)) return;
    setImporting(true);
    setError('');
    const imported = [];
    const failures = [];
    try {
      for (const session of targets) {
        const result = await window.agent.importExternalSession({
          engine: session.engine,
          sessionId: session.sessionId,
          projectId: session.projectId,
        });
        if (result?.ok) imported.push({ conversation: result.conversation, reused: result.reused === true });
        else failures.push({ session, error: result?.error || '导入失败' });
      }
      if (!imported.length) {
        setError(failures.map((item) => `${item.session.title}：${item.error}`).join('；'));
        return;
      }
      await onImported(imported, failures);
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
        <div style={{ maxHeight: 360, overflowY: 'auto' }}>
          <Collapse
            size="small"
            defaultActiveKey={groupedSessions[0]?.key ? [groupedSessions[0].key] : []}
            items={groupedSessions.map((group) => ({
              key: group.key,
              label: (
                <Space size={7}>
                  <FolderOpenOutlined />
                  <Typography.Text strong>{group.projectName || directoryName(group.cwd)}</Typography.Text>
                  <Typography.Text type="secondary">{group.sessions.length} 个</Typography.Text>
                </Space>
              ),
              extra: <Typography.Text type="secondary" ellipsis style={{ maxWidth: 330, fontSize: 12 }}>{group.cwd}</Typography.Text>,
              children: (
                <List
                  dataSource={group.sessions}
                  renderItem={(session) => (
                    <List.Item style={{ padding: '4px 0', border: 0 }}>
                      <SessionItem session={session} selected={selectedIds.includes(session.id)} onToggle={toggleSession} />
                    </List.Item>
                  )}
                />
              ),
            }))}
          />
        </div>
      ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有找到本机可识别的会话" />}
    </Space>
  );

  const pasteContent = (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Typography.Text type="secondary">
        粘贴完整续接命令，或选择类型后输入 Session ID。
      </Typography.Text>
      <Select value={engine} options={ENGINE_OPTIONS} onChange={(value) => { setEngine(value); setInspectedSession(null); setError(''); }} style={{ width: 160 }} />
      <Input.TextArea
        autoSize={{ minRows: 4, maxRows: 8 }}
        value={input}
        onChange={(event) => { setInput(event.target.value); setInspectedSession(null); setError(''); }}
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
      okText={activeTab === 'recent' && selectedSessions.length > 1 ? `导入 ${selectedSessions.length} 个会话` : '导入并继续'}
      cancelText="取消"
      confirmLoading={importing}
      okButtonProps={{
        disabled: activeTab === 'recent'
          ? !selectedSessions.length || selectedSessions.some((session) => !session.canImport)
          : !inspectedSession?.canImport,
      }}
      onOk={importSession}
      onCancel={onCancel}
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => { setActiveTab(key); setError(''); }}
        items={[
          { key: 'recent', label: '本机最近会话', children: recentContent },
          { key: 'paste', label: '粘贴命令 / Session ID', children: pasteContent },
        ]}
      />
      {error ? <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} /> : null}
      {activeTab === 'recent' && selectedSessions.length ? (
        <Alert
          type={selectedSessions.every((session) => session.canImport) ? 'success' : 'warning'}
          showIcon
          style={{ marginTop: 12 }}
          message={selectedSessions.length === 1
            ? (selectedSessions[0].canImport ? `将在「${selectedSessions[0].projectName}」中续接` : selectedSessions[0].unavailableReason)
            : `已选择 ${selectedSessions.length} 个会话`}
          description={selectedSessions.length === 1
            ? `${ENGINE_LABEL[selectedSessions[0].engine]} · ${selectedSessions[0].cwd}`
            : (selectedSessions.every((session) => session.canImport)
              ? '将分别在各自原工作目录中创建产品会话'
              : '选择中包含当前不可导入的会话，请取消后再继续')}
        />
      ) : null}
      {activeTab === 'paste' && inspectedSession ? (
        <Alert
          type={inspectedSession.canImport ? 'success' : 'warning'}
          showIcon
          style={{ marginTop: 12 }}
          message={inspectedSession.canImport ? `将在「${inspectedSession.projectName}」中续接` : inspectedSession.unavailableReason}
          description={`${ENGINE_LABEL[inspectedSession.engine]} · ${inspectedSession.cwd}`}
        />
      ) : null}
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '12px 0 0' }}>
        导入只固定 Agent 的启动项目和工作目录，不会额外限制按任务需要访问其他目录；实际权限仍由会话权限模式决定。
      </Typography.Paragraph>
    </Modal>
  );
}
