import React from 'react';
import { List, Typography } from 'antd';
import { mdBlock } from '../utils/markdown.js';

const { Text } = Typography;

// 更新内容：发行版渠道用发行说明，源码渠道用待拉取的提交标题。
export default function UpdateNotes({ info }) {
  const notes = String(info?.release?.notes || '').trim();
  const commits = info?.commits || [];
  return (
    <div>
      <Text type="secondary">
        {info?.channel === 'source' && info.behind > 0 ? `共 ${info.behind} 个新提交` : '更新内容'}
      </Text>
      <div style={{ maxHeight: 320, overflow: 'auto', marginTop: 8 }}>
        {notes ? (
          <div className="md-body" dangerouslySetInnerHTML={{ __html: mdBlock(notes) }} />
        ) : commits.length ? (
          <List
            size="small"
            dataSource={commits}
            renderItem={(item) => <List.Item style={{ padding: '4px 0', borderBlockEnd: 'none' }}>{item}</List.Item>}
          />
        ) : (
          <Text type="secondary">本次更新没有提供更新说明。</Text>
        )}
      </div>
    </div>
  );
}

// 装之前先让用户看清这次更新了什么。确认后才真正开始更新。
export function confirmUpdate(modal, info, onConfirm) {
  modal.confirm({
    title: `发现新版本${info?.latestVersion ? ` ${info.latestVersion}` : ''}`,
    width: 560,
    centered: true,
    okText: '立即更新',
    cancelText: '以后再说',
    content: <UpdateNotes info={info} />,
    onOk: () => { onConfirm(); },
  });
}
