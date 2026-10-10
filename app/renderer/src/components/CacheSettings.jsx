import React, { useEffect, useState } from 'react';
import { Alert, App, Button, Checkbox, Flex, Typography } from 'antd';
import { SyncOutlined } from '@ant-design/icons';
import { fmtSize } from '../utils/format.js';

export default function CacheSettings() {
  const { modal, message } = App.useApp();
  const [inventory, setInventory] = useState(null);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [error, setError] = useState('');

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const result = await window.agent.cache.scan();
      if (!result.ok) throw new Error(result.error);
      setInventory(result);
    } catch (failure) { setError(failure.message || '读取缓存失败'); }
    finally { setLoading(false); }
  }

  useEffect(() => { refresh(); }, []);

  function confirmClear(ids) {
    const categories = inventory.categories.filter((category) => ids.includes(category.id));
    modal.confirm({
      title: '确认清理缓存？',
      content: `将清理「${categories.map((category) => category.label).join('、')}」。不会删除会话、附件、项目文件或登录信息；已清理的临时截图和日志不可恢复。`,
      okText: '清理',
      okButtonProps: { danger: true },
      cancelText: '取消',
      async onOk() {
        setCleaning(true);
        setError('');
        try {
          const result = await window.agent.cache.clear(ids);
          if (result.releasedBytes != null) message.info(`已释放 ${fmtSize(result.releasedBytes)}`);
          await refresh();
          if (!result.ok) setError(result.error || result.errors?.join('\n') || '部分缓存未能清理');
        } catch (failure) { setError(failure.message || '清理失败'); }
        finally { setCleaning(false); }
      },
    });
  }

  const available = inventory?.categories.filter((category) => category.count > 0).map((category) => category.id) || [];
  const selectedIds = selected.filter((id) => available.includes(id));
  const disabled = loading || cleaning || Boolean(inventory?.busy);

  return (
    <Flex vertical gap={16}>
      <Flex align="center" justify="space-between" wrap gap={8}>
        <Typography.Title level={5} style={{ margin: 0 }}>缓存管理</Typography.Title>
        <Button icon={<SyncOutlined />} loading={loading} disabled={cleaning} onClick={refresh}>刷新占用</Button>
      </Flex>
      <Typography.Text>可管理缓存占用：<strong>{fmtSize(inventory?.totalBytes)}</strong></Typography.Text>
      <Alert type="info" showIcon title="只清理本产品可确认的缓存" description="不扫描或清空整个系统临时目录，不删除会话、附件、项目源码、模型、登录信息和第三方 CLI 缓存。历史文档仅纳入本产品执行记录可确认的临时导出文件。" />
      {inventory?.busy ? <Alert type="warning" showIcon title="任务或安装正在运行，完成后刷新即可清理。" /> : null}
      {error ? <Alert type="error" showIcon title="缓存操作未完全成功" description={error} /> : null}
      {inventory?.categories.map((category) => (
        <div className="cache-category" key={category.id}>
          <Flex justify="space-between" gap={12}>
            <Checkbox checked={selectedIds.includes(category.id)} disabled={disabled || category.count === 0} onChange={(event) => setSelected(event.target.checked ? [...selected, category.id] : selected.filter((id) => id !== category.id))}>
              <strong>{category.label}</strong>
            </Checkbox>
            <Typography.Text>{fmtSize(category.bytes)} · {category.count} 个文件</Typography.Text>
          </Flex>
          <Typography.Paragraph type="secondary" style={{ margin: '8px 0' }}>{category.description}</Typography.Paragraph>
          <details>
            <summary>查看缓存位置</summary>
            {category.paths.map((location) => <div className="cache-location" key={location}>{location}</div>)}
          </details>
          {category.errors.length > 0 ? <Typography.Text type="warning">部分目录无法读取，当前占用可能不完整。</Typography.Text> : null}
        </div>
      ))}
      <Flex gap={8} wrap>
        <Button disabled={disabled || !available.length} onClick={() => setSelected(selectedIds.length === available.length ? [] : available)}>{selectedIds.length === available.length && available.length > 0 ? '取消全选' : '全选'}</Button>
        <Button danger loading={cleaning} disabled={disabled || !selectedIds.length} onClick={() => confirmClear(selectedIds)}>清理所选（{selectedIds.length}）</Button>
        <Button danger type="primary" disabled={disabled || !available.length} onClick={() => confirmClear(available)}>一键清理全部缓存</Button>
      </Flex>
    </Flex>
  );
}
