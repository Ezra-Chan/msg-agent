import React, { useMemo, useState } from 'react';
import { Button, Empty, Tag } from 'antd';
import { BranchesOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import { requirementEntriesOf, RequirementStatusTag } from '../utils/requirementRecords.jsx';

// 侧栏需求区块：只列需求，不再把会话搬一份进来；点需求进入详情页，那里统一看仓库、分支和会话。
export default function RequirementTree() {
  const convs = useStore((state) => state.convs);
  const requirementViewId = useStore((state) => state.requirementViewId);
  const searchText = useStore((state) => state.searchText);
  const openRequirementView = useStore((state) => state.openRequirementView);
  const records = useStore((state) => state.requirements);
  const [showArchived, setShowArchived] = useState(false);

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

  return (
    <div className="conversation-list requirement-tree">
      {!visible.length ? <div className="conversation-list__empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={keyword ? '没有匹配的需求' : showArchived ? '没有已归档的需求' : '还没有需求，点右上角「+」新建'} /></div> : null}
      {visible.map((item) => {
        const entries = requirementEntriesOf(item);
        const branches = [...new Set(entries.map((entry) => entry.branch).filter(Boolean))];
        const conversations = conversationsByRequirement.get(item.id) || [];
        const needs = conversations.filter((conversation) => conversation.lastStatus === 'needs_input').length;
        return (
          <div
            key={item.id}
            className={`conversation-row requirement-row${requirementViewId === item.id ? ' is-selected' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => openRequirementView(item.id)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openRequirementView(item.id);
              }
            }}
          >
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
