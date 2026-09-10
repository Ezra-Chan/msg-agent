import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Input, Collapse, Select, Button, Tag, Typography, App, Flex, Modal, Space } from 'antd';
import { StarOutlined, StarFilled, PlusOutlined, FolderOpenOutlined, DeleteOutlined } from '@ant-design/icons';

const { Text } = Typography;
function projectIdFromName(name, usedIds) {
  const baseId = String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
  let id = baseId;
  let suffix = 2;
  while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
  usedIds.add(id);
  return id;
}

const RUN_OPTS = [
  { value: '', label: '无（本地直接访问）' },
  { value: 'chenxin-proxy', label: 'JD 同域登录态代理' },
  { value: 'devLogin', label: 'devLogin 登录态' },
  { value: 'mock', label: 'mock 数据' },
];

// 单个项目的编辑表单(展开后显示)
function editorPatchFromProject(project) {
  return {
    name: project.name || '',
    description: project.description || '',
    keywords: (project.keywords || []).join(', '),
    runAccess: project.runAccess || '',
    platform: project.platform || '',
    path: project.path || '',
    backupPath: project.backupPath || '',
  };
}

function ProjectEditor({ p, initialPatch, onPatchChange }) {
  const [name, setName] = useState(initialPatch.name);
  const [desc, setDesc] = useState(initialPatch.description);
  const [kw, setKw] = useState(initialPatch.keywords);
  const [run, setRun] = useState(initialPatch.runAccess);
  const [platform, setPlatform] = useState(initialPatch.platform);
  const [projectPath, setProjectPath] = useState(initialPatch.path);
  const [backupPath, setBackupPath] = useState(initialPatch.backupPath);
  const patch = { name, description: desc, keywords: kw, runAccess: run, platform, path: projectPath, backupPath };

  useEffect(() => {
    onPatchChange(patch);
  }, [name, desc, kw, run, platform, projectPath, backupPath]);

  async function pickProjectPath() {
    const selected = await window.agent.pickProjectDir();
    if (selected) setProjectPath(selected);
  }

  async function pickBackupPath() {
    const selected = await window.agent.pickProjectDir();
    if (selected) setBackupPath(selected);
  }

  const L = ({ children }) => <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', display: 'block', marginTop: 8, marginBottom: 2 }}>{children}</Text>;

  return (
    <div>
      <L>项目目录</L>
      <Space.Compact block>
        <Input value={projectPath} onChange={(e) => setProjectPath(e.target.value)} allowClear placeholder="选择或输入项目目录" />
        <Button icon={<FolderOpenOutlined />} onClick={pickProjectPath}>选择</Button>
      </Space.Compact>
      <L>项目副本路径（可选）</L>
      <Space.Compact block>
        <Input value={backupPath} onChange={(e) => setBackupPath(e.target.value)} allowClear placeholder="选择或输入项目副本目录" />
        <Button icon={<FolderOpenOutlined />} onClick={pickBackupPath}>选择</Button>
      </Space.Compact>
      <L>项目名（列表/路由显示用；留空则取描述开头的【名字】或 id）</L>
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={p.id} />
      <L>描述</L>
      <Input.TextArea value={desc} onChange={(e) => setDesc(e.target.value)} autoSize={{ minRows: 2, maxRows: 5 }} />
      <L>关键词（逗号分隔，影响路由匹配）</L>
      <Input value={kw} onChange={(e) => setKw(e.target.value)} />
      <L>运行方式</L>
      <Select value={run} onChange={setRun} options={RUN_OPTS} style={{ width: '100%' }} />
      <L>特殊平台（可选）</L>
      <Input value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder="如 speedloop" />
      <div style={{ fontSize: 12, color: 'var(--ant-color-text-tertiary)', margin: '10px 0 8px' }}>需求与对应功能分支不用在这里填——直接在对话里说「在 feature/xxx 上做 YY」，会自动记住并在下次相关任务时切到对应分支。</div>
      <div style={{ fontSize: 12, color: 'var(--ant-color-warning)', margin: '8px 0' }}>改描述/关键词会影响路由匹配，谨慎修改</div>
    </div>
  );
}

