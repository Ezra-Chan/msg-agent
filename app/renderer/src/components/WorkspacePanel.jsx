import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { App, Button, Dropdown, Input, Popconfirm, Space, Spin, Tag, Tooltip } from 'antd';
import { CloudDownloadOutlined, CloudUploadOutlined, DeleteOutlined, DownOutlined, RightOutlined, ReloadOutlined, CodeOutlined, BranchesOutlined, SearchOutlined, SyncOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';

const GIT_ACTION = Object.freeze({ FETCH: 'fetch', PULL: 'pull', PUSH: 'push', DISCARD_ALL: 'discardAll' });
const GIT_ACTION_SUCCESS = Object.freeze({
  [GIT_ACTION.FETCH]: '抓取完成',
  [GIT_ACTION.PULL]: '拉取完成',
  [GIT_ACTION.PUSH]: '推送完成',
  [GIT_ACTION.DISCARD_ALL]: '已丢弃全部改动',
});

// 改动状态 → 颜色/字样
const ST = {
  A: { c: '#10B981', t: '新增' },
  M: { c: '#F59E0B', t: '修改' },
  D: { c: '#EF4444', t: '删除' },
  R: { c: '#3B82F6', t: '重命名' },
};

function buildBranchMenuItems(info, search) {
  const query = search.trim().toLocaleLowerCase();
  const branches = (info?.branches || []).filter((branch) => branch.toLocaleLowerCase().includes(query));
  const remoteBranches = new Set(info?.remoteBranches || []);
  const localItems = branches.filter((branch) => !remoteBranches.has(branch)).map((branch) => ({ key: branch, label: branch }));
  const remoteItems = branches.filter((branch) => remoteBranches.has(branch)).map((branch) => ({ key: branch, label: branch }));
  return [
    ...(localItems.length ? [{ type: 'group', label: '本地分支', children: localItems }] : []),
    ...(localItems.length && remoteItems.length ? [{ type: 'divider' }] : []),
    ...(remoteItems.length ? [{ type: 'group', label: '远程分支', children: remoteItems }] : []),
    ...(!branches.length ? [{ key: '__empty__', label: '未找到匹配分支', disabled: true }] : []),
  ];
}

// 单文件 diff 逐行着色
function DiffView({ text }) {
  const lines = String(text || '').split('\n');
  return (
    <pre style={{ margin: 0, padding: '8px 10px', fontSize: 11.5, lineHeight: 1.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', background: 'var(--ant-color-fill-quaternary)', borderRadius: 6, overflowX: 'auto', maxHeight: 340, overflowY: 'auto' }}>
      {lines.map((ln, i) => {
        let color = 'var(--ant-color-text-secondary)';
        let bg = 'transparent';
        if (ln.startsWith('+') && !ln.startsWith('+++')) { color = '#10B981'; bg = 'rgba(16,185,129,.08)'; }
        else if (ln.startsWith('-') && !ln.startsWith('---')) { color = '#EF4444'; bg = 'rgba(239,68,68,.08)'; }
        else if (ln.startsWith('@@')) { color = '#06B6D4'; }
        else if (ln.startsWith('diff ') || ln.startsWith('index ') || ln.startsWith('+++') || ln.startsWith('---')) { color = 'var(--ant-color-text-quaternary)'; }
        return <div key={i} style={{ color, background: bg, whiteSpace: 'pre', minHeight: 16 }}>{ln || ' '}</div>;
      })}
    </pre>
  );
}

// 单个改动文件行(可点开看 diff)
function FileRow({ file, loadDiff }) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState(null);
  const [loading, setLoading] = useState(false);
  const st = ST[file.status] || ST.M;

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && diff === null && window.agent) {
      setLoading(true);
      const d = await loadDiff(file.path);
      setDiff(d || '(无内容)');
      setLoading(false);
    }
  }

  return (
    <div style={{ borderBottom: '1px solid var(--ant-color-split)' }}>
      <div onClick={toggle} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 4px', cursor: 'pointer', fontSize: 12 }}>
        <span style={{ color: 'var(--ant-color-text-quaternary)', fontSize: 10 }}>{open ? <DownOutlined /> : <RightOutlined />}</span>
        <Tag color={st.c} style={{ marginInlineEnd: 0, minWidth: 20, textAlign: 'center', padding: '0 4px', fontSize: 10 }}>{file.status}</Tag>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }} title={file.path}>{file.path}</span>
        {file.added ? <span style={{ color: '#10B981', flexShrink: 0 }}>+{file.added}</span> : null}
        {file.deleted ? <span style={{ color: '#EF4444', flexShrink: 0 }}>-{file.deleted}</span> : null}
      </div>
      {open ? (loading ? <div style={{ padding: 12, textAlign: 'center' }}><Spin size="small" /></div> : <div style={{ padding: '0 4px 8px' }}><DiffView text={diff} /></div>) : null}
    </div>
  );
}

