import React, { useEffect, useState } from 'react';
import { ConfigProvider, Card, Button, Tag, Space, Segmented } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { resolveTheme } from './theme.js';
import { useStore } from './store.js';

// 迁移期骨架：验证 react19 + antd6 + zustand + 主题整套跑通。
// UI 模块逐步迁入后，此处会替换为真正的 Layout 组件树。
export default function App() {
  const cfg = useStore((s) => s.cfg);
  const setCfg = useStore((s) => s.setCfg);
  const [env, setEnv] = useState(null);
  const [convCount, setConvCount] = useState(null);
  const [themeMode, setThemeMode] = useState('auto');
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try {
        if (!window.agent) { setErr('window.agent 不存在 —— preload 未生效'); return; }
        setEnv(await window.agent.envInfo());
        const c = await window.agent.getConfig();
        setCfg(c);
        setThemeMode(c && c.theme || 'auto');
        const list = await window.agent.listConversations();
        setConvCount(Array.isArray(list) ? list.length : 0);
      } catch (e) { setErr(String(e && e.message || e)); }
    })();
  }, [setCfg]);

  return (
    <ConfigProvider locale={zhCN} theme={resolveTheme(themeMode)}>
      <div style={{ padding: 24, minHeight: '100vh', background: 'var(--antd-bg)' }}>
        <Card title="msg-agent · React + antd 技术栈自检" variant="outlined">
          {err && <Tag color="error">{err}</Tag>}
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            <div>React 19 渲染：<Tag color="success">OK</Tag></div>
            <div>antd 6 组件：<Tag color="success">已加载</Tag></div>
            <div>zustand store：<Tag color={cfg ? 'success' : 'default'}>{cfg ? '已接入' : '…'}</Tag></div>
            <div>window.agent：<Tag color={window.agent ? 'success' : 'error'}>{window.agent ? '已注入' : '缺失'}</Tag></div>
            <div>envInfo：<code>{env ? JSON.stringify(env) : '…'}</code></div>
            <div>会话数：<b>{convCount == null ? '…' : convCount}</b></div>
            <div>
              主题(ConfigProvider)：
              <Segmented
                size="small"
                value={themeMode}
                onChange={setThemeMode}
                options={[{ label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '跟随系统', value: 'auto' }]}
              />
            </div>
            <Space>
              <Button type="primary">主要按钮</Button>
              <Button>默认按钮</Button>
              <Button danger>危险按钮</Button>
            </Space>
          </Space>
        </Card>
      </div>
    </ConfigProvider>
  );
}
