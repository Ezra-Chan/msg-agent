import React, { useEffect, useState } from 'react';
import { Alert, App, Flex, Input, Modal, Select, Typography } from 'antd';
import { boardRequirementOptions } from '../../../../lib/task-board-requirement.mjs';
import { useStore } from '../store.js';

const TYPE = { FEATURE: 'feature', FIX: 'fix' };

// 新建需求只收集名称、类型、关联项目和可选的看板任务/会话；仓库与分支在需求详情页配置。
export default function RequirementCreateModal({ open, onClose, onCreated }) {
  const { message } = App.useApp();
  const [projects, setProjects] = useState([]);
  const [projectIds, setProjectIds] = useState([]);
  const [boardTasks, setBoardTasks] = useState([]);
  const [boardTaskKey, setBoardTaskKey] = useState('');
  const [linkable, setLinkable] = useState([]);
  const [linkConversationId, setLinkConversationId] = useState(null);
  const [title, setTitle] = useState('');
  const [type, setType] = useState(TYPE.FEATURE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    window.agent.listProjects().then((result) => {
      const items = result.projects || [];
      if (cancelled) return;
      setProjects(items);
      setProjectIds((current) => current.length ? current : items[0] ? [items[0].id] : []);
    }).catch((failure) => { if (!cancelled) setError(failure.message); });
    window.agent.taskBoard.list().then((result) => {
      if (!result.ok || cancelled) return;
      setBoardTasks(boardRequirementOptions(result.data.tasks));
    }).catch(() => {});
    window.agent.listConversations().then((items) => { if (!cancelled) setLinkable(items || []); }).catch(() => {});
    return () => { cancelled = true; };
  }, [open]);

  const reset = () => { setTitle(''); setBoardTaskKey(''); setLinkConversationId(null); setType(TYPE.FEATURE); setError(''); };
  const close = () => { reset(); onClose(); };
  const create = async () => {
    setSaving(true); setError('');
    try {
      const boardTask = boardTasks.find((item) => item.key === boardTaskKey);
      const conversationId = linkConversationId || undefined;
      const item = boardTask
        ? await window.agent.createRequirementFromTask(projectIds[0], boardTask, title.trim(), conversationId, projectIds)
        : await window.agent.createRequirement(projectIds[0], title.trim(), type, conversationId, projectIds);
      if (conversationId === useStore.getState().currentConvId) await useStore.getState().reloadCurrent();
      await useStore.getState().refreshConvs();
      message.success('需求已创建');
      reset();
      onCreated(item);
    } catch (failure) {
      setError(failure.message);
    } finally { setSaving(false); }
  };

  return (
    <Modal open={open} title="新建需求" okText="创建" cancelText="取消" confirmLoading={saving} destroyOnHidden
      okButtonProps={{ disabled: !title.trim() || !projectIds.length }} onOk={create} onCancel={close}>
      <Flex vertical gap={10}>
        {error ? <Alert type="error" title={error} /> : null}
        <Select aria-label="需求关联项目" mode="multiple" showSearch optionFilterProp="label" value={projectIds} onChange={setProjectIds}
          options={projects.map((item) => ({ value: item.id, label: item.name || item.id }))} placeholder="选择一个或多个关联项目" />
        <Select aria-label="从个人任务看板选择需求" showSearch allowClear optionFilterProp="label" value={boardTaskKey || undefined}
          placeholder="从个人任务看板选择（可选）" notFoundContent="暂无可选择的看板需求"
          options={boardTasks.map((task) => ({ value: task.key, label: `${task.requirementName}${task.requirementCode ? ` · ${task.requirementCode}` : ''}` }))}
          onChange={(value) => { setBoardTaskKey(value || ''); const task = boardTasks.find((item) => item.key === value); if (task) setTitle(task.requirementName); }} />
        <Select aria-label="关联已有会话" showSearch allowClear optionFilterProp="label" value={linkConversationId || undefined}
          placeholder="关联已有会话（可选）" onChange={(value) => setLinkConversationId(value || null)}
          options={linkable.filter((item) => !item.requirementId && !item.selfDev && !item.globalEntry).map((item) => ({ value: item.id, label: item.alias || item.title }))} />
        <Flex gap={8}>
          <Select aria-label="需求类型" value={type} onChange={setType} options={[{ value: TYPE.FEATURE, label: '需求' }, { value: TYPE.FIX, label: '缺陷' }]} />
          <Input placeholder="需求名称" maxLength={120} value={title} onChange={({ target }) => setTitle(target.value)}
            onPressEnter={() => { if (title.trim() && projectIds.length) create(); }} />
        </Flex>
        <Typography.Text type="secondary">创建后进入需求详情页配置仓库与分支；关联会话会保留聊天记录并切换到该需求。</Typography.Text>
      </Flex>
    </Modal>
  );
}
