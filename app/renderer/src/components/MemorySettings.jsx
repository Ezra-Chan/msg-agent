import React, { useEffect, useState } from 'react';
import { Collapse, List, Button, Typography, App, Empty, Flex, Tag } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';

const { Text } = Typography;

// 记忆管理面板(A4)：列出全局/偏好/路由/各项目记忆，可删单条或清空整项。
export default function MemorySettings() {
  const [groups, setGroups] = useState([]);
  const { modal, message } = App.useApp();

  async function load() {
    if (!window.agent) return;
    const list = await window.agent.listMemory();
    setGroups((list || []).filter((g) => g.lines && g.lines.length));
  }
  useEffect(() => { load(); }, []);

  async function delLine(name, line) {
    await window.agent.deleteMemory(name, line);
    message.success('已删除');
    load();
  }
  function clearAll(g) {
    modal.confirm({
      title: `清空「${g.title}」？`, content: `将删除该记忆的全部 ${g.lines.length} 条，不可恢复。`,
      okText: '清空', okType: 'danger', cancelText: '取消',
      onOk: async () => { await window.agent.clearMemory(g.name); message.success('已清空'); load(); },
    });
  }

  // 去掉 "- (日期)[类别] " 前缀，展示正文；类别单独做 Tag
  function parseLine(line) {
    const m = String(line).match(/^-\s*\(([^)]*)\)\s*(?:\[([^\]]*)\])?\s*(.+)$/);
    if (!m) return { date: '', cat: '', text: String(line).replace(/^-\s*/, '') };
    return { date: m[1] || '', cat: m[2] || '', text: m[3] || '' };
  }

  if (!groups.length) {
    return <div style={{ paddingTop: 24 }}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有积累记忆。agent 干活时会自动沉淀项目知识、坑、偏好。" /></div>;
  }

  const items = groups.map((g) => ({
    key: g.name,
    label: (
      <Flex align="center" gap={8}>
        <span style={{ fontWeight: 500 }}>{g.title}</span>
        <Tag style={{ marginInlineEnd: 0 }}>{g.lines.length}</Tag>
        {g.kind === 'special' ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>全局</Tag> : null}
      </Flex>
    ),
    extra: <DeleteOutlined onClick={(e) => { e.stopPropagation(); clearAll(g); }} style={{ color: 'var(--ant-color-text-tertiary)' }} title="清空该项" />,
    children: (
      <List
        size="small"
        dataSource={g.lines}
        renderItem={(line) => {
          const p = parseLine(line);
          return (
            <List.Item style={{ paddingInline: 0 }}>
              <Flex align="flex-start" gap={11} style={{ width: '100%' }}>
                <div style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.6, wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
                  {p.cat ? <Tag color="orange" style={{ marginInlineEnd: 6 }}>{p.cat}</Tag> : null}
                  {p.text}
                  {p.date ? <Text type="secondary" style={{ fontSize: 11, marginLeft: 6 }}>{p.date}</Text> : null}
                </div>
                <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => delLine(g.name, line)} style={{ flex: 'none', marginInlineEnd: -9 }} />
              </Flex>
            </List.Item>
          );
        }}
      />
    ),
  }));

  return (
    <Flex vertical gap={10} style={{ height: '100%' }}>
      <Text style={{ fontSize: 12, color: 'var(--ant-color-text-secondary)' }}>agent 积累的记忆，会在干活时自动注入。可删掉记错/过时的。</Text>
      <div style={{ flex: 1, overflow: 'auto', marginInline: -4 }}>
        <Collapse items={items} bordered={false} size="small" defaultActiveKey={groups[0] ? [groups[0].name] : []} />
      </div>
    </Flex>
  );
}
