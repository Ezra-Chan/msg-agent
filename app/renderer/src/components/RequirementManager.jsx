import React, { useEffect, useState } from 'react';
import { Alert, App, Button, Empty, Flex, Input, Modal, Popconfirm, Radio, Select, Spin, Tag, Typography } from 'antd';

const TYPE = { FEATURE: 'feature', FIX: 'fix' };
const BRANCH = { NEW: 'new', EXISTING: 'existing' };
const repositoryLabel = (item) => item.relativePath === '.' ? item.name : item.relativePath;

export default function RequirementManager({ projectId, onClose, onSelect, onOpen }) {
  const { message } = App.useApp();
  const [records, setRecords] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const [title, setTitle] = useState('');
  const [type, setType] = useState(TYPE.FEATURE);
  const [mode, setMode] = useState(BRANCH.NEW);
  const [branch, setBranch] = useState('');
  const [repositories, setRepositories] = useState([]);
  const [repositoryPath, setRepositoryPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const record = records.find((item) => item.id === selectedId);
  const visible = records.filter((item) => item.archived === archived);
  const refresh = async () => setRecords(await window.agent.listRequirements(projectId));
  useEffect(() => {
    let cancelled = false;
    window.agent.listRequirementRepositories(projectId).then((items) => {
      if (cancelled) return;
      setRepositories(items);
      setRepositoryPath((current) => items.some((item) => item.path === current) ? current : items.length === 1 ? items[0].path : '');
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [projectId]);
  useEffect(() => {
    if (busy) return undefined;
    let cancelled = false;
    let timer;
    async function poll() {
      try {
        const items = await window.agent.listRequirements(projectId);
        if (!cancelled) setRecords(items);
      } catch (failure) {
        if (!cancelled) setError(failure.message);
      } finally {
        if (!cancelled) timer = setTimeout(poll, 3000);
      }
    }
    poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [projectId, busy]);
  function select(item) {
    setError(''); setCreating(false); setSelectedId(item.id); setMode(BRANCH.NEW);
    if (item.repoPath) setRepositoryPath(item.repoPath);
    else if (repositories.length > 1) setRepositoryPath('');
    setBranch(item.branch || `${item.type}/${item.title.replace(/[\s~^:?*[\\/]+/g, '-')}`);
  }
  async function run(operation) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const result = await operation();
      if (result?.overviewWarning) message.warning(result.overviewWarning);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  async function openWorkspace(id) {
    const result = id
      ? await window.agent.openRequirement(projectId, id)
      : await window.agent.openRequirementOverview(projectId);
    if (!result?.ok) throw new Error(result?.error || '无法打开 VS Code');
    if (result.unavailable?.length) message.warning(`以下需求目录异常，未加入总览：${result.unavailable.map((item) => item.title).join('、')}`);
  }
  return <Modal open title="项目需求" footer={null} onCancel={busy ? undefined : onClose} closable={!busy} maskClosable={!busy} width={660}>
    <Spin spinning={busy}>
      <Flex vertical gap={12}>
        <Flex justify="space-between" gap={8} wrap>
          <Radio.Group value={archived} onChange={({ target }) => { setArchived(target.value); setCreating(false); setSelectedId(null); setError(''); }} options={[{ label: '进行中', value: false }, { label: '已归档', value: true }]} />
          <Flex gap={8}>
            <Button title="在 VS Code 多目录窗口中查看所有进行中的开发工作区" disabled={busy || !records.some((item) => item.ready && !item.archived)} onClick={() => run(() => openWorkspace())}>打开项目总览</Button>
            <Button onClick={() => { setCreating(true); setArchived(false); setError(''); }}>新建需求</Button>
          </Flex>
        </Flex>
        {creating ? <Flex gap={8}>
          <Select aria-label="需求类型" value={type} onChange={setType} options={[{ value: TYPE.FEATURE, label: '需求' }, { value: TYPE.FIX, label: '缺陷' }]} />
          <Input placeholder="需求名称" maxLength={120} value={title} onChange={({ target }) => setTitle(target.value)} />
          <Button type="primary" disabled={!title.trim()} onClick={() => run(async () => {
            const item = await window.agent.createRequirement(projectId, title, type);
            await refresh(); setTitle(''); select(item);
          })}>创建</Button>
        </Flex> : null}
        {!visible.length && !creating && <Empty description="暂无需求" />}
        <Flex vertical gap={4} style={{ maxHeight: 230, overflowY: 'auto' }}>
          {visible.map((item) => <Button key={item.id} aria-label={`查看需求 ${item.title}`} type={item.id === selectedId ? 'default' : 'text'} onClick={() => select(item)} style={{ justifyContent: 'flex-start' }}>
            <Typography.Text ellipsis>{item.title}</Typography.Text>
            {item.branch && <Typography.Text type="secondary" ellipsis>{item.branch}</Typography.Text>}
            <Tag>{item.executing ? '运行中' : item.waiting ? '等待执行' : item.archived ? '已归档' : item.ready ? '可开发' : '待开发'}</Tag>
            {item.clean === false && <Tag color="gold">有改动</Tag>}
          </Button>)}
        </Flex>
        {record && !creating && <>
          <Typography.Text strong>{record.title}</Typography.Text>
          {record.error && <Alert type="warning" title={record.error} />}
          {!record.archived && !record.ready && <>
            {record.baseCommit ? <Typography.Text>从保留的分支恢复：{record.branch}</Typography.Text> : <>
              {repositories.length === 0
                ? <Alert type="error" title="项目目录不是 Git 仓库，也没有找到可用的子仓库，无法创建开发工作区" />
                : repositories.length > 1 ? <Flex gap={8} align="center">
                  <Typography.Text>目标仓库</Typography.Text>
                  <Select aria-label="目标仓库" style={{ flex: 1 }} value={repositoryPath || undefined} onChange={setRepositoryPath} placeholder="请选择要把需求放在哪个仓库" options={repositories.map((item) => ({ value: item.path, label: repositoryLabel(item) }))} />
                </Flex> : <Typography.Text type="secondary">目标仓库：{repositoryLabel(repositories[0])}</Typography.Text>}
              <Radio.Group value={mode} onChange={({ target }) => setMode(target.value)} options={[{ value: BRANCH.NEW, label: '新分支（基于 origin/master）' }, { value: BRANCH.EXISTING, label: '已有本地分支' }]} />
              <Input aria-label="分支名称" value={branch} onChange={({ target }) => setBranch(target.value)} placeholder="输入分支名称" />
            </>}
          </>}
          <Flex gap={8} wrap>
            {!record.archived && !record.ready && <Button type="primary" disabled={!branch.trim() || !repositories.length || (repositories.length > 1 && !repositoryPath)} onClick={() => run(async () => {
              const item = await window.agent.startRequirement(projectId, record.id, branch, mode, repositoryPath || undefined);
              await refresh(); await onSelect(item);
              return item;
            })}>开始开发</Button>}
            {!record.archived && <Button disabled={!!record.error} type={record.ready ? 'primary' : 'default'} onClick={() => run(() => onSelect(record))}>{record.ready ? '新建开发会话' : '仅讨论方案'}</Button>}
            {!record.archived && record.ready && <Button title="在 VS Code 独立窗口中打开此需求" disabled={!!record.error || busy} onClick={() => run(() => openWorkspace(record.id))}>打开此需求（独立窗口）</Button>}
            <Button onClick={() => run(async () => {
              const item = await window.agent.archiveRequirement(projectId, record.id, !archived);
              setSelectedId(null); await refresh(); return item;
            })}>{archived ? '恢复需求' : '归档需求'}</Button>
            {archived && record.ready && <Popconfirm title="请先关闭外部编辑器和终端，再释放本地目录；分支和会话将保留。" onConfirm={() => run(async () => {
              const item = await window.agent.releaseRequirement(projectId, record.id);
              await refresh(); message.success('工作目录已释放'); return item;
            })}><Button>释放工作目录</Button></Popconfirm>}
          </Flex>
          {record.conversations?.length > 0 && <Flex vertical align="start" style={{ maxHeight: 150, overflowY: 'auto' }}>
            <Typography.Text type="secondary">继续已有会话</Typography.Text>
            {record.conversations.map((item) => <Button type="link" key={item.id} onClick={() => run(() => onOpen(item.id))}>{item.alias || item.title}</Button>)}
          </Flex>}
        </>}
        {error && <Alert type="error" title={error} />}
      </Flex>
    </Spin>
  </Modal>;
}
