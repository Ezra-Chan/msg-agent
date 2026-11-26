import React, { useEffect, useState } from 'react';
import { Alert, App, Button, Dropdown, Empty, Flex, Input, Modal, Popconfirm, Radio, Select, Spin, Tag, Typography } from 'antd';
import { BranchesOutlined, DownOutlined } from '@ant-design/icons';
import { boardRequirementOptions } from '../../../../lib/task-board-requirement.mjs';
import { useStore } from '../store.js';
import RequirementSetupProgress from './RequirementSetupProgress.jsx';

const TYPE = { FEATURE: 'feature', FIX: 'fix' };
const BRANCH = { NEW: 'new', EXISTING: 'existing' };
const repositoryLabel = (item) => item.relativePath === '.' ? item.name : item.relativePath;
const entriesOf = (item) => item?.workspaces?.length ? item.workspaces : item?.cwd && item?.branch ? [item] : [];

export default function RequirementManager({ projectId, projects = [], onClose, onSelect, onOpen, onDelete, inline = false }) {
  const { message } = App.useApp();
  const currentConv = useStore((state) => state.currentConv);
  const [records, setRecords] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [createProjectIds, setCreateProjectIds] = useState(projectId ? [projectId] : []);
  const [boardTasks, setBoardTasks] = useState([]);
  const [boardTaskKey, setBoardTaskKey] = useState('');
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState('');
  const [archived, setArchived] = useState(false);
  const [title, setTitle] = useState('');
  const [type, setType] = useState(TYPE.FEATURE);
  const [mode, setMode] = useState(BRANCH.NEW);
  const [branch, setBranch] = useState('');
  const [repositories, setRepositories] = useState([]);
  const [repositoryPaths, setRepositoryPaths] = useState([]);
  const [repositorySettings, setRepositorySettings] = useState({});
  const [adding, setAdding] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [linkConversationId, setLinkConversationId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [setupProgress, setSetupProgress] = useState({});
  const [iteration, setIteration] = useState(null);
  const [iterationInput, setIterationInput] = useState(null);
  const record = records.find((item) => item.id === selectedId);
  const recordEntries = entriesOf(record);
  const visible = records.filter((item) => item.archived === archived);
  const creationProjectIds = projectId ? [projectId] : createProjectIds;
  const creationProjectId = creationProjectIds[0];
  const recordProjectIds = record?.projectIds?.length ? record.projectIds : [record?.projectId || projectId].filter(Boolean);
  const repositoryProjectIds = creating ? creationProjectIds : recordProjectIds;
  const repositoryProjectKey = repositoryProjectIds.join(',');
  const currentSetupProgress = record ? setupProgress[record.id] : null;
  const refresh = async () => setRecords(await window.agent.listRequirements(projectId));
  useEffect(() => {
    if (!window.agent.onRequirementSetupProgress) return undefined;
    return window.agent.onRequirementSetupProgress((progress) => {
      if (!progress?.requirementId) return;
      setSetupProgress((current) => ({ ...current, [progress.requirementId]: progress }));
    });
  }, []);
  useEffect(() => {
    if (projectId) return;
    setCreateProjectIds((current) => current.length ? current.filter((id) => projects.some((item) => item.id === id)) : projects[0] ? [projects[0].id] : []);
  }, [projectId, projects]);
  useEffect(() => {
    let cancelled = false;
    setRepositories([]);
    setRepositoryPaths([]);
    setRepositorySettings({});
    if (!repositoryProjectKey) return undefined;
    window.agent.listRequirementRepositories(repositoryProjectKey.split(',')).then((items) => {
      if (cancelled) return;
      setRepositories(items);
      setRepositoryPaths(items.length === 1 ? [items[0].path] : []);
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [repositoryProjectKey]);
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
  useEffect(() => {
    if (!creating || boardTasks.length || boardLoading) return undefined;
    let cancelled = false;
    setBoardLoading(true); setBoardError('');
    window.agent.taskBoard.list().then((result) => {
      if (!result.ok) throw new Error(result.error);
      if (!cancelled) setBoardTasks(boardRequirementOptions(result.data.tasks));
    }).catch((failure) => { if (!cancelled) setBoardError(failure.message); })
      .finally(() => { if (!cancelled) setBoardLoading(false); });
    return () => { cancelled = true; };
  }, [creating, projectId]);
  useEffect(() => {
    if (!creating) return undefined;
    let cancelled = false;
    window.agent.listConversations().then((items) => {
      if (!cancelled) setConversations(items || []);
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [creating]);
  function select(item) {
    setError(''); setCreating(false); setSelectedId(item.id); setMode(BRANCH.NEW); setAdding(false); setIteration(null); setIterationInput(null);
    const entries = entriesOf(item);
    setRepositoryPaths(!entries.length && repositories.length === 1 ? [repositories[0].path] : []);
    setRepositorySettings({});
    setBranch(item.branch || `${item.type}/${item.title.replace(/[\s~^:?*[\\/]+/g, '-')}`);
  }
  async function openIteration(currentRecord, item) {
    setIteration({ cwd: item.cwd, current: '', branches: [], remoteBranches: [], clean: null, loading: true, error: '' });
    try {
      const result = await window.agent.listRequirementBranches(currentRecord.projectId, currentRecord.id, item.cwd);
      setIteration((state) => state?.cwd === item.cwd ? { ...state, ...result, loading: false } : state);
    } catch (failure) {
      setIteration((state) => state?.cwd === item.cwd ? { ...state, loading: false, error: failure.message } : state);
    }
  }
  async function switchIteration(currentRecord, item, branch) {
    if (!branch || busy) return;
    setBusy(true);
    try {
      const updated = await window.agent.switchRequirementBranch(currentRecord.projectId, currentRecord.id, item.cwd, branch);
      await refresh();
      message.success(`已切换并绑定 ${updated.branch}`);
    } catch (failure) {
      message.error(failure.message);
    } finally { setBusy(false); }
  }
  function iterationMenuItems(item) {
    const state = iteration?.cwd === item.cwd ? iteration : null;
    if (!state || state.loading) return [{ key: '__loading__', label: '读取分支…', disabled: true }];
    if (state.error) return [{ key: '__error__', label: state.error, disabled: true }];
    const dirty = state.clean === false;
    const localNames = new Set(state.branches || []);
    const remoteOnly = (state.remoteBranches || []).filter((name) => !localNames.has(name.split('/').slice(1).join('/')));
    const items = [];
    if (dirty) items.push({ key: '__dirty__', label: '有未提交改动，请先提交或暂存', disabled: true });
    if (localNames.size) items.push({ type: 'group', label: '本地分支', children: [...localNames].map((name) => ({ key: name, label: name, disabled: dirty || name === state.current })) });
    if (remoteOnly.length) items.push({ type: 'group', label: '远程分支（自动创建本地跟踪分支）', children: remoteOnly.map((name) => ({ key: name, label: name, disabled: dirty })) });
    if (!localNames.size && !remoteOnly.length) items.push({ key: '__empty__', label: '没有可切换分支', disabled: true });
    return items;
  }
  function openIterationInput(currentRecord) {
    setIterationInput({ projectId: currentRecord.projectId, recordId: currentRecord.id, type: currentRecord.type, value: `${currentRecord.type}/`, loading: false, error: '' });
  }
  async function submitIteration() {
    const target = iterationInput;
    const branch = target?.value?.trim();
    if (!target || !branch || target.loading) return;
    setIterationInput((state) => state ? { ...state, loading: true, error: '' } : state);
    try {
      const result = await window.agent.createRequirementIteration(target.projectId, target.recordId, branch);
      await refresh();
      setIterationInput(null);
      const created = result.switched?.filter((item) => item.created).length || 0;
      const parts = [];
      if (result.switched?.length) parts.push(`已切换 ${result.switched.length} 个仓库到 ${branch}${created ? `（新建 ${created} 个）` : ''}`);
      if (result.skipped?.length) parts.push(`跳过 ${result.skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`);
      if (result.failed?.length) parts.push(`失败 ${result.failed.map((item) => `${item.name}（${item.reason}）`).join('、')}`);
      const text = parts.join('；') || '没有仓库需要切换';
      if (result.failed?.length) message.error(text);
      else if (result.skipped?.length) message.warning(text);
      else message.success(text);
    } catch (failure) {
      setIterationInput((state) => state ? { ...state, loading: false, error: failure.message } : state);
    }
  }
  function changeRepositories(paths) {
    setRepositoryPaths(paths);
    setRepositorySettings((current) => Object.fromEntries(paths.map((repoPath) => [repoPath, current[repoPath] || { branch, mode }])));
  }
  function updateRepository(repoPath, patch) {
    setRepositorySettings((current) => ({ ...current, [repoPath]: { branch, mode, ...current[repoPath], ...patch } }));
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
      ? await window.agent.openRequirement(record.projectId, id)
      : await window.agent.openRequirementOverview(projectId);
    if (!result?.ok) throw new Error(result?.error || '无法打开 VS Code');
    if (result.unavailable?.length) message.warning(`以下需求目录异常，未加入总览：${result.unavailable.map((item) => item.title).join('、')}`);
  }
  const restoring = !!record && !record.ready && recordEntries.length > 0;
  const configuring = !!record && !record.archived && (adding || !record.ready && !recordEntries.length);
  const configs = repositoryPaths.map((repoPath) => ({ repoPath, branch, mode, ...repositorySettings[repoPath] }));
  const configValid = configs.length > 0 && configs.every((item) => item.branch?.trim());
  const availableToAdd = repositories.filter((item) => !recordEntries.some((entry) => entry.repoPath === item.path));
  const canLinkCurrent = !!currentConv && !currentConv.requirementId && !currentConv.selfDev && !currentConv.globalEntry;
  const linkableConversations = conversations.filter((item) => !item.requirementId && !item.selfDev && !item.globalEntry);
  const content = <><Spin spinning={busy}>
      <Flex vertical gap={12}>
        <Flex justify="space-between" gap={8} wrap>
          <Radio.Group value={archived} onChange={({ target }) => { setArchived(target.value); setCreating(false); setSelectedId(null); setAdding(false); setError(''); }} options={[{ label: '进行中', value: false }, { label: '已归档', value: true }]} />
          <Flex gap={8}>
            {projectId && <Button title="在 VS Code 多目录窗口中查看所有进行中的开发工作区" disabled={busy || !records.some((item) => item.ready && !item.archived)} onClick={() => run(() => openWorkspace())}>打开项目总览</Button>}
            <Button onClick={() => { setCreating(true); setSelectedId(null); setArchived(false); setLinkConversationId(canLinkCurrent ? currentConv.id : null); setError(''); }}>新建需求</Button>
          </Flex>
        </Flex>
        {creating ? <Flex vertical gap={8}>
          {!projectId && <Select
            aria-label="需求关联项目"
            mode="multiple"
            showSearch
            optionFilterProp="label"
            value={creationProjectIds}
            onChange={setCreateProjectIds}
            options={projects.map((item) => ({ value: item.id, label: item.name || item.id }))}
            placeholder="选择一个或多个关联项目"
          />}
          <Select
            aria-label="从个人任务看板选择需求"
            showSearch
            allowClear
            optionFilterProp="label"
            loading={boardLoading}
            value={boardTaskKey || undefined}
            placeholder="从个人任务看板选择（可选）"
            notFoundContent={boardError || '暂无可选择的看板需求'}
            options={boardTasks.map((task) => ({ value: task.key, label: `${task.requirementName}${task.requirementCode ? ` · ${task.requirementCode}` : ''}` }))}
            onChange={(value) => {
              setBoardTaskKey(value || '');
              const task = boardTasks.find((item) => item.key === value);
              if (task) setTitle(task.requirementName);
            }}
          />
          <Select
            aria-label="关联已有会话"
            showSearch
            allowClear
            optionFilterProp="label"
            value={linkConversationId || undefined}
            onChange={(value) => setLinkConversationId(value || null)}
            placeholder="关联已有会话（可选）"
            options={linkableConversations.map((item) => ({ value: item.id, label: item.alias || item.title }))}
          />
          <Flex gap={8}>
            <Select aria-label="需求类型" value={type} onChange={setType} options={[{ value: TYPE.FEATURE, label: '需求' }, { value: TYPE.FIX, label: '缺陷' }]} />
            <Input placeholder="需求名称" maxLength={120} value={title} onChange={({ target }) => setTitle(target.value)} />
            <Button type="primary" disabled={!title.trim() || !creationProjectId} onClick={() => run(async () => {
              const boardTask = boardTasks.find((item) => item.key === boardTaskKey);
              const conversationId = linkConversationId || undefined;
              const item = boardTask
                ? await window.agent.createRequirementFromTask(creationProjectId, boardTask, title, conversationId, creationProjectIds)
                : await window.agent.createRequirement(creationProjectId, title, type, conversationId, creationProjectIds);
              if (conversationId === useStore.getState().currentConvId) await useStore.getState().reloadCurrent();
              await useStore.getState().refreshConvs();
              await refresh(); setTitle(''); setBoardTaskKey(''); setLinkConversationId(null); select(item);
            })}>创建</Button>
          </Flex>
          <Typography.Text type="secondary">关联后保留所选会话的聊天记录，并将后续执行切换到该需求。</Typography.Text>
        </Flex> : null}
        {!visible.length && !creating && <Empty description="暂无需求" />}
        <Flex vertical gap={4} style={{ maxHeight: 230, overflowY: 'auto' }}>
          {visible.map((item) => <Button key={item.id} aria-label={`查看需求 ${item.title}`} type={item.id === selectedId ? 'default' : 'text'} onClick={() => select(item)} style={{ justifyContent: 'flex-start' }}>
            <Typography.Text ellipsis>{item.title}</Typography.Text>
            {!projectId && (item.projectIds || [item.projectId]).map((id) => <Tag key={id}>{projects.find((project) => project.id === id)?.name || id}</Tag>)}
            {entriesOf(item).length > 0 && <Typography.Text type="secondary" ellipsis>{entriesOf(item).length} 个仓库</Typography.Text>}
            <Tag>{item.executing ? '运行中' : item.waiting ? '等待执行' : item.archived ? '已归档' : item.ready ? '可开发' : '待开发'}</Tag>
            {item.clean === false && <Tag color="gold">有改动</Tag>}
          </Button>)}
        </Flex>
        {record && !creating && <>
          <Typography.Text strong>{record.title}</Typography.Text>
          <Select
            aria-label="编辑需求关联项目"
            mode="multiple"
            showSearch
            optionFilterProp="label"
            value={recordProjectIds}
            onChange={(value) => run(async () => {
              const item = await window.agent.updateRequirementProjects(record.projectId, record.id, value);
              await refresh();
              return item;
            })}
            options={projects.map((item) => ({ value: item.id, label: item.name || item.id, disabled: item.id === record.projectId }))}
            placeholder="选择一个或多个关联项目"
          />
          {record.error && <Alert type="warning" title={record.error} />}
          {recordEntries.length > 0 && <Flex vertical gap={4}>
            {recordEntries.map((item) => <Flex key={item.repoPath || item.cwd} align="center" gap={8} wrap>
              <Typography.Text>{item.name || repositories.find((repo) => repo.path === item.repoPath)?.name || '仓库'}</Typography.Text>
              <Typography.Text type="secondary" title={`需求工作目录：${item.cwd}`}><BranchesOutlined /> {item.branch}</Typography.Text>
              {!record.archived && record.ready && <Dropdown
                trigger={['click']}
                disabled={record.branchBusy || busy}
                onOpenChange={(open) => {
                  if (open) openIteration(record, item);
                  else setIteration((state) => state?.cwd === item.cwd ? null : state);
                }}
                menu={{
                  items: iterationMenuItems(item),
                  selectedKeys: [item.branch],
                  onClick: ({ key }) => { if (!String(key).startsWith('__')) switchIteration(record, item, key); },
                }}
              ><Button size="small" title="选择分支后立即切换并绑定，无需手动切分支">切换分支 <DownOutlined /></Button></Dropdown>}
              {item.currentBranch && item.currentBranch !== item.branch && <Popconfirm
                key={item.currentBranch}
                title={`将 ${item.name} 的绑定从 ${item.branch} 改为 ${item.currentBranch}？`}
                description="只更新此仓库的需求绑定，保留原会话和工作目录，不修改任何文件。"
                okText="确认绑定" cancelText="取消"
                onConfirm={() => run(async () => {
                  const result = await window.agent.bindRequirementCurrentBranch(record.projectId, record.id, item.cwd, item.currentBranch);
                  await refresh(); message.success(`已绑定 ${item.currentBranch}`); return result;
                })}
              ><Button size="small" disabled={record.bindBusy}>绑定当前分支：{item.currentBranch}</Button></Popconfirm>}
              {!record.archived && record.ready && recordEntries.length > 1 && <Popconfirm title="移除前会检查未提交文件；本地分支和提交保留。" onConfirm={() => run(async () => {
                const result = await window.agent.removeRequirementRepository(record.projectId, record.id, item.repoPath);
                await refresh(); return result;
              })}><Button size="small">移除仓库</Button></Popconfirm>}
            </Flex>)}
          </Flex>}
          {restoring && <Typography.Text type="secondary">从保留的各仓库分支恢复工作目录</Typography.Text>}
          {currentSetupProgress && (busy || !record.ready) && <RequirementSetupProgress progress={currentSetupProgress} />}
          {configuring && <>
            {repositories.length === 0
              ? <Alert type="error" title="项目目录不是 Git 仓库，也没有找到可用的子仓库，无法创建开发工作区" />
              : (adding ? availableToAdd.length > 1 : repositories.length > 1) ? <Flex gap={8} align="center">
                <Typography.Text>目标仓库</Typography.Text>
                <Select aria-label="目标仓库" mode="multiple" style={{ flex: 1 }} value={repositoryPaths} onChange={changeRepositories} placeholder="可选择一个或多个仓库" options={(adding ? availableToAdd : repositories).map((item) => ({ value: item.path, label: repositoryLabel(item) }))} />
              </Flex> : <Typography.Text type="secondary">目标仓库：{repositoryLabel((adding ? availableToAdd : repositories)[0])}</Typography.Text>}
            {configs.map((item) => {
              const repository = repositories.find((repo) => repo.path === item.repoPath);
              return <Flex key={item.repoPath} vertical gap={6} style={{ border: '1px solid rgba(128,128,128,.25)', borderRadius: 6, padding: 10 }}>
                <Typography.Text strong>{repository ? repositoryLabel(repository) : item.repoPath}</Typography.Text>
                <Radio.Group value={item.mode} onChange={({ target }) => updateRepository(item.repoPath, { mode: target.value })} options={[{ value: BRANCH.NEW, label: '新分支（基于 origin/master）' }, { value: BRANCH.EXISTING, label: '已有本地分支' }]} />
                <Input aria-label={`${repositoryLabel(repository)}分支名称`} value={item.branch} onChange={({ target }) => updateRepository(item.repoPath, { branch: target.value })} placeholder="输入该仓库的分支名称" />
              </Flex>;
            })}
          </>}
          <Flex gap={8} wrap>
            {!record.archived && (!record.ready || adding) && <Button type="primary" disabled={restoring ? false : !configValid} onClick={() => run(async () => {
              const item = await window.agent.startRequirement(record.projectId, record.id, branch, mode, restoring ? undefined : configs);
              await refresh();
              if (adding) setAdding(false);
              else if (item.activatedConversationIds?.length) {
                const conversationId = item.activatedConversationIds.includes(currentConv?.id) ? currentConv.id : item.activatedConversationIds[0];
                await onOpen(conversationId);
              } else await onSelect(item);
              return item;
            })}>{adding ? '添加仓库' : restoring ? '恢复开发' : '开始开发'}</Button>}
            {!record.archived && record.ready && !adding && <Button
              title="填写新分支名，一次切换该需求下所有仓库"
              disabled={record.branchBusy || busy}
              onClick={() => openIterationInput(record)}
            >一键切换所有仓库</Button>}
            {!record.archived && record.ready && !adding && <Button disabled={!!record.error || availableToAdd.length === 0} onClick={() => {
              setAdding(true); setRepositoryPaths(availableToAdd.length === 1 ? [availableToAdd[0].path] : []); setRepositorySettings({}); setError('');
            }}>添加仓库</Button>}
            {adding && <Button onClick={() => { setAdding(false); setRepositoryPaths([]); setError(''); }}>取消添加</Button>}
            {!record.archived && !adding && <Button disabled={!!record.error} type={record.ready ? 'primary' : 'default'} onClick={() => run(() => onSelect(record))}>{record.ready ? '新建开发会话' : '仅讨论方案'}</Button>}
            {!record.archived && record.ready && <Button title="在 VS Code 独立窗口中打开此需求" disabled={!!record.error || busy} onClick={() => run(() => openWorkspace(record.id))}>打开此需求（独立窗口）</Button>}
            <Button onClick={() => run(async () => {
              const item = await window.agent.archiveRequirement(record.projectId, record.id, !archived);
              setSelectedId(null); await refresh(); return item;
            })}>{archived ? '恢复需求' : '归档需求'}</Button>
            <Popconfirm
              title={`删除需求「${record.title}」？`}
              description="关联会话将一并删除；干净的工作目录会释放，本地分支和提交保留。有改动或仍在使用时不会删除。"
              okText="删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => run(async () => {
                const result = await window.agent.deleteRequirement(record.projectId, record.id);
                setSelectedId(null); setAdding(false);
                await refresh();
                await onDelete?.(result);
                message.success('需求已删除');
                return result;
              })}
            ><Button danger>删除需求</Button></Popconfirm>
            {archived && record.ready && <Popconfirm title="请先关闭外部编辑器和终端，再释放本地目录；分支和会话将保留。" onConfirm={() => run(async () => {
              const item = await window.agent.releaseRequirement(record.projectId, record.id);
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
  <Modal
    open={!!iterationInput}
    title="新迭代：切换所有仓库分支"
    okText="创建并切换"
    cancelText="取消"
    onOk={submitIteration}
    onCancel={iterationInput?.loading ? undefined : () => setIterationInput(null)}
    okButtonProps={{ disabled: !iterationInput?.value?.trim() || iterationInput?.loading }}
    confirmLoading={iterationInput?.loading}
    closable={!iterationInput?.loading}
    maskClosable={!iterationInput?.loading}
  >
    <Flex vertical gap={10}>
      <Typography.Text type="secondary">输入新分支名，应用会在该需求下所有仓库基于最新 origin/master 创建或切换到该分支并更新绑定；有未提交改动的仓库会跳过。</Typography.Text>
      <Input
        autoFocus
        prefix={<BranchesOutlined />}
        value={iterationInput?.value || ''}
        onChange={({ target }) => setIterationInput((state) => state ? { ...state, value: target.value } : state)}
        onPressEnter={submitIteration}
        placeholder={`${iterationInput?.type || 'feature'}/新迭代`}
      />
      {iterationInput?.error && <Alert type="error" title={iterationInput.error} />}
    </Flex>
  </Modal>
  </>;
  if (inline) return content;
  return <Modal open title="项目需求" footer={null} onCancel={busy ? undefined : onClose} closable={!busy} maskClosable={!busy} width={720}>{content}</Modal>;
}
