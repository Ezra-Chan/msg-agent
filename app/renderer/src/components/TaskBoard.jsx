import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, DatePicker, Dropdown, Flex, Form, Input, InputNumber, List, Modal, Popover, Progress, Select, Space, Statistic, Tag, Typography } from 'antd';
import { DownloadOutlined, HolderOutlined, LinkOutlined, LoadingOutlined, PlusOutlined, ReloadOutlined, SettingOutlined, UploadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import statuses from '../../../task-board/statuses.json';
import taskBoardFields from '../../../task-board/fields.json';
import TaskBoardGrid from './TaskBoardGrid.jsx';
import { taskBoardDateRange } from '../utils/taskBoardLayout.mjs';
import { statusLabel, taskBoardYearStats } from '../utils/taskBoardStats.mjs';

const { Text, Title } = Typography;
const { RangePicker } = DatePicker;
const STATUS = Object.freeze(Object.fromEntries(statuses.map((item) => [item.value.toUpperCase(), item.value])));
const DIMENSION = Object.freeze({ DEV: 'dev', DEBUG: 'debug', TEST: 'test', RELEASE: 'release' });
const PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value })));
const MAX_VISIBLE_LINKS = 2;
const DEFAULT_COLUMNS = ['requirementCode', 'requirementName', 'docLink', 'workload', 'devStatus', 'apiDocLink', 'systemName', 'releaseDate'];
const ALL_COLUMN_KEYS = [
  'requirementCode', 'requirementName', 'docLink', 'workload', 'devStatus', 'apiDocLink', 'highFidelityLink',
  'projectName', 'versionName', 'systemName', 'mainFunction', 'frontendDev', 'backendDev', 'tester',
  'mainProduct', 'xqStatus', 'startDate', 'deadline', 'debugStartDate', 'debugEndDate', 'testStartDate',
  'testEndDate', 'releaseDate', 'progress', 'priority', 'product', 'remark',
];
// 不再需要我跟进的状态：默认不进「我的状态」筛选，也不计入逾期。已转交的任务责任人已经换人了，
// 继续算我的逾期没有意义。
const FINISHED = new Set([STATUS.ONLINE, STATUS.ONHOLD, STATUS.TRANSFERRED]);
const REQUIREMENT_SHARED_FIELDS = taskBoardFields.requirementShared;
const TASK_ROW_FIELDS = taskBoardFields.taskRow;
const RANGE_FIELDS = Object.freeze([
  { name: 'devRange', label: '开发排期', start: 'startDate', end: 'deadline' },
  { name: 'debugRange', label: '联调排期', start: 'debugStartDate', end: 'debugEndDate' },
  { name: 'testRange', label: '测试排期', start: 'testStartDate', end: 'testEndDate' },
]);

