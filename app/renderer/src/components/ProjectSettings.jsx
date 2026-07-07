import React, { useEffect, useState } from 'react';
import { Input, Collapse, Select, Button, Tag, Typography, App, Flex } from 'antd';
import { StarOutlined, StarFilled } from '@ant-design/icons';

const { Text } = Typography;
const RUN_OPTS = [
  { value: '', label: '无（本地直接访问）' },
  { value: 'chenxin-proxy', label: 'chenxin 代理' },
  { value: 'devLogin', label: 'devLogin 登录态' },
  { value: 'mock', label: 'mock 数据' },
];

// 单个项目的编辑表单(展开后显示)
function ProjectEditor({ p, onSaved }) {
  const { message } = App.useApp();
  const [desc, setDesc] = useState(p.description || '');
  const [kw, setKw] = useState((p.keywords || []).join(', '));
  const [run, setRun] = useState(p.runAccess || '');
  const [req, setReq] = useState((p.dev && p.dev.requirement) || '');
  const [feat, setFeat] = useState((p.dev && p.dev.featureBranch) || '');
  const [pre, setPre] = useState((p.dev && p.dev.preBranch) || '');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const patch = { description: desc, keywords: kw, runAccess: run, dev: { requirement: req, featureBranch: feat, preBranch: pre } };
    const res = await window.agent.updateProject(p.id, patch);
    setSaving(false);
    if (res) { message.success('已保存'); onSaved && onSaved(p.id, patch); }
    else message.error('保存失败');
  }

  const L = ({ children }) => <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)', display: 'block', marginTop: 8, marginBottom: 2 }}>{children}</Text>;

  return (
    <div>
      <div style={{ fontSize: 11, color: 'var(--ant-color-text-tertiary)', wordBreak: 'break-all' }}>{p.path}</div>
      <L>描述</L>
      <Input.TextArea value={desc} onChange={(e) => setDesc(e.target.value)} autoSize={{ minRows: 2, maxRows: 5 }} />
      <L>关键词（逗号分隔，影响路由匹配）</L>
      <Input value={kw} onChange={(e) => setKw(e.target.value)} />
      <L>运行方式</L>
      <Select value={run} onChange={setRun} options={RUN_OPTS} style={{ width: '100%' }} />
      <L>当前需求</L>
      <Input value={req} onChange={(e) => setReq(e.target.value)} placeholder="如：品牌门店激励金" />
      <L>功能分支</L>
      <Input value={feat} onChange={(e) => setFeat(e.target.value)} placeholder="如：feature/brandStoreBonus" />
      <L>预发分支（合并到这里部署预发）</L>
      <Input value={pre} onChange={(e) => setPre(e.target.value)} placeholder="如：pre" />
      <div style={{ fontSize: 12, color: 'var(--ant-color-warning)', margin: '8px 0' }}>改描述/关键词/分支会影响路由与自动切分支，谨慎修改</div>
      <Button type="primary" size="small" loading={saving} onClick={save}>保存</Button>
    </div>
  );
}

// 项目管理：搜索 + 列表 + 星标常用 + 展开编辑
export default function ProjectSettings() {
  const [projects, setProjects] = useState([]);
  const [kw, setKw] = useState('');

  async function load() {
    if (!window.agent) return;
    const { projects: list } = await window.agent.listProjects();
    setProjects(list || []);
  }
  useEffect(() => { load(); }, []);

  async function toggleStar(p, e) {
    e.stopPropagation();
    await window.agent.updateProject(p.id, { frequent: !p.frequent });
    setProjects((arr) => arr.map((x) => x.id === p.id ? { ...x, frequent: !x.frequent } : x));
  }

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
        {p.dev && p.dev.featureBranch ? <Tag color="green" style={{ marginInlineEnd: 0 }}>🌿</Tag> : null}
      </Flex>
    ),
    children: <ProjectEditor p={p} onSaved={(id, patch) => setProjects((arr) => arr.map((x) => x.id === id ? { ...x, ...patch } : x))} />,
  }));

  return (
    <Flex vertical gap={10} style={{ height: '100%' }}>
      <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>共 {projects.length} 个项目</Text>
      <Input placeholder="搜索项目名 / id / 关键词…" value={kw} onChange={(e) => setKw(e.target.value)} allowClear />
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <Collapse items={items} accordion bordered={false} size="small" />
      </div>
    </Flex>
  );
}
