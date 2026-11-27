import React, { useMemo, useState } from 'react';
import { Button, Empty, Tag } from 'antd';
import { BranchesOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { fmtTime } from '../utils/format.js';
import { deriveState, StatusBadge } from '../utils/convStatus.jsx';
import { requirementEntriesOf, RequirementStatusTag } from '../utils/requirementRecords.jsx';

// 侧栏「需求」树：需求是会话的容器。点标题进入需求详情页，箭头展开该需求下的会话。
export default function RequirementTree() {
  const convs = useStore((state) => state.convs);
  const currentConvId = useStore((state) => state.currentConvId);
  const requirementViewId = useStore((state) => state.requirementViewId);
  const runningByConv = useStore((state) => state.runningByConv);
  const taskStageById = useStore((state) => state.taskStageById);
  const searchText = useStore((state) => state.searchText);
  const openConv = useStore((state) => state.openConv);
  const records = useStore((state) => state.requirements);
  const [showArchived, setShowArchived] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());

  const keyword = (searchText || '').trim().toLowerCase();
  const archivedCount = records.filter((item) => item.archived).length;
  const visible = records.filter((item) => item.archived === showArchived)
    .filter((item) => !keyword || `${item.title} ${item.boardTask?.requirementCode || ''}`.toLowerCase().includes(keyword));
  const conversationsByRequirement = useMemo(() => {
    const map = new Map();
    for (const conversation of convs) {
      if (!conversation.requirementId) continue;
      const list = map.get(conversation.requirementId) || [];
      list.push(conversation);
      map.set(conversation.requirementId, list);
    }
    return map;
  }, [convs]);

  const toggleExpanded = (id) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const open = (item) => setExpanded((current) => new Set([...current, item.id]));
  const renderConversation = (conversation) => (
    <div
      key={conversation.id}
      className={`conversation-row requirement-conversation-row${currentConvId === conversation.id ? ' is-selected' : ''}`}
      onClick={() => openConv(conversation.id)}
    >
      <div className="conversation-row__content">
        <div className="conversation-row__title-line">
          <span className="conversation-row__title" title={conversation.alias || conversation.title}>{conversation.alias || conversation.title}</span>
          {conversation.discussionOnly ? <Tag className="conversation-row__tag">讨论</Tag> : null}
        </div>
        <div className="conversation-row__meta">
          <StatusBadge state={deriveState(!!runningByConv[conversation.id], conversation.lastStatus, conversation.manuallyDone, taskStageById[runningByConv[conversation.id]])} />
          <span className="conversation-row__time">{conversation.msgCount || 0} 条 · {fmtTime(conversation.updatedAt)}</span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="conversation-list requirement-tree">
      {!visible.length ? <div className="conversation-list__empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={keyword ? '没有匹配的需求' : showArchived ? '没有已归档的需求' : '还没有需求，点上方「新建需求」开始'} /></div> : null}
      {visible.map((item) => {
        const entries = requirementEntriesOf(item);
        const branches = [...new Set(entries.map((entry) => entry.branch).filter(Boolean))];
        const conversations = conversationsByRequirement.get(item.id) || [];
        const needs = conversations.filter((conversation) => conversation.lastStatus === 'needs_input').length;
        const isExpanded = expanded.has(item.id);
        return (
          <section key={item.id} className="conversation-group requirement-group">
            <div
              className={`conversation-row requirement-row${requirementViewId === item.id ? ' is-selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-expanded={isExpanded}
              onClick={() => open(item)}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(item); } }}
            >
              <span className="requirement-row__chevron" onClick={(event) => { event.stopPropagation(); toggleExpanded(item.id); }}>
                {isExpanded ? <DownOutlined /> : <RightOutlined />}
              </span>
              <div className="conversation-row__content">
                <div className="conversation-row__title-line">
                  <span className="conversation-row__title" title={item.title}>{item.title}</span>
                  <RequirementStatusTag record={item} />
                </div>
                <div className="conversation-row__meta">
                  {entries.length ? (
                    <span className="requirement-row__branch" title={branches.join('、')}>
                      <BranchesOutlined />{branches.length === 1 ? branches[0] : `${entries.length} 个仓库`}
                    </span>
                  ) : <Tag className="conversation-row__tag">仅讨论</Tag>}
                  {item.clean === false ? <Tag color="gold" className="conversation-row__tag">有改动</Tag> : null}
                  {needs ? <Tag color="orange" className="conversation-row__tag">需拍板 {needs}</Tag> : null}
                </div>
              </div>
            </div>
            {isExpanded ? (
              <div className="conversation-group__items">
                {conversations.map(renderConversation)}
              </div>
            ) : null}
          </section>
        );
      })}
      {archivedCount || showArchived ? (
        <Button size="small" type="link" className="requirement-tree__archived" onClick={() => setShowArchived(!showArchived)}>
          {showArchived ? '查看进行中的需求' : `查看已归档（${archivedCount}）`}
        </Button>
      ) : null}
    </div>
  );
}
