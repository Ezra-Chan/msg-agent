import React from 'react';
import { Empty, Input, Button, Flex } from 'antd';
import { PaperClipOutlined, SendOutlined } from '@ant-design/icons';

// 中间栏:消息区 + 输入框 composer。
// #11 只搭外壳;消息/进度在 #13、composer 交互在 #14 填充。
export default function Chat() {
  return (
    <Flex vertical style={{ height: '100%' }}>
      <div style={{ flex: 1, overflow: 'auto', padding: '18px 20px' }}>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={<>说点什么，比如“观星台首页打不开”、“有数报表导出坏了”<br />我会判断该去哪个项目、干什么活，并拉起 subAgent 执行。</>}
          style={{ marginTop: '18vh' }}
        />
      </div>
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--ant-color-border)' }}>
        <Flex gap={10} align="flex-end">
          <Button icon={<PaperClipOutlined />} title="添加本地文件/图片" />
          <Input.TextArea id="input" autoSize={{ minRows: 1, maxRows: 8 }} placeholder="输入消息，回车发送（Shift+回车换行）…" style={{ flex: 1 }} />
          <Button type="primary" icon={<SendOutlined />}>发送</Button>
        </Flex>
      </div>
    </Flex>
  );
}
