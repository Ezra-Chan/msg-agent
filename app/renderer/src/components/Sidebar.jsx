import React, { useEffect, useRef, useState } from 'react';
import { Flex, Button, Dropdown, Input, Segmented } from 'antd';
import {
  ArrowsAltOutlined, DownOutlined, EditOutlined, ImportOutlined, MoreOutlined, PlusOutlined,
  ProjectOutlined, RightOutlined, RobotOutlined, SearchOutlined, ShrinkOutlined,
} from '@ant-design/icons';
import { useStore } from '../store.js';
import { isGlobalAssistantProcessing, isInboxConversation } from '../utils/conversationListState.mjs';
import ConvList from './ConvList.jsx';
import RequirementTree from './RequirementTree.jsx';
import RequirementCreateModal from './RequirementCreateModal.jsx';

// 计数徽标放进文字流里，不再绝对定位到文字右上角，避免被 Segmented 的 overflow 裁掉。
function FilterLabel({ text, count, color }) {
  return (
    <span className="filter-label">
      <span>{text}</span>
      {count ? <span className="filter-label__count" style={{ background: color }}>{count}</span> : null}
    </span>
  );
}

// 左侧栏：一个收件箱列表承载所有会话（含需求会话），需求作为可折叠的高频区块置顶展示。
// 「开发 msg-agent」入口移到顶部 logo 双击。
export default function Sidebar() {
  const openGlobalEntry = useStore((s) => s.openGlobalEntry);
  const backToInbox = useStore((s) => s.backToInbox);
  const openExternalSessionImport = useStore((s) => s.openExternalSessionImport);
  const refreshConvs = useStore((s) => s.refreshConvs);
  const statusFilter = useStore((s) => s.statusFilter);
  const setStatusFilter = useStore((s) => s.setStatusFilter);
  const searchText = useStore((s) => s.searchText);
  const setSearchText = useStore((s) => s.setSearchText);
  const focusRequest = useStore((s) => s.focusRequest);
  const requestFocus = useStore((s) => s.requestFocus);
  const convs = useStore((s) => s.convs);
  const currentConv = useStore((s) => s.currentConv);
  const runningByConv = useStore((s) => s.runningByConv);
  const pendingByConv = useStore((s) => s.pendingByConv);
  const liveProgress = useStore((s) => s.liveProgress);
  const requirements = useStore((s) => s.requirements);
  const requirementViewId = useStore((s) => s.requirementViewId);
  const refreshRequirements = useStore((s) => s.refreshRequirements);
  const setGroupViewCommand = useStore((s) => s.setGroupViewCommand);
  const searchRef = useRef(null);
  const [creatingRequirement, setCreatingRequirement] = useState(false);
  const [requirementsOpen, setRequirementsOpen] = useState(true);

  const listed = convs.filter(isInboxConversation);
  const activeRequirementCount = requirements.filter((item) => !item.archived).length;

  useEffect(() => { refreshRequirements().catch(() => {}); }, [refreshRequirements]);

  // 需求状态（分支、改动、运行中）需要刷新；折叠且没在看详情时不轮询，避免空跑 git status。
  useEffect(() => {
    if (!requirementsOpen && !requirementViewId) return undefined;
    let cancelled = false;
    let timer;
    async function poll() {
      try { await refreshRequirements(); } catch (_) {
        // 轮询失败等下一轮
      } finally {
        if (!cancelled) timer = setTimeout(poll, 5000);
      }
    }
    timer = setTimeout(poll, 5000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [requirementsOpen, requirementViewId, refreshRequirements]);

  useEffect(() => { refreshConvs(); }, [refreshConvs]);
  useEffect(() => {
    const timer = setTimeout(() => refreshConvs(searchText), 200);
    return () => clearTimeout(timer);
  }, [searchText, refreshConvs]);

  useEffect(() => {
    if (focusRequest.target !== 'search') return;
    searchRef.current?.focus({ cursor: 'all' });
  }, [focusRequest]);

  // 各状态计数(给过滤器加徽标)
  const counts = { active: 0, needs: 0 };
  for (const c of listed) {
    if (runningByConv[c.id]) counts.active++;
    else if (c.lastStatus === 'needs_input') counts.needs++;
  }
  const globalAssistantProcessing = isGlobalAssistantProcessing({
    conversations: convs,
    currentConversation: currentConv,
    runningByConv,
    pendingByConv,
    liveProgress,
  });

  const filterOptions = [
    { label: '全部', value: 'all' },
    { label: <FilterLabel text="进行中" count={counts.active} color="#1677ff" />, value: 'active' },
    { label: <FilterLabel text="需拍板" count={counts.needs} color="#fa8c16" />, value: 'needs' },
    { label: '已完成', value: 'done' },
  ];

  return (
    <Flex className="sidebar-inner" vertical style={{ height: '100%', padding: 14, boxSizing: 'border-box' }} gap={10}>
      <Flex className="sidebar-heading" align="center" gap={8}>
        <span className="sidebar-heading__title">收件箱</span>
        <span className="sidebar-heading__count">{listed.length}</span>
      </Flex>
      <Dropdown
        trigger={['contextMenu']}
        menu={{
          items: [{ key: 'import', icon: <ImportOutlined />, label: '续接外部会话' }],
          onClick: ({ key }) => { if (key === 'import') openExternalSessionImport(); },
        }}
      >
        <Button
          className="new-message-button"
          type="primary"
          icon={<EditOutlined />}
          block
          title="点击发起新任务；右键可续接外部会话"
          onClick={() => { backToInbox(); requestFocus('composer'); }}
        >发起新任务</Button>
      </Dropdown>
      <Button
        className={`global-assistant-entry${globalAssistantProcessing ? ' is-processing' : ''}`}
        icon={<RobotOutlined className="global-assistant-entry__icon" />}
        block
        title={globalAssistantProcessing ? '全局助理正在处理' : '打开全局助理'}
        onClick={() => { openGlobalEntry(); requestFocus('composer'); }}
      >
        <span>全局助理</span>
        {globalAssistantProcessing ? <span className="global-assistant-entry__status" role="status"><i />处理中</span> : null}
      </Button>
      <div className="conversation-search-row">
        <Input
          ref={searchRef}
          className="conversation-search" allowClear prefix={<SearchOutlined style={{ color: 'var(--ant-color-text-quaternary)' }} />}
          placeholder="搜索会话全文、项目" value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: 'collapse', label: '收起全部分组', icon: <ShrinkOutlined /> },
              { key: 'expand', label: '展开全部分组', icon: <ArrowsAltOutlined /> },
            ],
            onClick: ({ key }) => setGroupViewCommand(key),
          }}
        >
          <Button type="text" className="conversation-search__more" icon={<MoreOutlined />} aria-label="更多操作" title="更多" />
        </Dropdown>
      </div>

      <section className={`sidebar-requirements${requirementsOpen ? ' is-open' : ''}`}>
        <div className="sidebar-requirements__header">
          <button
            type="button"
            className="sidebar-requirements__toggle"
            aria-expanded={requirementsOpen}
            onClick={() => setRequirementsOpen((open) => !open)}
          >
            <span className="sidebar-requirements__chevron">{requirementsOpen ? <DownOutlined /> : <RightOutlined />}</span>
            <ProjectOutlined className="sidebar-requirements__icon" />
            <span className="sidebar-requirements__name">需求</span>
            {activeRequirementCount ? <span className="sidebar-requirements__count">{activeRequirementCount}</span> : null}
          </button>
          <Button
            size="small"
            type="text"
            icon={<PlusOutlined />}
            aria-label="新建需求"
            title="新建需求"
            onClick={() => setCreatingRequirement(true)}
          />
        </div>
        {requirementsOpen ? <div className="sidebar-requirements__body"><RequirementTree /></div> : null}
      </section>

      <Segmented
        className="inbox-filter"
        size="small"
        block
        value={statusFilter}
        onChange={setStatusFilter}
        options={filterOptions}
      />
      <div className="conversation-list-scroll" style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <ConvList />
      </div>
      <RequirementCreateModal
        open={creatingRequirement}
        onClose={() => setCreatingRequirement(false)}
        onCreated={(item) => { setCreatingRequirement(false); useStore.getState().openRequirementView(item.id); }}
      />
    </Flex>
  );
}
