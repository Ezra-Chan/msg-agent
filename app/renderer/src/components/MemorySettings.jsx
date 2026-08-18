import React, { useEffect, useState } from 'react';
import { Collapse, List, Button, Typography, App, Empty, Flex, Tag, Tooltip } from 'antd';
import { DeleteOutlined, StopOutlined } from '@ant-design/icons';

const { Text } = Typography;
const REQUIREMENT_CATEGORY = '需求';

function parseLine(line) {
  const match = String(line || '').match(/^\s*-\s*(?:\(([^)]+)\))?\s*(?:\[([^\]]+)\])?\s*(.*)$/);
  return match ? { date: match[1], category: match[2], text: match[3] } : { text: line };
}

function formatHitTime(timestamp, hitCount) {
  if (!timestamp) return '尚未命中';
  return `已命中 ${hitCount || 0} 次 · 最近 ${new Date(timestamp).toLocaleDateString()}`;
}

export default function MemorySettings() {
  const [groups, setGroups] = useState([]);
  const { modal, message } = App.useApp();

  async function load() {
    if (!window.agent) return;
    const list = await window.agent.listMemory();
    setGroups((Array.isArray(list) ? list : []).filter((group) => group.lines && group.lines.length));
  }

  useEffect(() => { load(); }, []);

  async function deleteLine(name, line) {
    await window.agent.deleteMemory(name, line);
    message.success('已删除');
    load();
  }

  async function invalidateLine(name, line) {
    await window.agent.invalidateMemory(name, line);
    message.success('已失效，后续任务不再注入');
    load();
  }

  function clearAll(group) {
    modal.confirm({
      title: `清空「${group.title}」？`,
      content: `将删除该记忆的全部 ${group.lines.length} 条，不可恢复。`,
      okText: '清空',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        await window.agent.clearMemory(group.name);
        message.success('已清空');
        load();
      },
    });
  }

  if (!groups.length) {
    return <div style={{ paddingTop: 24 }}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有积累记忆。agent 干活时会自动沉淀项目知识、坑、偏好。" /></div>;
  }

  const items = groups.map((group) => {
    const details = new Map((group.details || []).map((item) => [item.line, item]));
    return {
      key: group.name,
      label: (
        <Flex align="center" gap={8}>
          <span style={{ fontWeight: 500 }}>{group.title}</span>
          <Tag style={{ marginInlineEnd: 0 }}>{group.lines.length}</Tag>
          {group.kind === 'special' ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>全局</Tag> : null}
        </Flex>
      ),
      extra: <DeleteOutlined onClick={(event) => { event.stopPropagation(); clearAll(group); }} style={{ color: 'var(--ant-color-text-tertiary)' }} title="清空该项" />,
      children: (
        <List
          size="small"
          dataSource={group.lines}
          renderItem={(line) => {
            const parsed = parseLine(line);
            const detail = details.get(line) || {};
            return (
              <List.Item style={{ paddingInline: 0, opacity: detail.invalidatedAt ? 0.5 : 1 }}>
                <Flex align="flex-start" gap={11} style={{ width: '100%' }}>
                  <div style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.6, wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
                    {parsed.category ? <Tag color="orange" style={{ marginInlineEnd: 6 }}>{parsed.category}</Tag> : null}
                    {parsed.text}
                    {detail.invalidatedAt ? <Tag style={{ marginLeft: 6 }}>已失效</Tag> : null}
                    {!detail.invalidatedAt && detail.stale ? <Tag color="gold" style={{ marginLeft: 6 }}>待复核</Tag> : null}
                    <Text type="secondary" style={{ fontSize: 11, marginLeft: 6 }}>
                      {[parsed.date, formatHitTime(detail.lastHitAt, detail.hitCount)].filter(Boolean).join(' · ')}
                    </Text>
                  </div>
                  {parsed.category === REQUIREMENT_CATEGORY && !detail.invalidatedAt ? (
                    <Tooltip title="将需求与分支映射标记为失效">
                      <Button type="text" size="small" icon={<StopOutlined />} onClick={() => invalidateLine(group.name, line)} />
                    </Tooltip>
                  ) : null}
                  <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => deleteLine(group.name, line)} style={{ flex: 'none', marginInlineEnd: -9 }} />
                </Flex>
              </List.Item>
            );
          }}
        />
      ),
    };
  });

  return (
    <Flex vertical gap={10} style={{ height: '100%' }}>
      <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>记忆会记录最近命中时间；长期未命中的条目进入待复核，失效的需求分支不会再注入任务。</Text>
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <Collapse items={items} bordered={false} size="small" defaultActiveKey={groups[0] ? [groups[0].name] : []} />
      </div>
    </Flex>
  );
}