// 新建项目弹窗：选目录→自动填 id(目录名,可改)+描述+关键词
export function NewProjectModal({ open, existingIds, onClose, onCreated }) {
  const { message } = App.useApp();
  const [dir, setDir] = useState('');
  const [id, setId] = useState('');
  const [desc, setDesc] = useState('');
  const [kw, setKw] = useState('');
  const [run, setRun] = useState('');
  const [platform, setPlatform] = useState('');
  const [saving, setSaving] = useState(false);

  function reset() { setDir(''); setId(''); setDesc(''); setKw(''); setRun(''); setPlatform(''); setSaving(false); }

  async function pickDir() {
    const p = await window.agent.pickProjectDir();
    if (!p) return;
    setDir(p);
    const base = p.split(/[\\/]+/).filter(Boolean).pop() || '';
    if (!id.trim()) setId(base); // 仅当用户还没手改过 id 时自动填
  }

  const idErr = (() => {
    const v = id.trim();
    if (!v) return '';
    if (!/^[a-zA-Z0-9_-]+$/.test(v)) return 'id 只能含字母/数字/下划线/连字符';
    if (existingIds.includes(v)) return `id「${v}」已存在`;
    return '';
  })();
  const canSubmit = dir.trim() && id.trim() && !idErr;

  async function submit() {
    if (!canSubmit) return;
    setSaving(true);
    const res = await window.agent.addProject({ id: id.trim(), path: dir.trim(), description: desc, keywords: kw, runAccess: run, platform });
    setSaving(false);
    if (res && res.ok) { message.success('已新建项目'); onCreated && onCreated(res.projects || [], id.trim()); reset(); onClose(); }
    else message.error((res && res.error) || '新建失败');
  }

  const L = ({ children }) => <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', display: 'block', marginTop: 12, marginBottom: 4 }}>{children}</Text>;

  return (
    <Modal
      title="新建项目"
      open={open}
      onCancel={() => { reset(); onClose(); }}
      onOk={submit}
      okText="创建"
      okButtonProps={{ disabled: !canSubmit, loading: saving }}
      destroyOnHidden
    >
      <L>项目目录</L>
      <Space.Compact style={{ width: '100%' }}>
        <Input value={dir} onChange={(e) => setDir(e.target.value)} placeholder="点右侧按钮选择，或直接粘贴绝对路径" />
        <Button icon={<FolderOpenOutlined />} onClick={pickDir}>选择</Button>
      </Space.Compact>
      <L>项目 id（唯一标识，默认取目录名，可改）</L>
      <Input value={id} onChange={(e) => setId(e.target.value)} placeholder="如 youshu-web" status={idErr ? 'error' : ''} />
      {idErr ? <Text type="danger" style={{ fontSize: 12 }}>{idErr}</Text> : null}
      <L>描述（开头用【中文名】会作为显示名）</L>
      <Input.TextArea value={desc} onChange={(e) => setDesc(e.target.value)} autoSize={{ minRows: 2, maxRows: 5 }} placeholder="【有数】数据分析平台前端…" />
      <L>关键词（逗号分隔，影响路由匹配）</L>
      <Input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="有数, 数据分析, bi" />
      <L>运行方式</L>
      <Select value={run} onChange={setRun} options={RUN_OPTS} style={{ width: '100%' }} />
      <L>特殊平台（可选）</L>
      <Input value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder="如 speedloop" />
      <Text type="secondary" style={{ display: 'block', marginTop: 12, fontSize: 12 }}>
        创建后会在项目根目录生成 .msgagent.json，项目名称、路由关键词、运行方式和平台均由项目自身维护。
      </Text>
    </Modal>
  );
}

