import React, { useEffect, useState } from 'react';
import { Alert, App, Button, Dropdown, Flex, Input, Modal, Popconfirm, Radio, Select, Spin, Tag, Typography } from 'antd';
import { ArrowLeftOutlined, BranchesOutlined, DownOutlined, ExportOutlined, FolderOutlined, MoreOutlined, PlusOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { fmtTime } from '../utils/format.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';
import { openLink } from '../utils/openLink.js';
import { requirementEntriesOf, RequirementStatusTag } from '../utils/requirementRecords.jsx';
import RequirementSetupProgress from './RequirementSetupProgress.jsx';

const BRANCH = { NEW: 'new', EXISTING: 'existing' };
const TYPE_LABEL = { feature: '需求', fix: '缺陷' };
const repositoryLabel = (item) => (item ? String(item.relativePath || '').replace(/\/\.$/, '') || item.name || '' : '');
const XQ_URL = 'http://xq.5.jd.com/requirements?code=';

// 需求详情页：标题区放高频动作，仓库卡展示分支与状态，会话区收拢该需求下的所有会话。
export default function RequirementDetail({ id, onDeleted }) {
  const { message } = App.useApp();
  const convs = useStore((state) => state.convs);
  const currentConvId = useStore((state) => state.currentConvId);
  const runningByConv = useStore((state) => state.runningByConv);
  const taskStageById = useStore((state) => state.taskStageById);
  const [recordsLoaded, setRecordsLoaded] = useState(false);
  const records = useStore((state) => state.requirements);
  const [projects, setProjects] = useState([]);
  const [repositories, setRepositories] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [setupProgress, setSetupProgress] = useState({});
  const [iteration, setIteration] = useState(null);
  const [iterationInput, setIterationInput] = useState(null);
  const [adding, setAdding] = useState(false);
  const [configuringDev, setConfiguringDev] = useState(false);
  const [repositoryPaths, setRepositoryPaths] = useState([]);
  const [repositorySettings, setRepositorySettings] = useState({});
  const [mode, setMode] = useState(BRANCH.NEW);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => { useStore.getState().refreshRequirements().finally(() => setRecordsLoaded(true)); }, []);
  useEffect(() => { setAdding(false); setConfiguringDev(false); setError(''); setIteration(null); setIterationInput(null); }, [id]);
  useEffect(() => {
    if (!window.agent.onRequirementSetupProgress) return undefined;
    return window.agent.onRequirementSetupProgress((progress) => {
      if (progress?.requirementId === id) setSetupProgress((current) => ({ ...current, [id]: progress }));
    });
  }, [id]);
  useEffect(() => {
    window.agent.listProjects().then((result) => setProjects(result.projects || [])).catch((failure) => setError(failure.message));
  }, []);

  const record = records?.find((item) => item.id === id);
  const entries = requirementEntriesOf(record);
  const projectIds = record?.projectIds?.length ? record.projectIds : [record?.projectId].filter(Boolean);
  const projectKey = projectIds.join(',');
  useEffect(() => {
    setRepositories([]); setRepositoryPaths([]); setRepositorySettings({});
    if (!projectKey) return undefined;
    let cancelled = false;
    window.agent.listRequirementRepositories(projectKey.split(',')).then((items) => {
      if (cancelled) return;
      setRepositories(items);
      setRepositoryPaths(items.length === 1 ? [items[0].path] : []);
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [projectKey]);

  const run = async (operation) => {
    setBusy(true); setError('');
    try { return await operation(); } catch (failure) {
      setError(failure.message); message.error(failure.message);
    } finally { setBusy(false); }
  };
  const refresh = () => useStore.getState().refreshRequirements();
  const active = !record?.archived;
  const ready = !!record?.ready;
  const restoring = !!record && !ready && entries.length > 0;
  const configuring = !!record && active && (adding || configuringDev || !ready && !entries.length);
  const availableToAdd = repositories.filter((item) => !entries.some((entry) => entry.repoPath === item.path));
  const selectableRepositories = adding ? availableToAdd : repositories;
  const defaultBranch = `${record?.type || 'feature'}/${String(record?.title || '').replace(/[\s~^:?*[\\/]+/g, '-')}`;
  const configs = repositoryPaths.map((repoPath) => ({ repoPath, branch: defaultBranch, mode, ...repositorySettings[repoPath] }));
  const configValid = configs.length > 0 && configs.every((item) => item.branch?.trim());
  const conversations = convs.filter((conversation) => conversation.requirementId === id);

  async function startAdding() {
    setRepositoryPaths(availableToAdd.length === 1 ? [availableToAdd[0].path] : []);
    setRepositorySettings({}); setError(''); setAdding(true);
  }
  function startConfiguring() {
    const selected = entries.length
      ? repositories.filter((item) => entries.some((entry) => entry.repoPath === item.path)).map((item) => item.path)
      : repositories.length === 1 ? [repositories[0].path] : [];
    setRepositoryPaths(selected);
    setRepositorySettings(Object.fromEntries(entries.map((entry) => [entry.repoPath, {
      branch: entry.branch || defaultBranch,
      mode: entry.branchMode || BRANCH.EXISTING,
    }])));
    setError(''); setConfiguringDev(true);
  }
  function changeRepositories(paths) {
    setRepositoryPaths(paths);
    setRepositorySettings((current) => Object.fromEntries(paths.map((repoPath) => [repoPath, current[repoPath] || { branch: defaultBranch, mode }])));
  }
  function updateRepository(repoPath, patch) {
    setRepositorySettings((current) => ({ ...current, [repoPath]: { branch: defaultBranch, mode, ...current[repoPath], ...patch } }));
  }
  async function start() {
    const requestConfigs = restoring && !configuringDev && !adding ? undefined : configs;
    const item = await window.agent.startRequirement(record.projectId, record.id, defaultBranch, mode, requestConfigs);
    await refresh();
    setConfiguringDev(false);
    if (adding) setAdding(false);
    else if (item.activatedConversationIds?.length) {
      const conversationId = item.activatedConversationIds.includes(currentConvId) ? currentConvId : item.activatedConversationIds[0];
      await useStore.getState().openConv(conversationId);
    } else await newConversation();
    return item;
  }
  async function newConversation() {
    const conversation = await window.agent.createConversation(record.projectId, undefined, undefined, record.id);
    await useStore.getState().refreshConvs();
    await useStore.getState().openConv(conversation.id);
  }
  async function newDevConversation() {
    if (ready) return run(newConversation);
    if (!configuringDev) {
      startConfiguring();
      message.info(restoring ? '请确认要补全的仓库和分支，然后点「恢复开发」' : '请选择要开发的仓库和分支，然后点「开始开发」');
      return;
    }
    if (!configValid) {
      message.info('请选择要开发的仓库和分支，然后点「恢复开发」');
      return;
    }
    return run(start);
  }
  async function openIteration(entry) {
    setIteration({ cwd: entry.cwd, current: '', branches: [], remoteBranches: [], clean: null, loading: true, error: '' });
    try {
      const result = await window.agent.listRequirementBranches(record.projectId, record.id, entry.cwd);
      setIteration((state) => state?.cwd === entry.cwd ? { ...state, ...result, loading: false } : state);
    } catch (failure) {
      setIteration((state) => state?.cwd === entry.cwd ? { ...state, loading: false, error: failure.message } : state);
    }
  }
  function iterationMenuItems(entry) {
    const state = iteration?.cwd === entry.cwd ? iteration : null;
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
  async function submitIteration() {
    const branchName = iterationInput?.value?.trim();
    if (!branchName || iterationInput?.loading) return;
    setIterationInput((state) => state ? { ...state, loading: true, error: '' } : state);
    try {
      const result = await window.agent.createRequirementIteration(record.projectId, record.id, branchName);
      await refresh();
      setIterationInput(null);
      const created = result.switched?.filter((item) => item.created).length || 0;
      const parts = [];
      if (result.switched?.length) parts.push(`已切换 ${result.switched.length} 个仓库到 ${branchName}${created ? `（新建 ${created} 个）` : ''}`);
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
  async function remove() {
    const result = await window.agent.deleteRequirement(record.projectId, record.id);
    if (result.deletedConversationIds?.includes(currentConvId)) useStore.getState().backToInbox();
    await useStore.getState().refreshConvs();
    message.success('需求已删除');
    onDeleted?.();
  }

  if (!record) {
    return <div className="requirement-detail requirement-detail--empty">
      {recordsLoaded ? <Typography.Text type="secondary">需求不存在或已删除</Typography.Text> : <Spin />}
    </div>;
  }
  const currentSetupProgress = setupProgress[id];
  const menuItems = [
    { key: 'archive', label: record.archived ? '恢复需求' : '归档需求', disabled: busy, onClick: () => run(async () => {
      const item = await window.agent.archiveRequirement(record.projectId, record.id, !record.archived);
      if (!item.archived) message.success('需求已恢复');
      else if (item.keptWorkspaceDir) message.warning(`需求已归档，工作区已释放；该目录是 Git 仓库，未删除：${item.keptWorkspaceDir}`);
      else message.success('需求已归档，工作区已释放');
      return item;
    }) },
    { key: 'delete', label: '删除需求', danger: true, disabled: busy, onClick: () => setDeleting(true) },
  ];
  const renderConversation = (conversation) => (
    <div key={conversation.id} className={`conversation-row requirement-conversation-row${currentConvId === conversation.id ? ' is-selected' : ''}`}
      onClick={() => useStore.getState().openConv(conversation.id)}>
      <div className="conversation-row__content">
        <div className="conversation-row__title-line">
          <span className="conversation-row__title" title={conversation.alias || conversation.title}>{conversation.alias || conversation.title}</span>
          {conversation.discussionOnly ? <Tag className="conversation-row__tag">讨论</Tag> : <Tag className="conversation-row__tag" color="blue">开发</Tag>}
        </div>
        <div className="conversation-row__meta">
          <StatusBadge state={deriveState(!!runningByConv[conversation.id], conversation.lastStatus, conversation.manuallyDone, taskStageById[runningByConv[conversation.id]])} />
          <span className="conversation-row__time">{conversation.msgCount || 0} 条 · {fmtTime(conversation.updatedAt)}</span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="requirement-detail">
      <header className="requirement-detail__header">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={() => useStore.getState().closeRequirementView()} aria-label="返回收件箱" />
        <div className="requirement-detail__heading">
          <Flex align="center" gap={8} wrap>
            <Typography.Title level={4} className="requirement-detail__title" ellipsis>{record.title}</Typography.Title>
            <Tag>{TYPE_LABEL[record.type] || record.type}</Tag>
            <RequirementStatusTag record={record} />
            {record.clean === false ? <Tag color="gold">有改动</Tag> : null}
          </Flex>
          <Flex align="center" gap={8} wrap className="requirement-detail__meta">
            <Select
              aria-label="编辑需求关联项目"
              mode="multiple" size="small" showSearch optionFilterProp="label" variant="borderless" disabled={busy}
              value={projectIds} placeholder="关联项目"
              onChange={(value) => run(async () => { const item = await window.agent.updateRequirementProjects(record.projectId, record.id, value); await refresh(); return item; })}
              options={projects.map((item) => ({ value: item.id, label: item.name || item.id, disabled: item.id === record.projectId }))}
            />
            {record.boardTask?.requirementCode ? <Button type="link" size="small" onClick={() => openLink(`${XQ_URL}${encodeURIComponent(record.boardTask.requirementCode)}`)}>{record.boardTask.requirementCode}</Button> : null}
            {entries.length ? <Typography.Text type="secondary">{entries.length} 个仓库</Typography.Text> : null}
          </Flex>
        </div>
        <Flex gap={8} wrap className="requirement-detail__actions">
          {active && ready && !adding ? <Button type="primary" title="填写新分支名，一次切换该需求下所有仓库" disabled={record.branchBusy || busy} onClick={() => setIterationInput({ value: `${record.type}/`, loading: false, error: '' })}>一键切换所有仓库</Button> : null}
          {active && !ready && !adding ? <Button disabled={!!record.error || busy} onClick={() => run(newConversation)}>仅讨论方案</Button> : null}
          {active && ready && !adding ? <Button icon={<ExportOutlined />} title="在 VS Code 独立窗口中打开此需求" disabled={!!record.error || busy} onClick={() => run(async () => {
            const result = await window.agent.openRequirement(record.projectId, record.id);
            if (!result?.ok) throw new Error(result?.error || '无法打开 VS Code');
          })}>打开独立窗口</Button> : null}
          <Dropdown menu={{ items: menuItems }} disabled={busy}><Button icon={<MoreOutlined />} aria-label="更多操作" /></Dropdown>
        </Flex>
      </header>
      <Spin spinning={busy}>
        <Flex vertical gap={16} className="requirement-detail__body">
          {error ? <Alert type="error" title={error} closable onClose={() => setError('')} /> : null}
          {record.error ? <Alert type="warning" title={record.error} /> : null}
          {restoring ? <Typography.Text type="secondary">{record.archived ? '需求已归档，工作区已释放；恢复需求后可重新创建工作目录' : `已保留 ${entries.length} 个仓库，可补全其他关联仓库后继续开发`}</Typography.Text> : null}
          {currentSetupProgress && (busy || !ready || currentSetupProgress.status !== 'success') ? <RequirementSetupProgress progress={currentSetupProgress} /> : null}
          {configuring ? (
            <section className="requirement-detail__section">
              <Flex align="center" gap={8} wrap className="requirement-detail__section-head">
                <Typography.Text strong>{adding ? '添加仓库' : restoring ? '恢复并补全开发工作区' : '配置开发工作区'}</Typography.Text>
                {repositories.length === 0 ? <Alert type="error" title="项目目录不是 Git 仓库，也没有找到可用的子仓库，无法创建开发工作区" /> : null}
              </Flex>
              {selectableRepositories.length > 1 ? <Flex gap={8} align="center">
                <Typography.Text>目标仓库</Typography.Text>
                <Select aria-label="目标仓库" mode="multiple" style={{ flex: 1 }} value={repositoryPaths} onChange={changeRepositories} placeholder="可选择一个或多个仓库"
                  options={selectableRepositories.map((item) => ({ value: item.path, label: repositoryLabel(item) }))} />
              </Flex> : selectableRepositories.length ? <Typography.Text type="secondary">目标仓库：{repositoryLabel(selectableRepositories[0])}</Typography.Text> : null}
              {configs.map((item) => {
                const repository = repositories.find((repo) => repo.path === item.repoPath);
                return <Flex key={item.repoPath} vertical gap={6} className="requirement-repo-config">
                  <Typography.Text strong>{repository ? repositoryLabel(repository) : item.repoPath}</Typography.Text>
                  <Radio.Group value={item.mode} onChange={({ target }) => updateRepository(item.repoPath, { mode: target.value })}
                    options={[{ value: BRANCH.NEW, label: '新分支（基于 origin/master）' }, { value: BRANCH.EXISTING, label: '已有本地分支' }]} />
                  <Input aria-label={`${repository ? repositoryLabel(repository) : '仓库'}分支名称`} value={item.branch} onChange={({ target }) => updateRepository(item.repoPath, { branch: target.value })} placeholder="输入该仓库的分支名称" />
                </Flex>;
              })}
              <Flex gap={8}>
                {!record.archived && (!ready || adding) ? <Button type="primary" disabled={!configValid} onClick={() => run(start)}>{adding ? '添加仓库' : restoring ? '恢复开发' : '开始开发'}</Button> : null}
                {adding ? <Button onClick={() => { setAdding(false); setRepositoryPaths([]); setError(''); }}>取消添加</Button> : null}
              </Flex>
            </section>
          ) : null}
          {!configuring && entries.length ? (
            <section className="requirement-detail__section">
              <Flex justify="space-between" align="center" gap={8} className="requirement-detail__section-head">
                <Typography.Text strong>仓库与分支</Typography.Text>
                <Flex align="center" gap={8}>
                  {active && !ready && availableToAdd.length ? <Typography.Text type="secondary">还有 {availableToAdd.length} 个关联仓库未加入</Typography.Text> : null}
                  {active ? <Button size="small" disabled={!!record.error || (ready && availableToAdd.length === 0)} onClick={ready ? startAdding : startConfiguring}>{ready ? '添加仓库' : '补全仓库'}</Button> : null}
                </Flex>
              </Flex>
              <div className="requirement-repo-list">
                {entries.map((entry) => {
                  const repository = repositories.find((repo) => repo.path === entry.repoPath);
                  const label = repository?.name || entry.name || '仓库';
                  return (
                    <div key={entry.repoPath || entry.cwd} className="requirement-repo-card">
                      <Flex align="center" gap={8} wrap className="requirement-repo-card__head">
                        <FolderOutlined className="requirement-repo-card__icon" />
                        <Typography.Text strong>{label}</Typography.Text>
                        <Tag icon={<BranchesOutlined />} className="requirement-repo-card__branch" title={entry.cwd}>{entry.branch}</Tag>
                        {entry.currentBranch && entry.currentBranch !== entry.branch ? <Tag color="warning" title="工作目录实际检出的分支与需求绑定不一致">当前 {entry.currentBranch}</Tag> : null}
                        {entry.setupError ? <Tag color="gold" title={entry.setupError}>依赖安装失败，不影响开发</Tag> : null}
                        <span className="requirement-repo-card__spacer" />
                        {entry.currentBranch && entry.currentBranch !== entry.branch ? <Popconfirm
                          title={`将 ${label} 的绑定改为 ${entry.currentBranch}？`}
                          description="只更新此仓库的需求绑定，保留原会话和工作目录，不修改任何文件。"
                          okText="确认绑定" cancelText="取消"
                          onConfirm={() => run(async () => { await window.agent.bindRequirementCurrentBranch(record.projectId, record.id, entry.cwd, entry.currentBranch); await refresh(); message.success(`已绑定 ${entry.currentBranch}`); })}
                        ><Button size="small" disabled={record.bindBusy}>绑定当前分支</Button></Popconfirm> : null}
                        {active && ready ? <Dropdown trigger={['click']} disabled={record.branchBusy || busy}
                          onOpenChange={(open) => { if (open) openIteration(entry); else setIteration((state) => state?.cwd === entry.cwd ? null : state); }}
                          menu={{ items: iterationMenuItems(entry), selectedKeys: [entry.branch], onClick: ({ key }) => { if (!String(key).startsWith('__')) run(async () => {
                            const updated = await window.agent.switchRequirementBranch(record.projectId, record.id, entry.cwd, key);
                            await refresh(); message.success(`已切换并绑定 ${updated.branch}`);
                          }); } }}
                        ><Button size="small" title="选择分支后立即切换并绑定">切换分支 <DownOutlined /></Button></Dropdown> : null}
                        {active && ready && entries.length > 1 ? <Popconfirm title="移除前会检查未提交文件；本地分支和提交保留。" onConfirm={() => run(async () => { await window.agent.removeRequirementRepository(record.projectId, record.id, entry.repoPath); await refresh(); })}>
                          <Button size="small" type="text">移除</Button>
                        </Popconfirm> : null}
                      </Flex>
                      <Typography.Text type="secondary" className="requirement-repo-card__path" title={entry.cwd} ellipsis>{entry.cwd}</Typography.Text>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
          {!configuring ? (
            <section className="requirement-detail__section">
              <Flex justify="space-between" align="center" gap={8} className="requirement-detail__section-head">
                <Typography.Text strong>会话 <Typography.Text type="secondary">{conversations.length}</Typography.Text></Typography.Text>
                {active ? <Button size="small" type="primary" icon={<PlusOutlined />} disabled={!!record.error || busy} onClick={newDevConversation}>新建开发会话</Button> : null}
              </Flex>
              {conversations.length ? <div className="requirement-conversation-list">{conversations.map(renderConversation)}</div>
                : <Typography.Text type="secondary">{ready ? '还没有开发会话，新建一个开始开发' : '还没有讨论会话，新建一个先讨论方案'}</Typography.Text>}
            </section>
          ) : null}
        </Flex>
      </Spin>
      <Modal open={deleting} title={`删除需求「${record.title}」？`} okText="删除" cancelText="取消"
        okButtonProps={{ danger: true }} confirmLoading={busy} closable={!busy} maskClosable={!busy}
        onOk={() => run(remove)} onCancel={busy ? undefined : () => setDeleting(false)}>
        <Typography.Paragraph>关联会话将一并删除；干净的工作目录会释放，本地分支和提交保留。有改动或仍在使用时不会删除。</Typography.Paragraph>
      </Modal>
      <Modal open={!!iterationInput} title="一键切换所有仓库" okText="切换" cancelText="取消"
        onOk={submitIteration} onCancel={iterationInput?.loading ? undefined : () => setIterationInput(null)}
        okButtonProps={{ disabled: !iterationInput?.value?.trim() || iterationInput?.loading }} confirmLoading={iterationInput?.loading}
        closable={!iterationInput?.loading} maskClosable={!iterationInput?.loading}>
        <Flex vertical gap={10}>
          <Typography.Text type="secondary">输入分支名：本地或远程已存在的分支会直接切换，不存在才基于最新 origin/master 新建并绑定；有未提交改动的仓库会跳过。</Typography.Text>
          <Input autoFocus prefix={<BranchesOutlined />} value={iterationInput?.value || ''}
            onChange={({ target }) => setIterationInput((state) => state ? { ...state, value: target.value } : state)}
            onPressEnter={submitIteration} placeholder={`${record.type || 'feature'}/新迭代`} />
          {iterationInput?.error ? <Alert type="error" title={iterationInput.error} /> : null}
        </Flex>
      </Modal>
    </div>
  );
}