function RepositoryGitActions({ repository, disabled, busyKey, onAction }) {
  const props = (action) => ({
    type: 'text', size: 'small', disabled,
    loading: busyKey === `${repository.cwd}:${action}`,
    onClick: (event) => { event.stopPropagation(); onAction(action, repository); },
  });
  return <span style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }} onClick={(event) => event.stopPropagation()}>
    <Tooltip title="抓取"><Button {...props(GIT_ACTION.FETCH)} icon={<SyncOutlined />} aria-label={`抓取${repository.name}远端仓库`} /></Tooltip>
    <Tooltip title="拉取"><Button {...props(GIT_ACTION.PULL)} icon={<CloudDownloadOutlined />} aria-label={`拉取${repository.name}仓库`} /></Tooltip>
    <Tooltip title="推送"><Button {...props(GIT_ACTION.PUSH)} icon={<CloudUploadOutlined />} aria-label={`推送${repository.name}仓库`} /></Tooltip>
    <Popconfirm
      title={`丢弃 ${repository.name} 当前所有改动？`}
      description="将执行 git reset --hard 和 git clean -fd，此操作不可撤销。"
      okText="确认丢弃"
      cancelText="取消"
      okButtonProps={{ danger: true }}
      onConfirm={() => onAction(GIT_ACTION.DISCARD_ALL, repository)}
    >
      <Tooltip title="丢弃全部改动"><Button {...props(GIT_ACTION.DISCARD_ALL)} onClick={(event) => event.stopPropagation()} danger icon={<DeleteOutlined />} aria-label={`丢弃${repository.name}全部改动`} /></Tooltip>
    </Popconfirm>
  </span>;
}

function RepositorySection({ repository, targetKey, loadDiff, disabled, gitActionBusy, onGitAction }) {
  const [expanded, setExpanded] = useState(false);
  const files = repository.files || [];
  return <div>
    <div
      onClick={() => files.length && setExpanded((value) => !value)}
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '6px 4px', cursor: files.length ? 'pointer' : 'default', fontSize: 12 }}
    >
      <span style={{ color: 'var(--ant-color-text-quaternary)', fontSize: 10, width: 10 }}>{files.length ? (expanded ? <DownOutlined /> : <RightOutlined />) : null}</span>
      <span style={{ color: 'var(--ant-color-text)', fontWeight: 600 }}>{repository.name}</span>
      <BranchesOutlined style={{ color: 'var(--ant-color-primary)' }} />
      <span>{repository.branch || '(游离)'}</span>
      {repository.ahead ? <Tooltip title="领先上游"><Tag color="green" style={{ marginInlineEnd: 0 }}>↑{repository.ahead}</Tag></Tooltip> : null}
      {repository.behind ? <Tooltip title="落后上游"><Tag color="orange" style={{ marginInlineEnd: 0 }}>↓{repository.behind}</Tag></Tooltip> : null}
      <span style={{ marginLeft: 'auto', color: files.length ? 'var(--ant-color-warning)' : 'var(--ant-color-text-quaternary)' }}>{files.length ? `${files.length} 个改动` : '无改动'}</span>
      <RepositoryGitActions repository={repository} disabled={disabled} busyKey={gitActionBusy} onAction={onGitAction} />
    </div>
    {expanded && files.length ? <div style={{ paddingLeft: 18 }}>
      {files.map((file) => <FileRow key={`${targetKey}:${repository.cwd}:${file.path}`} file={file} loadDiff={(filePath) => loadDiff(filePath, '', repository.cwd, repository.projectId)} />)}
    </div> : null}
  </div>;
}