// 项目管理：搜索 + 列表 + 星标常用 + 展开编辑
const ProjectSettings = React.forwardRef(function ProjectSettings({ onProjectsChange }, ref) {
  const { modal, message } = App.useApp();
  const [projects, setProjects] = useState([]);
  const [kw, setKw] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [savingAll, setSavingAll] = useState(false);
  const editorDraftsRef = useRef({});

  async function load() {
    if (!window.agent) return;
    const { projects: list } = await window.agent.listProjects();
    setProjects(list || []);
  }

  useEffect(() => { load(); }, []);
  useEffect(() => window.agent?.onProjectEnriched?.(() => load()), []);

  async function discoverFromDirectory() {
    const rootPath = await window.agent.pickProjectDir();
    if (!rootPath) return;
    setDiscovering(true);
    try {
      const result = await window.agent.discoverProjects(rootPath);
      const discovered = result?.projects || [];
      if (!result?.ok) return message.error(result?.error || '扫描项目失败');
      if (!discovered.length) return message.info('一级子目录中没有发现可导入的项目');
      const addedIds = [];
      for (const project of discovered) {
        const response = await window.agent.addProject({ ...project, description: '', keywords: [] });
        if (response?.ok === false) continue;
        addedIds.push(project.id);
        if (Array.isArray(response?.projects)) setProjects(response.projects);
      }
      if (!addedIds.length) return message.info('没有新增项目');
      onProjectsChange?.();
      message.success(`已添加 ${addedIds.length} 个项目，正在后台完善项目信息`);
      window.agent.enrichProjects?.(addedIds);
    } finally {
      setDiscovering(false);
    }
  }

  async function addDroppedProjects(event) {
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;

    setDiscovering(true);
    try {
      const usedIds = new Set(projects.map((project) => project.id));
      const addedIds = [];
      let lastError = '';
      for (const file of files) {
        const projectPath = window.agent.getPathForFile(file);
        if (!projectPath) continue;
        const id = projectIdFromName(file.name, usedIds);
        const response = await window.agent.addProject({ id, path: projectPath });
        if (!response?.ok) {
          lastError = response?.error || '添加项目失败';
          continue;
        }
        addedIds.push(id);
        if (Array.isArray(response.projects)) setProjects(response.projects);
      }

      if (!addedIds.length) return message.error(lastError || '请拖入项目文件夹');
      onProjectsChange?.();
      message.success(`已添加 ${addedIds.length} 个项目，正在后台完善项目信息`);
      window.agent.enrichProjects?.(addedIds);
    } finally {
      setDiscovering(false);
    }
  }

  async function toggleStar(p, e) {
    e.stopPropagation();
    await window.agent.updateProject(p.id, { frequent: !p.frequent });
    setProjects((arr) => arr.map((x) => x.id === p.id ? { ...x, frequent: !x.frequent } : x));
  }

  async function deleteProject(p, e) {
    e.stopPropagation();
    modal.confirm({
      title: '删除项目接入',
      content: `仅从 msg-agent 移除「${p.name || p.id}」，不会删除项目目录和代码。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        const res = await window.agent.deleteProject(p.id);
        if (res && res.ok) {
          delete editorDraftsRef.current[p.id];
          setProjects(res.projects || []);
          onProjectsChange?.();
          message.success('已删除项目接入');
        } else {
          message.error((res && res.error) || '删除失败');
        }
      },
    });
  }

  async function saveAll() {
    setSavingAll(true);
    let latestProjects = projects;
    try {
      for (const project of projects) {
        const patch = editorDraftsRef.current[project.id];
        if (!patch) continue;
        const res = await window.agent.updateProject(project.id, patch);
        if (!Array.isArray(res?.projects)) {
          const projectName = project.name || project.id;
          throw new Error(`项目「${projectName}」保存失败：${res?.error || '未知错误'}`);
        }
        latestProjects = res.projects;
      }
      setProjects(latestProjects);
      editorDraftsRef.current = {};
      onProjectsChange?.();
      message.success('已保存全部项目配置');
      return true;
    } catch (error) {
      message.error(error.message || '保存失败');
      return false;
    } finally {
      setSavingAll(false);
    }
  }

  useImperativeHandle(ref, () => ({
    hasUnsavedChanges: () => projects.some((project) => {
      const draft = editorDraftsRef.current[project.id];
      return draft && JSON.stringify(draft) !== JSON.stringify(editorPatchFromProject(project));
    }),
    saveAll,
  }));

  const filtered = projects.filter((p) => {
    const k = kw.trim().toLowerCase();
    if (!k) return true;
    return `${p.name || ''} ${p.id || ''} ${(p.keywords || []).join(' ')}`.toLowerCase().includes(k);
  });

  const items = filtered.map((p) => ({
    key: p.id,
    label: (
      <Flex align="center" gap={8}>
        <span onClick={(e) => toggleStar(p, e)} style={{ cursor: 'pointer', color: p.frequent ? '#F59E0B' : 'var(--ant-color-text-quaternary)' }}>
          {p.frequent ? <StarFilled /> : <StarOutlined />}
        </span>
        <span style={{ fontWeight: 500, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
        {p.runAccess ? <Tag style={{ marginInlineEnd: 0 }}>{RUN_OPTS.find((o) => o.value === p.runAccess)?.label || p.runAccess}</Tag> : null}
        <Button
          type="text"
          size="small"
          danger
          icon={<DeleteOutlined />}
          onClick={(e) => deleteProject(p, e)}
          aria-label={`删除${p.name || p.id}`}
        />
      </Flex>
    ),
    children: (
      <ProjectEditor
        p={p}
        initialPatch={editorDraftsRef.current[p.id] || editorPatchFromProject(p)}
        onPatchChange={(patch) => { editorDraftsRef.current[p.id] = patch; }}
      />
    ),
  }));

  return (
    <Flex
      vertical
      gap={10}
      style={{ height: '100%' }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={addDroppedProjects}
    >
      <Flex align="center" justify="space-between" gap={8}>
        <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>共 {projects.length} 个项目，可拖入文件夹添加</Text>
        <Space size={6}>
          <Button size="small" loading={discovering} icon={<FolderOpenOutlined />} onClick={discoverFromDirectory}>扫描目录</Button>
          <Button size="small" icon={<PlusOutlined />} onClick={() => setNewOpen(true)}>新建项目</Button>
          <Button type="primary" size="small" loading={savingAll} disabled={!projects.length} onClick={saveAll}>全部保存</Button>
        </Space>
      </Flex>
      <Input placeholder="搜索项目名 / id / 关键词…" value={kw} onChange={(e) => setKw(e.target.value)} allowClear />
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <Collapse items={items} accordion bordered={false} size="small" />
      </div>
      <NewProjectModal
        open={newOpen}
        existingIds={projects.map((p) => p.id)}
        onClose={() => setNewOpen(false)}
        onCreated={(list) => {
          setProjects(list);
          onProjectsChange?.();
        }}
      />
    </Flex>
  );
});

export default ProjectSettings;