const dateLabel = (value) => value || '—';
const openUrl = (url) => {
  if (/^https?:\/\//i.test(url)) window.dispatchEvent(new CustomEvent('app:open-link', { detail: { url } }));
};
const linksOf = (value) => String(value || '').split('\n').filter((url) => /^https?:\/\//i.test(url));
const dateValue = (value) => {
  const date = value ? dayjs(value) : null;
  return date?.isValid() ? date : null;
};
const dateRange = (start, end) => {
  const startDate = dateValue(start);
  const endDate = dateValue(end);
  return startDate && endDate ? [startDate, endDate] : null;
};

const taskFormValues = (task) => ({
  ...task,
  releaseDate: dateValue(task.releaseDate),
  ...Object.fromEntries(RANGE_FIELDS.map(({ name, start, end }) => [name, dateRange(task[start], task[end])])),
});

const hasFormValue = (value) => Array.isArray(value)
  ? value.some(Boolean)
  : value !== undefined && value !== null && value !== '';
const storedArray = (key, fallback) => {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : fallback;
  } catch {
    return fallback;
  }
};
const normalizedOrder = (saved) => [...new Set([...saved.filter((key) => ALL_COLUMN_KEYS.includes(key)), ...ALL_COLUMN_KEYS])];

export default function TaskBoard({ user, active, onCreateConversation }) {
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
  const [selectedStatuses, setSelectedStatuses] = useState(statuses.filter((item) => !FINISHED.has(item.value)).map((item) => item.value));
  const [dimension, setDimension] = useState(DIMENSION.DEV);
  const [groupBy, setGroupBy] = useState('');
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [syncingRequirement, setSyncingRequirement] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsYear, setStatsYear] = useState(dayjs().year());
  const [columnsShown, setColumnsShown] = useState(() => storedArray(`task-board-columns:${user.erp}`, DEFAULT_COLUMNS));
  const [columnOrder, setColumnOrder] = useState(() => normalizedOrder(storedArray(`task-board-column-order:${user.erp}`, ALL_COLUMN_KEYS)));
  const [draggingColumn, setDraggingColumn] = useState('');
  const importRef = useRef(null);
  const requirementLookupRef = useRef(null);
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
    } catch (failure) {
      if (alive.current) setError(failure.message);
    } finally {
      if (alive.current) {
        setLoading(false);
        setLoaded(true);
      }
    }
  }, [user.erp]);

  useEffect(() => {
    const refresh = () => load();
    window.addEventListener('task-board:updated', refresh);
    return () => window.removeEventListener('task-board:updated', refresh);
  }, [load]);

  useEffect(() => {
    if (active && !loaded && !loading) load();
  }, [active, loaded, loading, load]);

  const filtered = useMemo(() => data.tasks.filter((task) => (
    (!search || `${task.requirementName} ${task.requirementCode} ${task.systemName || ''} ${task.roleName || ''} ${task.remark || ''}`.toLowerCase().includes(search.toLowerCase()))
    && (!project || task.projectName === project)
    && (!version || task.versionName === version)
    && (!platformStatus || task.xqStatus === platformStatus)
    && (!selectedStatuses.length || selectedStatuses.includes(task.devStatus))
  )), [data.tasks, search, project, version, platformStatus, selectedStatuses]);
  const range = useMemo(() => {
    const scheduleRange = taskBoardDateRange(filtered, dimension);
    const today = dayjs().startOf('day');
    const focusStart = today.subtract(30, 'day');
    const focusEnd = today.add(30, 'day');
    if (!scheduleRange) return [focusStart, focusEnd];
    return [scheduleRange[0].isBefore(focusStart) ? scheduleRange[0] : focusStart, scheduleRange[1].isAfter(focusEnd) ? scheduleRange[1] : focusEnd];
  }, [filtered, dimension]);
  const overdue = data.tasks.filter((task) => task.deadline && dayjs(task.deadline).endOf('day').isBefore(dayjs()) && !FINISHED.has(task.devStatus)).length;
  const statsYears = useMemo(() => [...new Set([
    dayjs().year(),
    ...data.tasks.flatMap((task) => (task.statusHistory || []).map((entry) => dayjs(entry.changedAt).year()).filter(Number.isFinite)),
  ])].sort((left, right) => right - left), [data.tasks]);
  const annualStats = useMemo(() => taskBoardYearStats(data.tasks, statsYear), [data.tasks, statsYear]);

  const edit = (task) => {
    const next = task || { id: `custom_${crypto.randomUUID()}`, isCustom: true, isNew: true, devStatus: STATUS.TODO, progress: 0 };
    requirementLookupRef.current = null;
    setSyncingRequirement(false);
    setEditing(next);
    form.resetFields();
    form.setFieldsValue(taskFormValues(next));
  };

  const invokeWrite = async (method, payload) => {
    const result = await window.agent.taskBoard[method]({ erp: user.erp, ...payload });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };

  const syncRequirementCode = async (value) => {
    if (!editing?.isNew) return null;
    const requirementCode = String(value || '').trim();
    if (!requirementCode) return null;
    if (requirementLookupRef.current?.code === requirementCode) return requirementLookupRef.current.promise;

    setSyncingRequirement(true);
    const lookup = window.agent.taskBoard.lookupRequirement({ erp: user.erp, requirementCode }).then((result) => {
      if (!result.ok) throw new Error(result.error);
      return result.data;
    });
    const pending = { code: requirementCode, promise: lookup };
    requirementLookupRef.current = pending;
    try {
      const synced = await lookup;
      if (requirementLookupRef.current !== pending) return synced;
      const currentValues = form.getFieldsValue(true);
      const nextValues = taskFormValues(synced);
      form.setFieldsValue(Object.fromEntries(Object.entries(nextValues).filter(([field, fieldValue]) => (
        hasFormValue(fieldValue) && !hasFormValue(currentValues[field])
      ))));
      setEditing((current) => current?.isNew ? { ...current, platformId: synced.platformId, xqLinked: true } : current);
      return synced;
    } catch (failure) {
      if (requirementLookupRef.current === pending) {
        requirementLookupRef.current = null;
        setSyncingRequirement(false);
      }
      throw failure;
    } finally {
      if (requirementLookupRef.current === pending) setSyncingRequirement(false);
    }
  };

  const updatePersonalFields = (task, fields) => invokeWrite('updateLocalFields', {
    taskId: task.id,
    platformId: task.platformId || null,
    fields,
  });

  const upsertCustomTask = (task) => invokeWrite('upsertCustomTask', { taskId: task.id, task });
  const deleteCustomTask = (taskId) => invokeWrite('deleteCustomTask', { taskId });
  const importLocalData = (localData) => invokeWrite('importLocalData', { localData });

  const confirmDeleteCustomTask = () => modal.confirm({
    title: '删除这条个人任务？',
    onOk: async () => {
      const { localData } = await deleteCustomTask(editing.id);
      setData((current) => ({ ...current, localData, tasks: current.tasks.filter((task) => task.id !== editing.id) }));
      setEditing(null);
    },
  });

  const changeStatus = async (task, devStatus) => {
    setSaving(true);
    try {
      const result = task.isCustom
        ? await upsertCustomTask({ ...task, devStatus })
        : await updatePersonalFields(task, { devStatus });
      const { localData } = result;
      setData((current) => ({
        ...current,
        localData,
        tasks: current.tasks.map((item) => item.id === task.id ? {
          ...item,
          devStatus,
          statusHistory: localData[task.id]?.statusHistory || item.statusHistory || [],
        } : item),
      }));
    } catch (failure) {
      message.error(failure.message);
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const requirementCode = form.getFieldValue('requirementCode');
      const synced = editing?.isNew && requirementCode ? await syncRequirementCode(requirementCode) : null;
      const values = await form.validateFields();
      const task = { ...editing, ...(synced ? { platformId: synced.platformId, xqLinked: true } : {}), ...values };
      for (const { name, start, end } of RANGE_FIELDS) {
        if (editing.isCustom) {
          task[start] = values[name]?.[0]?.format('YYYY-MM-DD') || '';
          task[end] = values[name]?.[1]?.format('YYYY-MM-DD') || '';
        }
        delete task[name];
      }
      task.releaseDate = values.releaseDate?.format('YYYY-MM-DD') || '';
      delete task.isNew;
      const result = editing.isCustom
        ? await upsertCustomTask(task)
        : await updatePersonalFields(editing, Object.fromEntries(
          [...TASK_ROW_FIELDS, ...REQUIREMENT_SHARED_FIELDS].map((field) => [field, task[field] ?? '']),
        ));
      const { localData } = result;
      const persistedTask = { ...task, statusHistory: localData[task.id]?.statusHistory || task.statusHistory || [] };
      setData((current) => ({
        ...current,
        localData,
        tasks: current.tasks.some((item) => item.id === task.id)
          ? current.tasks.map((item) => item.id === task.id ? persistedTask : item)
          : [...current.tasks, persistedTask],
      }));
      setEditing(null);
      message.success('个人任务数据已保存，不会修改平台原始需求');
    } catch (failure) {
      if (failure?.errorFields) return;
      message.error(failure.message);
    } finally {
      setSaving(false);
    }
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
      modal.confirm({
        title: '导入个人任务数据',
        content: `将合并 ${Object.keys(payload.localData).length} 条本地记录，同名任务的个人修改将被覆盖。`,
        onOk: async () => {
          await importLocalData(payload.localData);
          message.success('导入成功');
          await load();
        },
      });
    } catch (failure) {
      message.error(failure.message);
    }
  };

  const allColumns = [
    {
      key: 'requirementCode', title: '需求编号', width: 112,
      render: (_, task) => task.requirementCode
        ? <Button type="link" size="small" onClick={() => openUrl(`http://xq.5.jd.com/requirements?code=${encodeURIComponent(task.requirementCode)}`)}>{task.requirementCode}</Button>
        : '个人任务',
    },
    {
      key: 'requirementName', title: '需求名称', width: 280,
      render: (_, task) => <span className="task-name-link" title={`${task.requirementName}${task.roleName ? ` · ${task.roleName}` : ''}`}>
        <span className="task-name-text">{task.requirementName}</span>
        {task.roleName ? <Tag className="task-role-tag">{task.roleName}</Tag> : null}
      </span>,
    },
    ...[['docLink', '需求文档'], ['apiDocLink', '接口文档'], ['highFidelityLink', '设计稿']].map(([key, title]) => ({
      key,
      title,
      width: 95,
      render: (_, task) => {
        const links = linksOf(task[key]);
        if (!links.length) return <Text type="secondary">—</Text>;
        if (links.length > MAX_VISIBLE_LINKS) {
          return (
            <Dropdown
              trigger={['click']}
              menu={{
                items: links.map((url, index) => ({
                  key: String(index),
                  label: <span className="task-link-menu-item" title={url}>{url}</span>,
                })),
                onClick: ({ key: itemKey, domEvent }) => {
                  domEvent.stopPropagation();
                  openUrl(links[Number(itemKey)]);
                },
              }}
            >
              <Button className="task-link-dropdown" type="text" size="small" icon={<LinkOutlined />} aria-label={`${title}，共${links.length}个链接`} onClick={(event) => event.stopPropagation()}>{links.length}</Button>
            </Dropdown>
          );
        }
        return <Space size={2}>{links.map((url, index) => (
          <Button key={`${url}-${index}`} className="task-link-icon" type="text" size="small" icon={<LinkOutlined />} aria-label={`${title}链接${index + 1}`} title={url} onClick={(event) => { event.stopPropagation(); openUrl(url); }} />
        ))}</Space>;
      },
    })),
    ...[['projectName', '项目'], ['versionName', '版本'], ['systemName', '系统'], ['mainFunction', '主要功能'], ['frontendDev', '前端'], ['backendDev', '后端'], ['tester', '测试'], ['mainProduct', '一号位'], ['xqStatus', '平台状态'], ['workload', '工作量'], ['priority', '优先级'], ['product', '产品']].map(([key, title]) => ({ key, dataIndex: key, title, width: 130, render: dateLabel })),
    {
      key: 'devStatus', title: '个人状态', width: 125,
      render: (_, task) => <Select aria-label={`${task.requirementName}的个人状态`} size="small" variant="borderless" value={task.devStatus} options={statuses} disabled={saving} onChange={(value) => changeStatus(task, value)} style={{ width: '100%' }} />,
    },
    ...[['startDate', '开发开始'], ['deadline', '开发结束'], ['debugStartDate', '联调开始'], ['debugEndDate', '联调结束'], ['testStartDate', '测试开始'], ['testEndDate', '测试结束'], ['releaseDate', '上线日期']].map(([key, title]) => ({ key, dataIndex: key, title, width: 115, render: dateLabel })),
    { key: 'progress', title: '进度', width: 135, render: (_, task) => <Progress percent={task.progress || 0} size="small" /> },
    { key: 'remark', dataIndex: 'remark', title: '备注', width: 220, ellipsis: true },
  ];

  const visibleColumnKeys = new Set(columnsShown);
  visibleColumnKeys.add('requirementName');
  const displayedColumns = columnOrder.map((key) => allColumns.find((column) => column.key === key)).filter((column) => column && visibleColumnKeys.has(column.key));
  const toggleColumn = (key, checked) => {
    const next = checked ? [...new Set([...columnsShown, key])] : columnsShown.filter((item) => item !== key);
    setColumnsShown(next);
    localStorage.setItem(`task-board-columns:${user.erp}`, JSON.stringify(next));
  };
  const moveColumn = (target) => {
    if (!draggingColumn || draggingColumn === target) return;
    const next = [...columnOrder];
    const sourceIndex = next.indexOf(draggingColumn);
    const targetIndex = next.indexOf(target);
    next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, draggingColumn);
    setColumnOrder(next);
    localStorage.setItem(`task-board-column-order:${user.erp}`, JSON.stringify(next));
  };
  const platformDisabled = !editing?.isCustom;

  return <main className="task-board">
    <Flex className="task-board-toolbar" justify="space-between" align="center" wrap gap={10}>
      <Space wrap size={8}>
        <Title level={5} style={{ margin: 0 }}>个人任务看板</Title>
        <Button type="primary" icon={<ReloadOutlined />} loading={loading} onClick={load}>同步平台</Button>
        <Button icon={<PlusOutlined />} onClick={() => edit()}>添加记录</Button>
        <Button onClick={() => setStatsOpen(true)}>年度统计</Button>
        <Popover trigger="click" title="显示列与排序" content={<div className="task-column-options">{columnOrder.map((key) => {
          const column = allColumns.find((item) => item.key === key);
          if (!column) return null;
          return <div key={key} className={`task-column-option${draggingColumn === key ? ' is-dragging' : ''}`} draggable onDragStart={() => setDraggingColumn(key)} onDragOver={(event) => event.preventDefault()} onDrop={() => moveColumn(key)} onDragEnd={() => setDraggingColumn('')}>
            <HolderOutlined className="task-column-drag-handle" />
            <Checkbox checked={visibleColumnKeys.has(key)} disabled={key === 'requirementName'} onChange={(event) => toggleColumn(key, event.target.checked)}>{column.title}</Checkbox>
          </div>;
        })}</div>}>
          <Button icon={<SettingOutlined />}>列设置</Button>
        </Popover>
        <Button icon={<DownloadOutlined />} onClick={exportData}>导出</Button>
        <input ref={importRef} hidden type="file" accept="application/json" onChange={importData} />
        <Button icon={<UploadOutlined />} onClick={() => importRef.current.click()}>导入</Button>
      </Space>
      <Space>
        <Text type="secondary">{user.name}</Text>
        <Select aria-label="排期维度" value={dimension} onChange={setDimension} style={{ width: 120 }} options={[{ value: DIMENSION.DEV, label: '开发排期' }, { value: DIMENSION.DEBUG, label: '联调排期' }, { value: DIMENSION.TEST, label: '测试排期' }, { value: DIMENSION.RELEASE, label: '发布日期' }]} />
        <Select aria-label="任务分组" value={groupBy} onChange={setGroupBy} style={{ width: 125 }} options={[{ value: '', label: '不分组' }, { value: 'devStatus', label: '按个人状态' }, { value: 'projectName', label: '按项目' }, { value: 'versionName', label: '按版本' }, { value: 'xqStatus', label: '按平台状态' }]} />
      </Space>
    </Flex>
    {error && <Alert type="error" showIcon message="任务看板加载失败" description={error} action={<Button onClick={load}>重试</Button>} />}
    <Flex className="task-board-filters" gap={10} wrap align="center" justify="space-between">
      <Space wrap size={8}>
        <Input allowClear placeholder="搜索编号 / 名称 / 系统" value={search} onChange={(event) => setSearch(event.target.value)} style={{ width: 210 }} />
        <Select allowClear placeholder="全部项目" value={project} onChange={setProject} style={{ width: 140 }} options={[...new Set(data.tasks.map((task) => task.projectName).filter(Boolean))].map((value) => ({ value, label: value }))} />
        <Select allowClear placeholder="全部版本" value={version} onChange={setVersion} style={{ width: 120 }} options={[...new Set(data.tasks.map((task) => task.versionName).filter(Boolean))].map((value) => ({ value, label: value }))} />
        <Select allowClear placeholder="平台状态" value={platformStatus} onChange={setPlatformStatus} style={{ width: 120 }} options={[...new Set(data.tasks.map((task) => task.xqStatus).filter(Boolean))].map((value) => ({ value, label: value }))} />
        <Select mode="multiple" maxTagCount={0} maxTagPlaceholder={(omitted) => `我的状态 · ${omitted.length}项`} allowClear placeholder="我的状态" value={selectedStatuses} onChange={setSelectedStatuses} options={statuses} style={{ width: 145 }} />
        <Button type="text" onClick={() => { setSearch(''); setProject(undefined); setVersion(undefined); setPlatformStatus(undefined); setSelectedStatuses([]); }}>重置</Button>
      </Space>
      <Space>
        <Text type="secondary" aria-label="甘特图日期范围">{range ? `${range[0].format('YYYY-MM-DD')} ～ ${range[1].format('YYYY-MM-DD')}` : '无排期数据'}</Text>
        <Text type="secondary">共 {filtered.length} 条 / 总 {data.tasks.length}</Text>
        {overdue > 0 && <Tag color="warning">逾期 {overdue}</Tag>}
      </Space>
    </Flex>
    <TaskBoardGrid tasks={filtered} columns={displayedColumns} dimension={dimension} range={range} groupBy={groupBy} statuses={statuses} loading={loading} onEdit={edit} onCreateConversation={onCreateConversation} userKey={user.erp} />
    <Modal open={statsOpen} title={`${annualStats.year} 年个人状态统计`} footer={null} onCancel={() => setStatsOpen(false)} width={720}>
      <Select value={statsYear} onChange={setStatsYear} options={statsYears.map((value) => ({ value, label: `${value} 年` }))} style={{ width: 120, marginBottom: 16 }} />
      <Flex justify="space-between" gap={16} wrap>
        <Statistic title="提前完成任务" value={annualStats.earlyTaskCount} suffix="个" />
        <Statistic title="提前完成项目" value={annualStats.earlyProjectCount} suffix="个" />
        <Statistic title="按期完成任务" value={annualStats.onTimeTaskCount} suffix="个" />
        <Statistic title="延期完成任务" value={annualStats.lateTaskCount} suffix="个" />
        <Statistic title="终态缺计划" value={annualStats.unplannedTaskCount} suffix="个" />
        <Statistic title="状态切换" value={annualStats.transitionCount} suffix="次" />
      </Flex>
      <Text type="secondary">任务提前完成仅按“已上线”的切换时间与最终上线计划日期判断；中间阶段提前情况单独统计。</Text>
      <List
        header="提前完成任务明细"
        locale={{ emptyText: '本年度暂无提前完成任务' }}
        dataSource={annualStats.earlyTasks}
        renderItem={(item) => <List.Item>
          <List.Item.Meta
            title={`${item.task.requirementName || '未命名任务'}${item.task.projectName ? ` · ${item.task.projectName}` : ''}`}
            description={`${dayjs(item.entry.changedAt).format('YYYY-MM-DD HH:mm')} 上线，较最终计划日期 ${item.task[item.milestone.dateField]} 提前 ${item.days} 天`}
          />
        </List.Item>}
      />
      <div className="task-form-section-title">阶段节点统计</div>
      <Flex gap={16} wrap>
        <Statistic title="阶段提前" value={annualStats.earlyPhaseCount} suffix="次" />
        <Statistic title="阶段按期" value={annualStats.onTimePhaseCount} suffix="次" />
        <Statistic title="阶段延期" value={annualStats.latePhaseCount} suffix="次" />
        <Statistic title="阶段缺计划" value={annualStats.unplannedPhaseCount} suffix="次" />
      </Flex>
      <List
        header="阶段提前明细"
        locale={{ emptyText: '本年度暂无阶段提前记录' }}
        dataSource={annualStats.earlyPhases}
        renderItem={(item) => <List.Item>
          <List.Item.Meta
            title={`${item.task.requirementName || '未命名任务'} · ${item.milestone.label}`}
            description={`${dayjs(item.entry.changedAt).format('YYYY-MM-DD HH:mm')} 完成，较阶段计划日期 ${item.task[item.milestone.dateField]} 提前 ${item.days} 天`}
          />
        </List.Item>}
      />
    </Modal>
    <Modal
      className="task-edit-modal"
      open={!!editing}
      title={editing?.isNew ? '添加自定义任务' : editing?.isCustom ? '编辑自定义任务' : '任务详情与个人进度'}
      width={760}
      onCancel={() => setEditing(null)}
      onOk={save}
      okText="保存"
      confirmLoading={saving || syncingRequirement}
      footer={editing?.isCustom && !editing?.isNew ? [
        <Button className="task-edit-modal__delete" key="delete" danger onClick={confirmDeleteCustomTask}>删除个人任务</Button>,
        <Button key="cancel" onClick={() => setEditing(null)}>取消</Button>,
        <Button key="save" type="primary" loading={saving || syncingRequirement} onClick={save}>保存</Button>,
      ] : undefined}
      destroyOnHidden
    >
      <Form className="task-edit-form" form={form} layout="horizontal" labelCol={{ flex: '128px' }} wrapperCol={{ flex: 1 }} colon={false}>
        <div className="task-form-grid">
          <Form.Item name="requirementCode" label="需求编号" extra={editing?.isNew ? '输入 XQ 编码后自动同步需求信息' : null}><Input disabled={platformDisabled} placeholder="2026-XXX" suffix={syncingRequirement ? <LoadingOutlined spin /> : null} onBlur={(event) => { if (editing?.isNew) syncRequirementCode(event.target.value).catch((failure) => message.error(failure.message)); }} /></Form.Item>
          <Form.Item name="requirementName" label={editing?.isCustom ? '任务描述' : '需求名称'} rules={[{ required: true, whitespace: true, message: '请输入任务描述' }]}><Input disabled={platformDisabled} placeholder="输入任务描述" /></Form.Item>
          <Form.Item name="projectName" label="所属项目"><Input disabled={platformDisabled} placeholder="项目名称" /></Form.Item>
          <Form.Item name="versionName" label="版本"><Input disabled={platformDisabled} placeholder="如 9.22版本" /></Form.Item>
          <Form.Item name="systemName" label="系统名称"><Input disabled={platformDisabled} placeholder="如 有数" /></Form.Item>
          <Form.Item name="mainFunction" label="主要功能"><Input disabled={platformDisabled} placeholder="功能描述" /></Form.Item>
          <Form.Item name="frontendDev" label="前端"><Input disabled={platformDisabled} /></Form.Item>
          <Form.Item name="backendDev" label="后端"><Input disabled={platformDisabled} /></Form.Item>
          <Form.Item name="tester" label="测试"><Input disabled={platformDisabled} /></Form.Item>
          <Form.Item name="mainProduct" label="一号位（主研发）"><Input disabled={platformDisabled} /></Form.Item>
          {RANGE_FIELDS.map(({ name, label }) => <Form.Item className="task-form-wide" key={name} name={name} label={label}><RangePicker disabled={platformDisabled} style={{ width: '100%' }} /></Form.Item>)}
          <Form.Item name="releaseDate" label="发布日期" extra={!editing?.isCustom ? '以 XQ 需求发布日期为准，XQ 没有值时才展示这里填写的日期' : null}><DatePicker style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="workload" label="工作量（人天）"><InputNumber disabled={platformDisabled} min={0} step={0.5} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="xqStatus" label="XQ状态"><Input disabled /></Form.Item>
        </div>
        {!editing?.isCustom && <div className="task-form-section-title">可编辑字段</div>}
        <div className="task-form-grid">
          <Form.Item name="devStatus" label="开发状态"><Select options={statuses} /></Form.Item>
          <Form.Item name="progress" label="进度（%）"><InputNumber min={0} max={100} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="priority" label="优先级"><Select allowClear options={PRIORITIES} /></Form.Item>
          <Form.Item name="product" label="产品"><Input /></Form.Item>
        </div>
        {[['docLink', '需求文档链接'], ['apiDocLink', '接口文档链接'], ['highFidelityLink', '设计稿链接']].map(([field, label]) => <Form.Item key={field} name={field} label={label}><Input.TextArea rows={2} placeholder="每行一个 HTTP/HTTPS 链接" /></Form.Item>)}
        <Form.Item name="remark" label="备注"><Input.TextArea rows={4} /></Form.Item>
        {!editing?.isNew && <>
          <div className="task-form-section-title">个人状态日志</div>
          <List
            size="small"
            locale={{ emptyText: '暂无状态切换记录' }}
            dataSource={[...(editing?.statusHistory || [])].reverse()}
            renderItem={(entry) => <List.Item>
              <Text>{dayjs(entry.changedAt).format('YYYY-MM-DD HH:mm:ss')}　{statusLabel(entry.fromStatus)} → {statusLabel(entry.toStatus)}</Text>
            </List.Item>}
          />
        </>}
      </Form>
    </Modal>
  </main>;
}
