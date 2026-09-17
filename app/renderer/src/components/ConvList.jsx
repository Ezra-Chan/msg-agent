import React, { useEffect, useState } from 'react';
import { Dropdown, App as AntApp, Empty, Input } from 'antd';
import { DownOutlined, FolderOutlined, RightOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { fmtTime } from '../utils/format.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';
import { isInboxConversation } from '../utils/conversationListState.mjs';

const INITIAL_VISIBLE = 5;
const LOAD_MORE_STEP = 5;
const GENERAL_GROUP = '__general__';
const MAX_ALIAS_LENGTH = 80;

function conversationProjects(conversation) {
  if (Array.isArray(conversation.projects) && conversation.projects.length) return conversation.projects;
  return conversation.lastProject ? [conversation.lastProject] : [];
}

function conversationTitle(conversation) {
  const rawTitle = typeof conversation.title === 'string'
    ? conversation.title
    : (conversation.title && typeof conversation.title.title === 'string' ? conversation.title.title : '新消息');
  return rawTitle.replace(/^\p{Extended_Pictographic}️?\s*(·\s*)?/u, '').trim() || rawTitle;
}

export default function ConvList() {
  const { modal, message } = AntApp.useApp();
  const convs = useStore((state) => state.convs);
  const currentConvId = useStore((state) => state.currentConvId);
  const runningByConv = useStore((state) => state.runningByConv);
  const taskStageById = useStore((state) => state.taskStageById);
  const statusFilter = useStore((state) => state.statusFilter);
  const searchText = useStore((state) => state.searchText);
  const openConv = useStore((state) => state.openConv);
  const deleteConv = useStore((state) => state.deleteConv);
  const refreshConvs = useStore((state) => state.refreshConvs);
  const [projectMeta, setProjectMeta] = useState({});
  const [collapsedGroups, setCollapsedGroups] = useState({});
  const [visibleByGroup, setVisibleByGroup] = useState({});

  useEffect(() => {
    if (!window.agent) return;
    window.agent.listProjects().then((result) => {
      const projects = Array.isArray(result) ? result : (result?.projects || []);
      const meta = {};
      for (const project of projects || []) {
        const normalizedPath = String(project.path || '').replace(/\\/g, '/').replace(/\/$/, '');
        meta[project.id] = {
          name: project.name || project.id,
          folder: normalizedPath.split('/').pop() || project.id,
        };
      }
      setProjectMeta(meta);
    }).catch(() => {});
  }, []);

  const projectName = (projectId) => {
    if (projectId === GENERAL_GROUP) return '通用会话';
    return projectMeta[projectId]?.name || projectId;
  };

  const projectFolder = (projectId) => projectMeta[projectId]?.folder || projectId;

  const items = (convs || [])
    .filter(isInboxConversation)
    .map((conversation) => ({
      ...conversation,
      _state: deriveState(!!runningByConv[conversation.id], conversation.lastStatus, conversation.manuallyDone, taskStageById[runningByConv[conversation.id]]),
    }));
  const keyword = (searchText || '').trim().toLowerCase();
  const filtered = items.filter((conversation) => {
    if (statusFilter === 'active' && conversation._state !== 'running') return false;
    if (statusFilter === 'needs' && conversation._state !== 'needs') return false;
    if (statusFilter === 'done' && conversation._state !== 'done') return false;
    if (!keyword) return true;
    const haystack = `${conversation.alias || ''} ${conversationTitle(conversation)} ${conversationProjects(conversation).join(' ')}`.toLowerCase();
    return haystack.includes(keyword);
  });

  const groups = [];
  const groupById = new Map();
  for (const conversation of filtered) {
    const projects = conversationProjects(conversation);
    const groupId = projects[0] || GENERAL_GROUP;
    let group = groupById.get(groupId);
    if (!group) {
        group = { id: groupId, name: projectName(groupId), folder: projectFolder(groupId), conversations: [] };
      groupById.set(groupId, group);
      groups.push(group);
    }
    group.conversations.push(conversation);
  }

  const copyToClipboard = async (text, successText) => {
    let copied = false;
    try {
      const result = await window.agent.copyText(text);
      copied = !!(result && result.ok);
    } catch (_) {}
    if (!copied) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (_) {}
    }
    if (copied) message.success(successText);
    else message.error('复制失败，请手动复制');
    return copied;
  };

  const menuFor = (conversation) => {
    const canMarkDone = conversation._state !== 'running' && conversation._state !== 'done';
    const menuItems = [];
    if (canMarkDone) menuItems.push({ key: 'markDone', label: '标记为已完成' });
    else if (conversation.manuallyDone) menuItems.push({ key: 'undoDone', label: '撤销「已完成」' });
    menuItems.push(
      { key: 'alias', label: '别名' },
      { key: 'resume', label: '复制到终端续接' },
      { key: 'del', label: '删除', danger: true },
    );
    return {
      items: menuItems,
      onClick: async ({ key, domEvent }) => {
        domEvent.stopPropagation();
      if (key === 'alias') {
        let alias = conversation.alias || '';
        const aliasInputRef = React.createRef();
        const saveAlias = async () => {
          const result = await window.agent.setConversationAlias(conversation.id, alias);
          if (!result?.ok) {
            message.error(result?.error || '保存失败');
            throw new Error(result?.error || '保存失败');
          }
          await refreshConvs();
          message.success(result.alias ? '别名已保存' : '别名已清除');
        };
        let aliasModal;
        aliasModal = modal.confirm({
          title: '设置会话别名',
            afterOpenChange: (open) => {
              if (open) aliasInputRef.current?.focus();
            },
            content: (
              <Input
                ref={aliasInputRef}
                allowClear
                defaultValue={alias}
              maxLength={MAX_ALIAS_LENGTH}
              placeholder="例如：修复登录页白屏"
              onChange={(event) => { alias = event.target.value; }}
              onPressEnter={(event) => {
                if (event.nativeEvent.isComposing) return;
                event.preventDefault();
                aliasModal?.update({ okButtonProps: { loading: true } });
                saveAlias()
                  .then(() => aliasModal?.destroy())
                  .catch(() => aliasModal?.update({ okButtonProps: { loading: false } }));
              }}
            />
          ),
          okText: '保存',
          cancelText: '取消',
          onOk: saveAlias,
        });
        } else if (key === 'markDone' || key === 'undoDone') {
          const done = key === 'markDone';
          try {
            const result = await window.agent.markDone(conversation.id, done);
            if (result && result.ok) {
              await refreshConvs();
              message.success(done ? '已标记为完成' : '已撤销');
            } else message.error('操作失败');
          } catch (_) {
            message.error('操作失败');
          }
        } else if (key === 'resume') {
          const result = await window.agent.resumeCmd(conversation.id);
          if (result && result.ok) await copyToClipboard(result.cmd, '已复制续接命令，终端粘贴即可继续对话');
          else message.warning((result && result.error) || '无法生成续接命令');
        } else if (key === 'del') {
          modal.confirm({
            title: '确认删除',
            content: `删除「${conversation.title || '新消息'}」？其处理记录和附件一并清理，不可恢复。`,
            okText: '删除',
            okType: 'danger',
            cancelText: '取消',
            onOk: () => deleteConv(conversation.id),
          });
        }
      },
    };
  };

  const renderConversation = (conversation) => {
    const projects = conversationProjects(conversation);
    const originalTitle = conversationTitle(conversation);
    const title = conversation.alias || originalTitle;
    return (
      <Dropdown key={conversation.id} menu={menuFor(conversation)} trigger={['contextMenu']}>
        <div
          className={`conversation-row${conversation._state === 'running' ? ' conv-row-running' : ''}${currentConvId === conversation.id ? ' is-selected' : ''}`}
          onClick={() => openConv(conversation.id)}
        >
          <div className="conversation-row__title-line">
            <span className="conversation-row__title" title={conversation.alias ? `${conversation.alias} · ${originalTitle}` : title}>{title}</span>
            {projects.length > 1 ? (
              <span className="conversation-row__project-count" title={projects.map(projectName).join(' · ')}>+{projects.length - 1}</span>
            ) : null}
          </div>
          <div className="conversation-row__meta">
            <StatusBadge state={conversation._state} />
            <span className="conversation-row__time">{conversation.msgCount || 0} 条 · {fmtTime(conversation.updatedAt)}</span>
          </div>
        </div>
      </Dropdown>
    );
  };

  if (!filtered.length) {
    const emptyDescription = keyword ? '没有匹配的会话' : (statusFilter === 'all' ? '还没有消息' : '此状态下暂无消息');
    return <div className="conversation-list__empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} /></div>;
  }

  const showCount = statusFilter === 'done' || !!keyword;
  const countLabel = keyword ? `匹配到 ${filtered.length} 条` : `已完成 ${filtered.length} 条`;

  return (
    <div className="conversation-list">
      {showCount ? <div className="conversation-list__count">{countLabel}</div> : null}
      {groups.map((group) => {
        const collapsed = !!collapsedGroups[group.id];
        const visibleCount = visibleByGroup[group.id] || INITIAL_VISIBLE;
        const visibleConversations = group.conversations.slice(0, visibleCount);
        const remaining = Math.max(0, group.conversations.length - visibleConversations.length);
        return (
          <section className="conversation-group" key={group.id}>
            <button
              type="button"
              className="conversation-group__header"
              aria-expanded={!collapsed}
              onClick={() => setCollapsedGroups((current) => ({ ...current, [group.id]: !current[group.id] }))}
            >
              <span className="conversation-group__chevron">{collapsed ? <RightOutlined /> : <DownOutlined />}</span>
              <FolderOutlined className="conversation-group__folder" />
              <span className="conversation-group__name" title={group.name}>{group.name}</span>
              {group.id !== GENERAL_GROUP ? (
                <span className="conversation-group__id" title={group.folder}>{group.folder}</span>
              ) : null}
              <span className="conversation-group__count">{group.conversations.length}</span>
            </button>
            {!collapsed ? (
              <div className="conversation-group__items">
                {visibleConversations.map(renderConversation)}
                {remaining ? (
                  <button
                    type="button"
                    className="conversation-group__more"
                    onClick={() => setVisibleByGroup((current) => ({
                      ...current,
                      [group.id]: Math.min((current[group.id] || INITIAL_VISIBLE) + LOAD_MORE_STEP, group.conversations.length),
                    }))}
                  >
                    加载更多 <span>剩余 {remaining} 条</span>
                  </button>
                ) : null}
                {visibleConversations.length > INITIAL_VISIBLE ? (
                  <button
                    type="button"
                    className="conversation-group__more conversation-group__more--collapse"
                    onClick={() => setVisibleByGroup((current) => ({ ...current, [group.id]: INITIAL_VISIBLE }))}
                  >
                    收起会话列表
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
