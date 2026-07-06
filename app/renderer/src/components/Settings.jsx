import React from 'react';
import { Segmented, Typography, Flex } from 'antd';

const { Title, Text } = Typography;

// 右侧设置面板。#11 只搭外壳 + 主题切换;其余表单项在 #14 用 antd Form 填充。
export default function Settings({ themeMode, onThemeChange }) {
  return (
    <Flex vertical gap={16} style={{ padding: 16 }}>
      <Title level={4} style={{ margin: 0 }}>⚙️ 设置</Title>
      <div>
        <Text type="secondary" style={{ fontSize: 12 }}>外观</Text>
        <div style={{ marginTop: 6 }}>
          <Segmented
            value={themeMode}
            onChange={onThemeChange}
            options={[{ label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '跟随系统', value: 'auto' }]}
          />
        </div>
      </div>
      <Text type="secondary" style={{ fontSize: 12 }}>其余设置项迁移中…</Text>
    </Flex>
  );
}