// 工作区面板：支持已创建会话和新任务已选项目两种模式。
export default function WorkspacePanel({ convId, projectId, projectIds, workspaceMode }) {
  const { message } = App.useApp();
  const targetProjectIds = useMemo(() => {
    const values = Array.isArray(projectIds) && projectIds.length ? projectIds : (projectId ? [projectId] : []);
    return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
  }, [projectId, projectIds]);
  const primaryProjectId = targetProjectIds[0] || projectId;
  const projectMode = !convId && targetProjectIds.length > 0;
  const currentConv = useStore((s) => s.currentConv);
  const defaultWorkspaceOpener = useStore((s) => s.cfg?.defaultWorkspaceOpener || 'vscode');
  const running = useStore((s) => {
    if (convId) return !!s.runningByConv[convId];
    if (!targetProjectIds.length) return false;
    const selectedProjectIds = new Set(targetProjectIds);
    const runningTaskIds = new Set(Object.values(s.runningByConv).filter(Boolean));
    return Object.entries(s.liveProgress).some(([taskId, task]) => (
      runningTaskIds.has(taskId)
      && (selectedProjectIds.has(task.orchestration?.projectId) || (task.events || []).some((event) => (
        (event.stage === 'routed' && selectedProjectIds.has(event.detail?.projectId))
        || (event.stage === 'worker'
          && event.detail?.inner?.stage === 'routed'
          && selectedProjectIds.has(event.detail.inner.detail?.projectId))
      )))
    ));
  });
  const liveWorkspaceKey = useStore((s) => {
    const liveTask = Object.entries(s.liveProgress).find(([, task]) => task.convId === convId);
    const events = liveTask?.[1]?.events || [];
    const routedEvent = [...events].reverse().find((event) => (
      event.stage === 'routed' && event.detail?.projectId && event.detail.projectId !== '__general__'
    ));
    if (!routedEvent) return '';
    const workdirEvent = [...events].reverse().find((event) => event.detail?.workdir);
    return `${liveTask[0]}:${routedEvent.detail.projectId}:${workdirEvent?.detail.workdir || ''}`;
  });
  const targetKey = projectMode ? `project:${targetProjectIds.join(',')}:${workspaceMode || ''}` : `conversation:${convId || ''}`;
  const [infoState, setInfoState] = useState({ key: '', value: null });
  const info = infoState.key === targetKey ? infoState.value : null;
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [gitActionBusy, setGitActionBusy] = useState('');
  const [branchSearch, setBranchSearch] = useState('');
  const [openers, setOpeners] = useState([]);
  const refreshSeqRef = useRef(0);
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  const refresh = useCallback(async () => {
    if (targetKey !== targetKeyRef.current) return;
    const refreshSeq = ++refreshSeqRef.current;
    const refreshTargetKey = targetKey;
    if ((!convId && !targetProjectIds.length) || !window.agent) {
      setInfoState({ key: '', value: null });
      setLoading(false);
      return;
    }
    setLoading(true);
    const r = projectMode
      ? await window.agent.projectWorkspaceInfo(targetProjectIds.length > 1 ? targetProjectIds : primaryProjectId, workspaceMode)
      : await window.agent.workspaceInfo(convId);
    if (refreshSeq === refreshSeqRef.current && refreshTargetKey === targetKeyRef.current) {
      setInfoState({ key: refreshTargetKey, value: r });
      setLoading(false);
    }
  }, [convId, primaryProjectId, projectMode, targetKey, targetProjectIds, workspaceMode]);

  useEffect(() => {
    setExpanded(false);
    setBranchSearch('');
  }, [targetKey]);

  // 目标项目、会话数据、运行态或工作目录变化时重新加载
  useEffect(() => { refresh(); }, [refresh, currentConv, running, liveWorkspaceKey]);

  useEffect(() => {
    let active = true;
    window.agent?.workspaceOpeners?.().then((items) => {
      if (active) setOpeners(Array.isArray(items) ? items : []);
    });
    return () => { active = false; };
  }, []);

  // 应用重新获得焦点时，刷新当前 Git 工作区状态
  useEffect(() => {
    if (!info?.isRepo && (info?.repositories?.length || 0) < 2) return undefined;
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [info?.isRepo, info?.repositories?.length, refresh]);

  async function openWorkspace(openerId, event) {
    event?.stopPropagation?.();
    if (openerId === 'builtin') {
      window.dispatchEvent(new CustomEvent('code-workspace:open'));
      return;
    }
    const opener = openers.find((item) => item.id === openerId);
    const r = projectMode
      ? await window.agent.openProjectWorkspace(primaryProjectId, workspaceMode, openerId)
      : await window.agent.openWorkspace(convId, openerId);
    if (r && r.ok) message.success(openerId === 'folder' ? '已打开工作目录' : `已用${opener?.label || '应用'}打开`);
    else message.error((r && r.error) || '打开失败');
  }

  async function switchBranch(branch) {
    if (!branch || branch === info.branch || switchingBranch) return;
    setSwitchingBranch(true);
    try {
      const result = projectMode
        ? await window.agent.switchProjectWorkspaceBranch(primaryProjectId, workspaceMode, branch)
        : await window.agent.switchWorkspaceBranch(convId, branch);
      if (result && result.ok) {
        message.success(`已切换到 ${branch}`);
        await refresh();
        useStore.getState().requestFocus('composer');
      } else {
        message.error((result && result.error) || '切换分支失败');
      }
    } finally {
      setSwitchingBranch(false);
    }
  }

  async function runGitAction(action, successText, repository) {
    const repositoryCwd = repository?.cwd;
    const actionProjectId = repository?.projectId || primaryProjectId;
    const busyKey = `${repositoryCwd || ''}:${action}`;
    if (gitActionBusy) return;
    setGitActionBusy(busyKey);
    try {
      const result = projectMode
        ? await window.agent.projectWorkspaceGitAction(actionProjectId, workspaceMode, action)
        : await window.agent.workspaceGitAction(convId, action, undefined, repositoryCwd);
      if (!result?.ok) {
        message.error(result?.error || 'Git 操作失败');
        return;
      }
      message.success(repository ? `${repository.name}${successText}` : successText);
      if (result?.warning) message.warning(result.warning);
      await refresh();
      window.dispatchEvent(new CustomEvent('workspace-files-changed', { detail: { convId, projectId: primaryProjectId, projectIds: targetProjectIds } }));
    } finally {
      setGitActionBusy('');
    }
  }

  async function loadDiff(file, oldPath = '', repositoryCwd, repositoryProjectId) {
    return projectMode
      ? window.agent.projectWorkspaceFileDiff(repositoryProjectId || primaryProjectId, workspaceMode, file, oldPath)
      : window.agent.workspaceFileDiff(convId, file, oldPath, repositoryCwd);
  }

  if (!convId && !targetProjectIds.length) return null;

  const files = (info && info.files) || [];
  const repositories = info?.repositories || [];
  const repositoryChangeCount = repositories.reduce((total, repository) => total + (repository.files?.length || 0), 0);
  const isRepo = info && info.isRepo;
  const singleRepository = repositories.length === 1 ? repositories[0] : null;
  const branchSource = singleRepository || info;
  const branchFiles = singleRepository ? singleRepository.files || [] : files;
  const branches = (branchSource && branchSource.branches) || [];
  const branchMenuItems = buildBranchMenuItems(branchSource, branchSearch);
  const repoReady = !!isRepo || !!singleRepository?.isRepo;
  const actionRepository = singleRepository || undefined;
  const panelLoadDiff = singleRepository
    ? (file, oldPath) => loadDiff(file, oldPath, singleRepository.cwd, singleRepository.projectId)
    : loadDiff;
  const externalDefaultOpener = openers.find((opener) => opener.id === defaultWorkspaceOpener)
    || openers.find((opener) => opener.id === 'vscode')
    || openers[0];
  const defaultOpener = projectMode
    ? externalDefaultOpener
    : defaultWorkspaceOpener === 'builtin'
      ? { id: 'builtin', label: '内置编辑器' }
      : externalDefaultOpener || { id: 'builtin', label: '内置编辑器' };
  const openerItems = projectMode
    ? openers.map((opener) => ({ key: opener.id, label: opener.actionLabel || `用${opener.label}打开` }))
    : [
        { key: 'builtin', label: '用内置编辑器打开' },
        { type: 'divider' },
        ...openers.map((opener) => ({ key: opener.id, label: opener.actionLabel || `用${opener.label}打开` })),
      ];

  return (
    <div style={{ flexShrink: 0, borderBottom: '1px solid var(--ant-color-border)', background: 'var(--ant-color-bg-container)' }}>
      {/* 折叠栏 */}
      <div
        className="workspace-panel__toolbar"
        onClick={() => (repositories.length > 1 || (isRepo || singleRepository) && branchFiles.length) && setExpanded((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 16px', fontSize: 12, cursor: repositories.length > 1 || (isRepo || singleRepository) && branchFiles.length ? 'pointer' : 'default', color: 'var(--ant-color-text-secondary)' }}
      >
        {repositories.length > 1 ? <>
          <span style={{ color: 'var(--ant-color-text-quaternary)', fontSize: 10 }}>{expanded ? <DownOutlined /> : <RightOutlined />}</span>
          <span>{repositories.length} 个仓库</span>
          <span style={{ color: repositoryChangeCount ? 'var(--ant-color-warning)' : 'var(--ant-color-text-quaternary)' }}>{repositoryChangeCount ? `${repositoryChangeCount} 个改动` : '无改动'}</span>
        </> : (singleRepository || isRepo) ? (
          <>
            <span style={{ color: 'var(--ant-color-text-quaternary)', fontSize: 10 }}>{branchFiles.length ? (expanded ? <DownOutlined /> : <RightOutlined />) : <span style={{ display: 'inline-block', width: 10 }} />}</span>
            <BranchesOutlined style={{ color: 'var(--ant-color-primary)' }} />
            <Dropdown
              trigger={['click']}
              disabled={!!info.requirementId || loading || switchingBranch || !branches.length}
              onOpenChange={(open) => {
                if (!open) setBranchSearch('');
              }}
              popupRender={(menu) => (
                <div className="workspace-branch-dropdown">
                  <div
                    className="workspace-branch-dropdown__search"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Input
                      autoFocus
                      allowClear
                      size="small"
                      prefix={<SearchOutlined />}
                      placeholder="搜索分支"
                      value={branchSearch}
                      onChange={(event) => setBranchSearch(event.target.value)}
                      onKeyDown={(event) => event.stopPropagation()}
                    />
                  </div>
                  <div className="workspace-branch-dropdown__list">{menu}</div>
                </div>
              )}
              menu={{
                items: branchMenuItems,
                selectedKeys: branchSource?.branch ? [branchSource.branch] : [],
                onClick: ({ key, domEvent }) => {
                  domEvent.stopPropagation();
                  switchBranch(key);
                },
              }}
            >
              <Button
                type="text"
                size="small"
                loading={switchingBranch}
                onClick={(e) => e.stopPropagation()}
                style={{ height: 24, paddingInline: 4, fontWeight: 600 }}
              >
                {branchSource?.branch || '(游离)'} <DownOutlined />
              </Button>
            </Dropdown>
            {branchSource?.ahead ? <Tooltip title="领先上游"><Tag color="green" style={{ marginInlineEnd: 0 }}>↑{branchSource.ahead}</Tag></Tooltip> : null}
            {branchSource?.behind ? <Tooltip title="落后上游"><Tag color="orange" style={{ marginInlineEnd: 0 }}>↓{branchSource.behind}</Tag></Tooltip> : null}
            <span style={{ color: branchFiles.length ? 'var(--ant-color-warning)' : 'var(--ant-color-text-quaternary)' }}>
              {branchFiles.length ? `${branchFiles.length} 个改动` : '无改动'}
            </span>
          </>
        ) : (
          <span style={{ color: 'var(--ant-color-text-quaternary)' }}>{loading ? '加载中…' : (info ? '非 git 目录' : '')}</span>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {info && info.label ? <Tag style={{ marginInlineEnd: 0 }}>{info.label}</Tag> : null}
          {info?.error && <span style={{ color: 'var(--ant-color-error)' }}>{info.error}</span>}
          <Tooltip title={info && info.cwd ? info.cwd : ''}>
            <span onClick={(event) => event.stopPropagation()}>
              <Space.Compact className="workspace-opener-compact" size="small">
                <Button type="text" icon={<CodeOutlined />} disabled={!defaultOpener} onClick={(event) => openWorkspace(defaultOpener?.id, event)}>
                  {defaultOpener?.label || '无可用打开方式'}
                </Button>
                <Dropdown
                  trigger={['click']}
                  disabled={!openerItems.length}
                  menu={{
                    items: openerItems,
                    onClick: ({ key, domEvent }) => openWorkspace(key, domEvent),
                  }}
                >
                  <Button type="text" icon={<DownOutlined />} aria-label="选择工作区打开方式" />
                </Dropdown>
              </Space.Compact>
            </span>
          </Tooltip>
        </div>
        {repositories.length <= 1 ? <>
        <Tooltip title="抓取"><Button type="text" size="small" icon={<SyncOutlined />} disabled={loading || !repoReady} onClick={(e) => { e.stopPropagation(); runGitAction(GIT_ACTION.FETCH, '抓取完成', actionRepository); }} aria-label="抓取远端仓库" /></Tooltip>
        <Tooltip title="拉取"><Button type="text" size="small" icon={<CloudDownloadOutlined />} disabled={loading || !repoReady} onClick={(e) => { e.stopPropagation(); runGitAction(GIT_ACTION.PULL, '拉取完成', actionRepository); }} aria-label="拉取仓库" /></Tooltip>
        <Tooltip title="推送"><Button type="text" size="small" icon={<CloudUploadOutlined />} disabled={loading || !repoReady} onClick={(e) => { e.stopPropagation(); runGitAction(GIT_ACTION.PUSH, '推送完成', actionRepository); }} aria-label="推送仓库" /></Tooltip>
        <Popconfirm
          title="丢弃当前所有改动？"
          description="将执行 git reset --hard 和 git clean -fd，此操作不可撤销。"
          okText="确认丢弃"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          onConfirm={() => runGitAction(GIT_ACTION.DISCARD_ALL, '已丢弃全部改动', actionRepository)}
        >
          <Tooltip title="丢弃全部改动"><Button type="text" danger size="small" icon={<DeleteOutlined />} disabled={loading || !repoReady} onClick={(e) => e.stopPropagation()} aria-label="丢弃全部改动" /></Tooltip>
        </Popconfirm></> : null}
        <Tooltip title="刷新状态">
          <Button type="text" size="small" icon={<ReloadOutlined spin={loading} />} onClick={(e) => { e.stopPropagation(); refresh(); }} aria-label="刷新仓库状态" />
        </Tooltip>
      </div>

      {/* 展开：改动文件列表 */}
      {expanded && repositories.length > 1 ? <div style={{ maxHeight: 380, overflowY: 'auto', padding: '0 16px 8px' }}>
        {repositories.map((repository) => <RepositorySection
          key={repository.cwd}
          repository={repository}
          targetKey={targetKey}
          loadDiff={loadDiff}
          disabled={loading || !!gitActionBusy}
          gitActionBusy={gitActionBusy}
          onGitAction={(action, currentRepository) => runGitAction(action, GIT_ACTION_SUCCESS[action], currentRepository)}
        />)}
      </div> : expanded && (singleRepository || isRepo) && branchFiles.length ? (
        <div style={{ maxHeight: 380, overflowY: 'auto', padding: '0 16px 8px' }}>
          {branchFiles.map((f) => <FileRow key={`${targetKey}:${f.path}`} file={f} loadDiff={panelLoadDiff} />)}
        </div>
      ) : null}
    </div>
  );
}
