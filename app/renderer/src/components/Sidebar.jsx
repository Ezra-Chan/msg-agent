import React, { useEffect } from 'react';
import { Flex, Button, Segmented } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import { useStore } from '../store.js';
import ConvList from './ConvList.jsx';

// 左侧栏：写新消息 + 收件箱(状态过滤 + 条目列表)。
// 「开发 msg-agent」入口移到顶部 logo 双击。
export default function Sidebar() {
  const backToInbox = useStore((s) => s.backToInbox);
  const refreshConvs = useStore((s) => s.refreshConvs);
  const statusFilter = useStore((s) => s.statusFilter);
  const setStatusFilter = useStore((s) => s.setStatusFilter);
  const convs = useStore((s) => s.convs);
  const runningByConv = useStore((s) => s.runningByConv);

  useEffect(() => { refreshConvs(); }, [refreshConvs]);

  // 各状态计数(给过滤器加角标)
  const counts = { active: 0, needs: 0 };
  for (const c of convs) {
    if (c.selfDev) continue;
    if (runningByConv[c.id]) counts.active++;
    else if (c.lastStatus === 'needs_input') counts.needs++;
  }

  const filterOptions = [
    { label: '全部', value: 'all' },
    { label: counts.active ? `进行中 ${counts.active}` : '进行中', value: 'active' },
    { label: counts.needs ? `需拍板 ${counts.needs}` : '需拍板', value: 'needs' },
    { label: '已完成', value: 'done' },
  ];

  return (
    <Flex vertical style={{ height: '100%', padding: 12, boxSizing: 'border-box' }} gap={8}>
      <Button type="primary" icon={<EditOutlined />} block onClick={backToInbox}>写新消息</Button>
      <Segmented size="small" block value={statusFilter} onChange={setStatusFilter} options={filterOptions} style={{ marginTop: 2 }} />
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <ConvList />
      </div>
    </Flex>
  );
}
