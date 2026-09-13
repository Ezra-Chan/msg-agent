import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, DatePicker, Modal, Flex, Form, Input, InputNumber, Popover, Progress, Select, Space, Tag, Typography } from 'antd';
import { DownloadOutlined, PlusOutlined, ReloadOutlined, SettingOutlined, UploadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import statuses from '../../../task-board/statuses.json';
import TaskBoardGrid from './TaskBoardGrid.jsx';
import { taskBoardDateRange } from '../utils/taskBoardLayout.mjs';

const { Text, Title } = Typography;
const STATUS = Object.freeze(Object.fromEntries(statuses.map((item) => [item.value.toUpperCase(), item.value])));
const DIMENSION = Object.freeze({ DEV: 'dev', DEBUG: 'debug', TEST: 'test', RELEASE: 'release' });
const DATE_FIELDS = ['startDate', 'deadline', 'debugStartDate', 'debugEndDate', 'testStartDate', 'testEndDate', 'releaseDate'];
const DEFAULT_COLUMNS = ['requirementCode', 'requirementName', 'docLink', 'workload', 'devStatus', 'apiDocLink', 'systemName', 'releaseDate'];
const FINISHED = new Set([STATUS.ONLINE, STATUS.ONHOLD]);
const dateLabel = (value) => value || '—';
const openUrl = (url) => { if (/^https?:\/\//i.test(url)) window.dispatchEvent(new CustomEvent('app:open-link', { detail: { url } })); };


export default function TaskBoard({ user, active }) {
  const { message, modal } = App.useApp();
  const [form] = Form.useForm();
  const [data, setData] = useState({ tasks: [], localData: {} });
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [project, setProject] = useState();
  const [version, setVersion] = useState();
  const [platformStatus, setPlatformStatus] = useState();
  const [groupBy, setGroupBy] = useState('');
  const [selectedStatuses, setSelectedStatuses] = useState(statuses.filter((item) => !FINISHED.has(item.value)).map((item) => item.value));
  const [dimension, setDimension] = useState(DIMENSION.DEV);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [columnsShown, setColumnsShown] = useState(() => {
    try { return JSON.parse(localStorage.getItem(`task-board-columns:${user.erp}`)) || DEFAULT_COLUMNS; } catch (_) { return DEFAULT_COLUMNS; }
  });
  const importRef = useRef(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await window.agent.taskBoard.load();
      if (!alive.current) return;
      if (!result.ok) throw new Error(result.error);
      if (result.data.user.erp !== user.erp) throw new Error('登录账号已改变，请重新打开看板');
      setData(result.data);
    } catch (failure) { if (alive.current) setError(failure.message); }
    finally { if (alive.current) { setLoading(false); setLoaded(true); } }
  }, [user.erp]);
  useEffect(() => { if (active && !loaded && !loading) load(); }, [active, loaded, loading, load]);
  const filtered = useMemo(() => data.tasks.filter((task) => (!search || `${task.requirementName} ${task.requirementCode} ${task.systemName || ''} ${task.remark || ''}`.toLowerCase().includes(search.toLowerCase())) && (!project || task.projectName === project) && (!version || task.versionName === version) && (!platformStatus || task.xqStatus === platformStatus) && (!selectedStatuses.length || selectedStatuses.includes(task.devStatus))), [data.tasks, search, project, version, platformStatus, selectedStatuses]);
  const range = useMemo(() => taskBoardDateRange(filtered, dimension), [filtered, dimension]);
  const overdue = data.tasks.filter((task) => task.deadline && dayjs(task.deadline).endOf('day').isBefore(dayjs()) && !FINISHED.has(task.devStatus)).length;
  const edit = (task) => {
    const next = task || { id: `custom_${crypto.randomUUID()}`, isCustom: true, devStatus: STATUS.TODO, progress: 0 };
    setEditing(next);
    form.resetFields();
    form.setFieldsValue({ ...next, ...Object.fromEntries(DATE_FIELDS.map((field) => [field, next[field] ? dayjs(next[field]) : null])) });
  };
  const persist = async (localData) => {
    const result = await window.agent.taskBoard.save({ erp: user.erp, localData });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };
  const changeStatus = async (task, devStatus) => {
    setSaving(true);
    try {
      const localData = await persist({ ...data.localData, [task.id]: { ...data.localData[task.id], devStatus } });
      setData((current) => ({ ...current, localData, tasks: current.tasks.map((item) => item.id === task.id ? { ...item, devStatus } : item) }));
    } catch (failure) { message.error(failure.message); }
    finally { setSaving(false); }
  };
  const save = async () => {
    let values;
    try { values = await form.validateFields(); } catch (_) { return; }
    setSaving(true);
    try {
      const fields = { ...values, ...Object.fromEntries(DATE_FIELDS.map((field) => [field, values[field]?.format('YYYY-MM-DD') || ''])) };
      const localData = await persist({ ...data.localData, [editing.id]: { ...data.localData[editing.id], ...fields } });
      const task = { ...editing, ...fields };
      setData((current) => ({ ...current, localData, tasks: current.tasks.some((item) => item.id === task.id) ? current.tasks.map((item) => item.id === task.id ? task : item) : [...current.tasks, task] }));
      setEditing(null);
      message.success('个人任务数据已保存，不会修改平台原始需求');
    } catch (failure) { message.error(failure.message); }
    finally { setSaving(false); }
  };
  const exportData = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ erp: user.erp, exportedAt: new Date().toISOString(), localData: data.localData, tasks: data.tasks }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `task-board-${dayjs().format('YYYY-MM-DD')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importData = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('文件不能超过 5 MB');
      const payload = JSON.parse(await file.text());
      if (!payload.localData || typeof payload.localData !== 'object' || Array.isArray(payload.localData)) throw new Error('缺少有效的 localData 字段');
      if (payload.erp && payload.erp !== user.erp) throw new Error('导出文件属于其他账号，不能导入当前看板');
      modal.confirm({ title: '导入个人任务数据', content: `将合并 ${Object.keys(payload.localData).length} 条本地记录，同名任务的个人修改将被覆盖。`, onOk: async () => {
        await persist({ ...data.localData, ...payload.localData });
        message.success('导入成功');
        await load();
      } });
    } catch (failure) { message.error(failure.message); }
  };
  const allColumns = [
    { key: 'requirementCode', title: '需求编号', width: 112, render: (_, task) => task.requirementCode ? <Button type="link" size="small" onClick={() => openUrl(`http://xq.5.jd.com/requirements?code=${encodeURIComponent(task.requirementCode)}`)}>{task.requirementCode}</Button> : '个人任务' },
    { key: 'requirementName', title: '需求名称', width: 280, fixed: 'left', render: (_, task) => <span className="task-name-link" title={task.requirementName}>{task.requirementName}</span>, sorter: (left, right) => (left.requirementName || '').localeCompare(right.requirementName || '') },
    ...[['docLink', '需求文档'], ['apiDocLink', '接口文档'], ['highFidelityLink', '设计稿']].map(([key, title]) => ({ key, title, width: 95, render: (_, task) => { const links = String(task[key] || '').split('\n').filter((url) => /^https?:\/\//i.test(url)); return links.length ? <Popover content={<Space direction="vertical">{links.map((url, index) => <Button type="link" key={`${url}-${index}`} onClick={() => openUrl(url)}>打开链接 {index + 1}</Button>)}</Space>}><Button size="small" type="text">{links.length} 个链接</Button></Popover> : <Text type="secondary">—</Text>; } })),
    ...[['projectName', '项目'], ['versionName', '版本'], ['systemName', '系统'], ['frontendDev', '前端'], ['backendDev', '后端'], ['tester', '测试'], ['mainProduct', '负责人'], ['xqStatus', '平台状态'], ['workload', '工作量']].map(([key, title]) => ({ key, dataIndex: key, title, width: 130, render: dateLabel })),
    { key: 'devStatus', title: '个人状态', width: 125, render: (_, task) => <Select aria-label={`${task.requirementName}的个人状态`} size="small" variant="borderless" value={task.devStatus} options={statuses} disabled={saving} onChange={(value) => changeStatus(task, value)} style={{ width: '100%' }} /> },
    ...[['startDate', '开发开始'], ['deadline', '开发结束'], ['debugStartDate', '联调开始'], ['debugEndDate', '联调结束'], ['testStartDate', '测试开始'], ['testEndDate', '测试结束'], ['releaseDate', '上线日期']].map(([key, title]) => ({ key, dataIndex: key, title, width: 115, render: dateLabel, sorter: (left, right) => String(left[key] || '').localeCompare(String(right[key] || '')) })),
    { key: 'progress', title: '进度', width: 135, render: (_, task) => <Progress percent={task.progress || 0} size="small" /> },
    { key: 'remark', dataIndex: 'remark', title: '备注', width: 220, ellipsis: true },
  ];
  return <main className="task-board">
    <Flex className="task-board-toolbar" justify="space-between" align="center" wrap gap={10}>
      <Space wrap size={8}><Title level={5} style={{ margin: 0 }}>个人任务看板</Title><Button type="primary" icon={<ReloadOutlined />} loading={loading} onClick={load}>同步平台</Button><Button icon={<PlusOutlined />} onClick={() => edit()}>添加记录</Button><Popover trigger="click" title="显示列" content={<Checkbox.Group className="task-column-options" value={columnsShown} options={allColumns.map((column) => ({ value: column.key, label: column.title, disabled: column.key === 'requirementName' }))} onChange={(value) => { const next = [...new Set(['requirementName', ...value])]; setColumnsShown(next); localStorage.setItem('task-board-columns:' + user.erp, JSON.stringify(next)); }} />}><Button icon={<SettingOutlined />} aria-label="自定义表格列">列设置</Button></Popover><Button icon={<DownloadOutlined />} onClick={exportData}>导出</Button><Button icon={<UploadOutlined />} onClick={() => importRef.current.click()}>导入</Button></Space>
      <Space><Text type="secondary">{user.name}</Text><Select aria-label="排期维度" value={dimension} onChange={setDimension} style={{ width: 120 }} options={[{ value: DIMENSION.DEV, label: '开发排期' }, { value: DIMENSION.DEBUG, label: '联调排期' }, { value: DIMENSION.TEST, label: '测试排期' }, { value: DIMENSION.RELEASE, label: '发布日期' }]} /><Select aria-label="任务分组" value={groupBy} onChange={setGroupBy} style={{ width: 125 }} options={[{ value: '', label: '不分组' }, { value: 'devStatus', label: '按个人状态' }, { value: 'projectName', label: '按项目' }, { value: 'versionName', label: '按版本' }, { value: 'xqStatus', label: '按平台状态' }]} /></Space>
    </Flex>
    <input hidden type="file" ref={importRef} accept=".json" onChange={importData} />
    {error && <Alert type="error" showIcon title="看板同步失败" description={error} action={<Button onClick={load}>重试</Button>} />}
    <Flex className="task-board-filters" gap={10} wrap align="center" justify="space-between">
      <Space wrap size={8}><Input.Search allowClear placeholder="搜索编号 / 名称 / 系统" value={search} onChange={(event) => setSearch(event.target.value)} style={{ width: 210 }} /><Select allowClear placeholder="全部项目" value={project} onChange={setProject} style={{ width: 140 }} options={[...new Set(data.tasks.map((task) => task.projectName).filter(Boolean))].map((value) => ({ value, label: value }))} /><Select allowClear placeholder="全部版本" value={version} onChange={setVersion} style={{ width: 120 }} options={[...new Set(data.tasks.map((task) => task.versionName).filter(Boolean))].map((value) => ({ value, label: value }))} /><Select allowClear placeholder="平台状态" value={platformStatus} onChange={setPlatformStatus} style={{ width: 120 }} options={[...new Set(data.tasks.map((task) => task.xqStatus).filter(Boolean))].map((value) => ({ value, label: value }))} /><Select mode="multiple" maxTagCount={0} maxTagPlaceholder={(omitted) => '我的状态 · ' + omitted.length + '项'} allowClear placeholder="我的状态" value={selectedStatuses} onChange={setSelectedStatuses} options={statuses} style={{ width: 145 }} /><Button type="text" onClick={() => { setSearch(''); setProject(undefined); setVersion(undefined); setPlatformStatus(undefined); setSelectedStatuses([]); }}>重置</Button></Space>
      <Space><Text type="secondary" aria-label="甘特图日期范围">{range ? `${range[0].format('YYYY-MM-DD')} ～ ${range[1].format('YYYY-MM-DD')}` : '无排期数据'}</Text><Text type="secondary">共 {filtered.length} 条 / 总 {data.tasks.length}</Text>{overdue > 0 && <Tag color="warning">逾期 {overdue}</Tag>}</Space>
    </Flex>
    <TaskBoardGrid tasks={filtered} columns={columnsShown.map((key) => allColumns.find((column) => column.key === key)).filter(Boolean)} dimension={dimension} range={range} groupBy={groupBy} statuses={statuses} loading={loading} onEdit={edit} userKey={user.erp} />
    <Modal className="task-edit-modal" open={!!editing} title={editing?.isCustom ? '个人任务' : '任务详情与个人进度'} width={720} onCancel={() => setEditing(null)} onOk={save} okText="保存" confirmLoading={saving} destroyOnHidden>
      <Alert type="info" showIcon title="修改保存在当前账号下，不回写需求平台" style={{ marginBottom: 20 }} />
      <Form form={form} layout="vertical"><div className="task-form-grid">{[['frontendDev', '前端'], ['backendDev', '后端'], ['tester', '测试'], ['mainProduct', '负责人'], ['xqStatus', '平台状态']].map(([field, label]) => <Form.Item key={field} name={field} label={label}><Input /></Form.Item>)}</div><Form.Item name="requirementName" label="任务名称" rules={[{ required: true, whitespace: true, message: '请输入任务名称' }]}><Input /></Form.Item><div className="task-form-grid"><Form.Item name="projectName" label="项目"><Input /></Form.Item><Form.Item name="versionName" label="版本"><Input /></Form.Item><Form.Item name="systemName" label="系统"><Input /></Form.Item><Form.Item name="requirementCode" label="需求编号"><Input /></Form.Item><Form.Item name="devStatus" label="个人状态"><Select options={statuses} /></Form.Item><Form.Item name="progress" label="完成进度 %"><InputNumber min={0} max={100} style={{ width: '100%' }} /></Form.Item><Form.Item name="workload" label="工作量（天）"><InputNumber min={0} step={0.5} /></Form.Item>{[['startDate', '开发开始'], ['deadline', '开发结束'], ['debugStartDate', '联调开始'], ['debugEndDate', '联调结束'], ['testStartDate', '测试开始'], ['testEndDate', '测试结束'], ['releaseDate', '上线日期']].map(([field, label]) => <Form.Item key={field} name={field} label={label}><DatePicker style={{ width: '100%' }} /></Form.Item>)}</div>{[['docLink', '需求文档'], ['apiDocLink', '接口文档'], ['highFidelityLink', '设计稿']].map(([field, label]) => <Form.Item key={field} label={label}><Form.Item name={field} noStyle><Input.TextArea rows={2} placeholder="每行一个 HTTP/HTTPS 链接" /></Form.Item><Space wrap>{String(editing?.[field] || '').split('\n').filter((url) => /^https?:\/\//i.test(url)).map((url, index) => <Button key={`${url}-${index}`} type="link" size="small" onClick={() => openUrl(url)}>打开链接 {index + 1}</Button>)}</Space></Form.Item>)}<Form.Item name="remark" label="备注"><Input.TextArea rows={4} /></Form.Item></Form>
      {editing?.isCustom && <Button danger onClick={() => modal.confirm({ title: '删除这条个人任务？', onOk: async () => { const next = { ...data.localData }; delete next[editing.id]; const localData = await persist(next); setData((current) => ({ ...current, localData, tasks: current.tasks.filter((task) => task.id !== editing.id) })); setEditing(null); } })}>删除个人任务</Button>}
    </Modal>
  </main>;
}
