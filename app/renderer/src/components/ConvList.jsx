import React, { useEffect, useMemo, useState } from 'react';
import { Dropdown, App as AntApp, Button, Checkbox, Empty, Input, Tag } from 'antd';
import { BranchesOutlined, CheckSquareOutlined, DeleteOutlined, DownOutlined, EditOutlined, FileTextOutlined, FolderOutlined, PlusOutlined, PushpinFilled, RightOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { fmtTime } from '../utils/format.js';
import { deriveState, isActiveState, StatusBadge } from '../utils/convStatus.jsx';
import { buildConversationGroup, conversationProjects, GENERAL_CONVERSATION_GROUP } from '../utils/conversationGroups.mjs';
import { isInboxConversation } from '../utils/conversationListState.mjs';
import { splitByKeyword } from '../utils/searchSnippet.mjs';

const INITIAL_VISIBLE = 5;
const LOAD_MORE_STEP = 5;
const MAX_ALIAS_LENGTH = 80;
const MAX_GROUP_NAME_LENGTH = 80;
const MAX_TAG_NAME_LENGTH = 20;

function conversationTitle(conversation) {
  const rawTitle = typeof conversation.title === 'string'
    ? conversation.title
    : (conversation.title && typeof conversation.title.title === 'string' ? conversation.title.title : '新消息');
  return rawTitle.replace(/^\p{Extended_Pictographic}️?\s*(·\s*)?/u, '').trim() || rawTitle;
}

export default function ConvList() {
  const { modal, message } = AntApp.useApp();
  const convs = useStore((state) => state.convs);
  const requirements = useStore((state) => state.requirements);
  const currentConvId = useStore((state) => state.currentConvId);
  const runningByConv = useStore((state) => state.runningByConv);
  const taskStageById = useStore((state) => state.taskStageById);
  const statusFilter = useStore((state) => state.statusFilter);
  const tagFilter = useStore((state) => state.tagFilter);
  const setTagFilter = useStore((state) => state.setTagFilter);
  const searchText = useStore((state) => state.searchText);
  const openConv = useStore((state) => state.openConv);
  const deleteConv = useStore((state) => state.deleteConv);
  const deleteConvs = useStore((state) => state.deleteConvs);
  const refreshConvs = useStore((state) => state.refreshConvs);
  const openRequirementView = useStore((state) => state.openRequirementView);
  const groupViewCommand = useStore((state) => state.groupViewCommand);
  const [projectMeta, setProjectMeta] = useState({});
  const [collapsedGroups, setCollapsedGroups] = useState({});
  const [visibleByGroup, setVisibleByGroup] = useState({});
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [conversationTags, setConversationTags] = useState([]);
  const [groupNames, setGroupNames] = useState({});

  const refreshTags = async () => {
    if (!window.agent) return [];
    const tags = await window.agent.listConversationTags();
    const list = Array.isArray(tags) ? tags : [];
    setConversationTags(list);
    return list;
  };

  useEffect(() => { refreshTags().catch(() => {}); }, []);

  useEffect(() => {
    window.agent?.listConversationGroups?.()
      .then((names) => setGroupNames(names && typeof names === 'object' && !Array.isArray(names) ? names : {}))
      .catch(() => {});
  }, []);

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
    if (projectId === GENERAL_CONVERSATION_GROUP) return '通用会话';
    return projectMeta[projectId]?.name || projectId;
  };

  const projectFolder = (projectId) => projectMeta[projectId]?.folder || projectId;

  const items = (convs || [])
    .filter(isInboxConversation)
    .map((conversation) => ({
      ...conversation,
      _state: deriveState(!!runningByConv[conversation.id], conversation.lastStatus, conversation.manuallyDone, taskStageById[runningByConv[conversation.id]]),
    }));
  const searchQuery = (searchText || '').trim();
  const keyword = searchQuery.toLowerCase();
  const tagById = useMemo(() => new Map(conversationTags.map((tag) => [tag.id, tag])), [conversationTags]);
  const usedTagIds = useMemo(() => new Set(items.flatMap((conversation) => conversation.tags || [])), [items]);
  const filterableTags = conversationTags.filter((tag) => usedTagIds.has(tag.id));
  const selectedTag = tagFilter ? tagById.get(tagFilter) : null;
  // 关键词匹配已在主进程 store.listConversations 里做过(别名/标题/项目/消息全文)，
  // 这里只做状态与标签过滤；再按标题过滤一次会把全文命中的会话全丢掉。
  const filtered = items.filter((conversation) => {
    if (statusFilter === 'active' && !isActiveState(conversation._state)) return false;
    if (statusFilter === 'needs' && conversation._state !== 'needs') return false;
    if (statusFilter === 'done' && conversation._state !== 'done') return false;
    if (selectedTag && !(conversation.tags || []).includes(selectedTag.id)) return false;
    return true;
  });
  const deletableIds = filtered.filter((conversation) => !runningByConv[conversation.id]).map((conversation) => conversation.id);
  const selectedCount = deletableIds.filter((id) => selectedIds.has(id)).length;
  const allSelected = deletableIds.length > 0 && selectedCount === deletableIds.length;
  const pinnedConversations = filtered.filter((conversation) => conversation.pinned);
  const projectConversations = filtered.filter((conversation) => !conversation.pinned);

  useEffect(() => {
    const available = new Set(items.filter((conversation) => !runningByConv[conversation.id]).map((conversation) => conversation.id));
    setSelectedIds((current) => new Set([...current].filter((id) => available.has(id))));
  }, [convs, runningByConv]);

  const requirementTitles = useMemo(
    () => new Map((requirements || []).map((item) => [item.id, item.title])),
    [requirements],
  );
  const groups = [];
  const groupById = new Map();
  for (const conversation of projectConversations) {
    const requirementTitle = conversation.requirementId ? requirementTitles.get(conversation.requirementId) : null;
    const builtGroup = buildConversationGroup(conversation, {
      requirementTitle,
      projectName,
      projectFolder,
      groupNames,
    });
    const groupId = builtGroup.id;
    let group = groupById.get(groupId);
    if (!group) {
      group = builtGroup;
      groupById.set(groupId, group);
      groups.push(group);
    }
    group.conversations.push(conversation);
  }
  const latestTime = (group) => group.conversations.reduce((max, conversation) => Math.max(max, Number(conversation.updatedAt) || 0), 0);
  groups.sort((a, b) => latestTime(b) - latestTime(a));

  useEffect(() => {
    if (!groupViewCommand) return;
    setCollapsedGroups(groupViewCommand.action === 'collapse'
      ? Object.fromEntries(groups.map((group) => [group.id, true]))
      : {});
  }, [groupViewCommand]);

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

  const toggleConversationTag = async (conversation, tagId) => {
    const current = conversation.tags || [];
    const removing = current.includes(tagId);
    const next = removing ? current.filter((id) => id !== tagId) : [...current, tagId];
    try {
      const result = await window.agent.setConversationTags(conversation.id, next);
      if (!result?.ok) throw new Error(result?.error || '保存标签失败');
      if (removing && tagFilter === tagId) setTagFilter(null);
      await refreshConvs();
    } catch (error) {
      message.error(error.message || '保存标签失败');
    }
  };

  const showTagEditModal = (tag = null, onSaved) => {
    let name = tag?.name || '';
    const inputRef = React.createRef();
    const saveTag = async () => {
      const result = await window.agent.saveConversationTag(tag ? { ...tag, name } : { name });
      if (!result?.ok) {
        message.error(result?.error || '保存标签失败');
        throw new Error(result?.error || '保存标签失败');
      }
      const nextTags = await refreshTags();
      await refreshConvs();
      message.success(tag ? '标签已更新' : '标签已新增');
      return nextTags;
    };
    let tagModal;
    tagModal = modal.confirm({
      title: tag ? '编辑标签' : '新增标签',
      afterOpenChange: (open) => { if (open) inputRef.current?.focus(); },
      content: (
        <Input
          ref={inputRef}
          allowClear
          defaultValue={name}
          maxLength={MAX_TAG_NAME_LENGTH}
          placeholder="例如：紧急"
          onChange={(event) => { name = event.target.value; }}
          onPressEnter={(event) => {
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            tagModal?.update({ okButtonProps: { loading: true } });
            saveTag()
              .then((nextTags) => {
                tagModal?.destroy();
                onSaved?.(nextTags);
              })
              .catch(() => tagModal?.update({ okButtonProps: { loading: false } }));
          }}
        />
      ),
      okText: '保存',
      cancelText: '取消',
      onOk: async () => {
        const nextTags = await saveTag();
        onSaved?.(nextTags);
      },
    });
  };

  const showTagsModal = () => {
    const renderContent = (tags) => (
      <div className="conversation-tags-modal">
        <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => showTagEditModal(null, updateTagsModal)}>
          新增标签
        </Button>
        <div className="conversation-tags-modal__list">
          {tags.map((tag) => (
            <div className="conversation-tags-modal__row" key={tag.id}>
              <span title={tag.name}>{tag.name}</span>
              <span>
                <Button size="small" type="text" onClick={() => showTagEditModal(tag, updateTagsModal)}>编辑</Button>
                <Button
                  size="small"
                  type="text"
                  danger
                  onClick={() => modal.confirm({
                    title: '删除标签',
                    content: `确定删除「${tag.name}」吗？已打该标签的会话会同步移除。`,
                    okText: '删除',
                    okButtonProps: { danger: true },
                    cancelText: '取消',
                    onOk: async () => {
                      const result = await window.agent.deleteConversationTag(tag.id);
                      if (!result?.ok) throw new Error('删除标签失败');
                      const nextTags = await refreshTags();
                      if (tagFilter === tag.id && !nextTags.some((item) => item.id === tag.id)) setTagFilter(null);
                      await refreshConvs();
                      updateTagsModal(nextTags);
                      message.success('标签已删除');
                    },
                  })}
                >删除</Button>
              </span>
            </div>
          ))}
          {!tags.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无标签" /> : null}
        </div>
      </div>
    );
    const updateTagsModal = (tags) => { tagsModal?.update({ content: renderContent(tags) }); };
    const tagsModal = modal.info({
      title: '维护标签',
      width: 420,
      content: renderContent(conversationTags),
      okText: '关闭',
      onOk: () => {},
    });
  };

  const startNewConversationInGroup = async (group) => {
    if (group.kind === 'requirement') {
      const requirement = (requirements || []).find((item) => item.id === group.requirementId);
      if (!requirement?.projectId) {
        message.error('需求不存在或缺少主项目');
        return;
      }
      try {
        const conversation = await window.agent.createConversation(requirement.projectId, undefined, undefined, requirement.id);
        await refreshConvs();
        await openConv(conversation.id);
      } catch (error) {
        message.error(error?.message || '新建会话失败');
      }
      return;
    }
    const state = useStore.getState();
    state.backToInbox();
    if (group.projectIds?.length > 1) state.setPendingProjectIds(group.projectIds);
    else if (group.projectId) state.setPendingProjectId(group.projectId);
    state.requestFocus('composer');
  };

  const renameGroup = (group) => {
    let name = group.name || '';
    const inputRef = React.createRef();
    const saveName = async () => {
      const result = await window.agent.setConversationGroupName(group.id, name);
      if (!result?.ok) {
        message.error(result?.error || '保存分组名失败');
        throw new Error(result?.error || '保存分组名失败');
      }
      setGroupNames((current) => {
        const next = { ...current };
        if (result.name) next[group.id] = result.name;
        else delete next[group.id];
        return next;
      });
      message.success(result.name ? '分组名已保存' : '已恢复默认分组名');
    };
    let renameModal;
    renameModal = modal.confirm({
      title: '修改分组名',
      afterOpenChange: (open) => { if (open) inputRef.current?.focus({ cursor: 'all' }); },
      content: (
        <Input
          ref={inputRef}
          allowClear
          defaultValue={name}
          maxLength={MAX_GROUP_NAME_LENGTH}
          placeholder="留空恢复默认分组名"
          onChange={(event) => { name = event.target.value; }}
          onPressEnter={(event) => {
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            renameModal?.update({ okButtonProps: { loading: true } });
            saveName()
              .then(() => renameModal?.destroy())
              .catch(() => renameModal?.update({ okButtonProps: { loading: false } }));
          }}
        />
      ),
      okText: '保存',
      cancelText: '取消',
      onOk: saveName,
    });
  };

  const groupMenuFor = (group) => ({
    items: [
      { key: 'new', label: '新建会话', icon: <PlusOutlined /> },
      ...(group.kind !== 'requirement'
        ? [{ key: 'rename', label: '修改分组名', icon: <EditOutlined /> }]
        : []),
      ...(group.kind === 'requirement'
        ? [{ key: 'viewRequirement', label: '查看需求', icon: <FileTextOutlined /> }]
        : []),
    ],
    onClick: ({ key, domEvent }) => {
      domEvent.stopPropagation();
      if (key === 'new') startNewConversationInGroup(group);
      else if (key === 'rename') renameGroup(group);
      else if (key === 'viewRequirement') openRequirementView(group.requirementId);
    },
  });

  const menuFor = (conversation) => {
    const canMarkDone = !isActiveState(conversation._state) && conversation._state !== 'done';
    const menuItems = [];
    menuItems.push({ key: 'pin', label: conversation.pinned ? '取消置顶' : '置顶' });
    if (canMarkDone) menuItems.push({ key: 'markDone', label: '标记为已完成' });
    else if (conversation.manuallyDone) menuItems.push({ key: 'undoDone', label: '撤销「已完成」' });
    menuItems.push(
      { key: 'alias', label: '别名' },
      {
        key: 'tags',
        label: '标签',
        children: [
          ...conversationTags.map((tag) => ({
            key: `tag:${tag.id}`,
            label: (conversation.tags || []).includes(tag.id) ? `✓ ${tag.name}` : tag.name,
          })),
          { type: 'divider' },
          { key: 'maintainTags', label: '维护标签' },
        ],
      },
      { key: 'resume', label: '复制到终端续接' },
      { key: 'batch', label: '批量管理', icon: <CheckSquareOutlined /> },
      { key: 'del', label: runningByConv[conversation.id] ? '任务执行中，暂不能删除' : '删除', danger: true, disabled: !!runningByConv[conversation.id] },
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
      } else if (key.startsWith('tag:')) {
        await toggleConversationTag(conversation, key.slice(4));
      } else if (key === 'maintainTags') {
        showTagsModal();
      } else if (key === 'pin') {
        try {
          const result = await window.agent.setConversationPinned(conversation.id, !conversation.pinned);
          if (result?.ok) {
            await refreshConvs();
            message.success(conversation.pinned ? '已取消置顶' : '已置顶');
          } else message.error('操作失败');
        } catch (_) {
          message.error('操作失败');
        }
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
        } else if (key === 'batch') {
          // 从某个会话右键进入批量管理时，默认勾选该会话（执行中的会话不可选）
          setSelectedIds(runningByConv[conversation.id] ? new Set() : new Set([conversation.id]));
          setBatchMode(true);
        } else if (key === 'del') {
          modal.confirm({
            title: '确认删除',
            content: `删除「${conversation.title || '新消息'}」？其处理记录和附件一并清理，不可恢复。`,
            okText: '删除',
            okType: 'danger',
            cancelText: '取消',
            onOk: async () => {
              try {
                await deleteConv(conversation.id);
                message.success('会话已删除');
              } catch (error) {
                message.error(error?.message || '删除会话失败');
                throw error;
              }
            },
          });
        }
      },
    };
  };

  const toggleSelected = (conversation) => {
    if (runningByConv[conversation.id]) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(conversation.id)) next.delete(conversation.id);
      else next.add(conversation.id);
      return next;
    });
  };

  const cancelBatchMode = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
  };

  const confirmBatchDelete = () => {
    const targets = deletableIds.filter((id) => selectedIds.has(id));
    if (!targets.length) return;
    modal.confirm({
      title: `删除选中的 ${targets.length} 个会话？`,
      content: '会话消息、附件及关联终端记录将被永久删除，此操作不可撤销。',
      okText: '批量删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteConvs(targets);
          cancelBatchMode();
          message.success(`已删除 ${targets.length} 个会话`);
        } catch (error) {
          message.error(error?.message || '批量删除会话失败');
          throw error;
        }
      },
    });
  };

  const renderConversation = (conversation) => {
    const projects = conversationProjects(conversation);
    const originalTitle = conversationTitle(conversation);
    const title = conversation.alias || originalTitle;
    const checked = selectedIds.has(conversation.id);
    const selectionDisabled = !!runningByConv[conversation.id];
    return (
      <Dropdown key={conversation.id} menu={menuFor(conversation)} trigger={batchMode ? [] : ['contextMenu']} disabled={batchMode}>
        <div
          className={`conversation-row${isActiveState(conversation._state) ? ' conv-row-running' : ''}${currentConvId === conversation.id ? ' is-selected' : ''}${checked ? ' is-batch-selected' : ''}${batchMode ? ' is-batch-mode' : ''}`}
          onClick={() => batchMode ? toggleSelected(conversation) : openConv(conversation.id, searchQuery ? { searchQuery } : undefined)}
          aria-disabled={batchMode && selectionDisabled}
        >
          {batchMode ? (
            <Checkbox
              className="conversation-row__selector"
              checked={checked}
              disabled={selectionDisabled}
              aria-label={selectionDisabled ? `${title}正在执行，不能删除` : `选择会话${title}`}
              onClick={(event) => event.stopPropagation()}
              onChange={() => toggleSelected(conversation)}
            />
          ) : null}
          <div className="conversation-row__content">
          <div className="conversation-row__title-line">
            <span className="conversation-row__title" title={conversation.alias ? `${conversation.alias} · ${originalTitle}` : title}>{title}</span>
            {conversation.pinned ? <PushpinFilled className="conversation-row__pin" /> : null}
            {projects.length > 1 ? (
              <span className="conversation-row__project-count" title={projects.map(projectName).join(' · ')}>+{projects.length - 1}</span>
            ) : null}
          </div>
          {keyword && conversation.matchSnippet ? (
            <div className="conversation-row__snippet" title={conversation.matchSnippet}>
              {splitByKeyword(conversation.matchSnippet, keyword).map((part, index) => (
                part.match
                  ? <mark key={index}>{part.text}</mark>
                  : <span key={index}>{part.text}</span>
              ))}
            </div>
          ) : null}
          <div className="conversation-row__meta">
            <StatusBadge state={conversation._state} />
            <span className="conversation-row__tags">
              {(conversation.tags || []).map((tagId) => tagById.get(tagId)).filter(Boolean).map((tag) => (
                <Tag className="conversation-row__tag" key={tag.id} title={tag.name}>{tag.name}</Tag>
              ))}
            </span>
            <span className="conversation-row__time">{conversation.msgCount || 0} 条 · {fmtTime(conversation.updatedAt)}</span>
          </div>
          </div>
        </div>
      </Dropdown>
    );
  };

  if (!filtered.length) {
    const emptyDescription = keyword || selectedTag ? '没有匹配的会话' : (statusFilter === 'all' ? '还没有消息' : '此状态下暂无消息');
    return (
      <div className="conversation-list">
        {filterableTags.length ? (
          <div className="conversation-tags-filter">
            {filterableTags.map((tag) => (
              <Tag.CheckableTag
                key={tag.id}
                checked={tagFilter === tag.id}
                onChange={() => setTagFilter(tagFilter === tag.id ? null : tag.id)}
              >
                {tag.name}
              </Tag.CheckableTag>
            ))}
          </div>
        ) : null}
        <div className="conversation-list__empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} /></div>
      </div>
    );
  }

  const showCount = statusFilter === 'done' || !!keyword || !!selectedTag;
  const countLabel = keyword || selectedTag ? `匹配到 ${filtered.length} 条` : `已完成 ${filtered.length} 条`;

  return (
    <div className="conversation-list">
      {filterableTags.length ? (
        <div className="conversation-tags-filter">
          {filterableTags.map((tag) => (
            <Tag.CheckableTag
              key={tag.id}
              checked={tagFilter === tag.id}
              onChange={() => setTagFilter(tagFilter === tag.id ? null : tag.id)}
            >
              {tag.name}
            </Tag.CheckableTag>
          ))}
        </div>
      ) : null}
      {batchMode || showCount ? <div className="conversation-list__toolbar">
        {batchMode ? (
          <>
            <Checkbox
              checked={allSelected}
              indeterminate={selectedCount > 0 && !allSelected}
              disabled={!deletableIds.length}
              onChange={() => setSelectedIds(allSelected ? new Set() : new Set(deletableIds))}
            >全选</Checkbox>
            <span className="conversation-list__selected-count">已选 {selectedCount} 项</span>
            <Button size="small" type="text" onClick={cancelBatchMode}>取消</Button>
            <Button size="small" danger type="primary" icon={<DeleteOutlined />} disabled={!selectedCount} onClick={confirmBatchDelete}>删除</Button>
          </>
        ) : (
          <span className="conversation-list__count">{countLabel}</span>
        )}
      </div> : null}
      {pinnedConversations.length ? (
        <section className="conversation-group conversation-group--pinned">
          <div className="conversation-group__header conversation-group__header--static">
            <span className="conversation-group__chevron"><PushpinFilled /></span>
            <span className="conversation-group__name">置顶</span>
            <span className="conversation-group__count">{pinnedConversations.length}</span>
          </div>
          <div className="conversation-group__items">
            {pinnedConversations.map(renderConversation)}
          </div>
        </section>
      ) : null}
      {groups.map((group) => {
        const collapsed = !!collapsedGroups[group.id];
        const visibleCount = visibleByGroup[group.id] || INITIAL_VISIBLE;
        const visibleConversations = group.conversations.slice(0, visibleCount);
        const remaining = Math.max(0, group.conversations.length - visibleConversations.length);
        return (
          <section className="conversation-group" key={group.id}>
            <Dropdown menu={groupMenuFor(group)} trigger={['contextMenu']}>
              <button
                type="button"
                className="conversation-group__header"
                aria-expanded={!collapsed}
                onClick={() => setCollapsedGroups((current) => ({ ...current, [group.id]: !current[group.id] }))}
              >
                <span className="conversation-group__chevron">{collapsed ? <RightOutlined /> : <DownOutlined />}</span>
                {group.kind === 'requirement'
                  ? <BranchesOutlined className="conversation-group__folder" />
                  : <FolderOutlined className="conversation-group__folder" />}
                <span className="conversation-group__name" title={group.name}>{group.name}</span>
                {group.id !== GENERAL_CONVERSATION_GROUP ? (
                  <span className="conversation-group__id" title={group.folder}>{group.folder}</span>
                ) : null}
                <span className="conversation-group__count">{group.conversations.length}</span>
              </button>
            </Dropdown>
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
