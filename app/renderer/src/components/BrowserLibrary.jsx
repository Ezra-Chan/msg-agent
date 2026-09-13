import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Empty, Flex, Form, Input, Modal, Select, Space, Table, Tabs, Typography } from 'antd';
import { DeleteOutlined, EditOutlined, FolderOutlined, ImportOutlined, PlusOutlined } from '@ant-design/icons';
import { LIBRARY_ACTION, LIBRARY_VIEW } from '../constants/workspace.js';

export default function BrowserLibrary({ initialView, onOpen }) {
  const { message, modal } = App.useApp();
  const [data, setData] = useState({ bookmarks: [], history: [], recentlyClosed: [] });
  const [view, setView] = useState(initialView);
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState();
  const [loading, setLoading] = useState(false);
  const [profiles, setProfiles] = useState(null);
  const [profile, setProfile] = useState();
  const [preview, setPreview] = useState(null);
  const [editing, setEditing] = useState(null);
  const [form] = Form.useForm();
  const call = useCallback(async (method, ...args) => {
    const result = await window.agent.browser[method](...args);
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }, []);
  const refresh = useCallback(async () => {
    try { setData(await call('library')); } catch (error) { message.error(error.message); }
  }, [call, message]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { setView(initialView); setQuery(''); }, [initialView]);
  const update = async (payload) => {
    try { setData(await call('updateLibrary', payload)); } catch (error) { message.error(error.message); }
  };
  const chooseChrome = async () => {
    try {
      const items = await call('chromeProfiles');
      if (!items.length) { message.info('没有找到本机 Chrome 配置，请使用 HTML 文件导入'); return; }
      setProfiles(items);
      setProfile(items[0].id);
    } catch (error) { message.error(error.message); }
  };
  const previewImport = async (profileId) => {
    setLoading(true);
    try { const items = await call('previewBookmarks', profileId); if (items) { setPreview(items); setProfiles(null); } }
    catch (error) { message.error(error.message); }
    finally { setLoading(false); }
  };
  const edit = (item = {}) => { setEditing(item); form.resetFields(); form.setFieldsValue(item); };
  const isBookmarks = view === LIBRARY_VIEW.BOOKMARKS;
  const items = (data[view] || []).filter((item) => (!query || `${item.title} ${item.url} ${item.folder || ''}`.toLowerCase().includes(query.toLowerCase())) && (!isBookmarks || !folder || item.folder === folder));
  return <main className="browser-library">
    <Flex justify="space-between" align="center" wrap gap={16}><div><Typography.Text type="secondary">浏览器 / LIBRARY</Typography.Text><Typography.Title level={3}>书签与历史记录</Typography.Title></div><Space wrap><Button icon={<ImportOutlined />} onClick={chooseChrome}>从 Chrome 导入</Button><Button icon={<ImportOutlined />} loading={loading} onClick={() => previewImport()}>导入 HTML 文件</Button><Button type="primary" icon={<PlusOutlined />} onClick={() => edit()}>添加书签</Button></Space></Flex>
    {data.error && <Alert showIcon type="error" title={data.error} />}
    <Card><Tabs activeKey={view} onChange={(value) => { setView(value); setFolder(undefined); }} items={[{ key: LIBRARY_VIEW.BOOKMARKS, label: `书签 (${data.bookmarks.length})` }, { key: LIBRARY_VIEW.HISTORY, label: '访问历史' }, { key: LIBRARY_VIEW.CLOSED, label: '最近关闭' }]} /><Flex justify="space-between" gap={12} wrap><Space wrap><Input.Search allowClear placeholder="搜索标题、网址或文件夹" value={query} onChange={(event) => setQuery(event.target.value)} style={{ width: 320 }} />{isBookmarks && <Select allowClear placeholder="全部文件夹" style={{ width: 240 }} value={folder} onChange={setFolder} options={[...new Set(data.bookmarks.map((item) => item.folder).filter(Boolean))].map((value) => ({ value, label: value }))} />}</Space>{!isBookmarks && <Button danger onClick={() => modal.confirm({ title: view === LIBRARY_VIEW.HISTORY ? '清空全部访问历史及最近关闭记录？' : '清空最近关闭记录？', onOk: () => update({ action: view === LIBRARY_VIEW.HISTORY ? LIBRARY_ACTION.CLEAR_HISTORY : LIBRARY_ACTION.CLEAR_CLOSED }) })}>清空记录</Button>}</Flex>
      <Table rowKey="id" style={{ marginTop: 20 }} dataSource={items} pagination={{ pageSize: 20, showTotal: (total) => `共 ${total} 条` }} locale={{ emptyText: <Empty description={isBookmarks ? '导入 Chrome 书签，让常用网站触手可及' : '暂无记录，无痕页签不会出现在这里'} /> }} columns={[
        { title: '页面', key: 'title', render: (_, item) => <div><Button type="link" style={{ padding: 0 }} onClick={() => onOpen(item.url)}>{item.title || item.url}</Button><div><Typography.Text type="secondary" ellipsis style={{ maxWidth: 650 }}>{item.url}</Typography.Text></div></div> },
        isBookmarks ? { title: '文件夹', dataIndex: 'folder', width: 230, render: (value) => value ? <Space><FolderOutlined />{value}</Space> : '—' } : { title: view === LIBRARY_VIEW.CLOSED ? '关闭时间' : '访问时间', width: 210, render: (_, item) => new Date(item.visitedAt || item.closedAt).toLocaleString() },
        { title: '操作', width: 115, render: (_, item) => <Space>{isBookmarks && <Button type="text" aria-label="编辑书签" icon={<EditOutlined />} onClick={() => edit(item)} />}{view !== LIBRARY_VIEW.CLOSED && <Button type="text" danger aria-label="删除记录" icon={<DeleteOutlined />} onClick={() => update({ action: isBookmarks ? LIBRARY_ACTION.REMOVE : LIBRARY_ACTION.REMOVE_HISTORY, id: item.id })} />}</Space> },
      ]} />
    </Card>
    <Modal title="从 Chrome 导入书签" open={!!profiles} onCancel={() => setProfiles(null)} confirmLoading={loading} okText="读取并预览" onOk={() => previewImport(profile)}><Typography.Paragraph>仅只读访问所选配置的书签，不读取密码、Cookie 或浏览历史，不修改 Chrome 数据。</Typography.Paragraph><Select value={profile} onChange={setProfile} options={profiles?.map((item) => ({ value: item.id, label: `${item.name} (${item.id})` }))} style={{ width: '100%' }} /></Modal>
    <Modal className="bookmark-import-preview" title={`导入预览 · ${preview?.length || 0} 条书签`} open={!!preview} width={760} onCancel={() => setPreview(null)} confirmLoading={loading} okText="确认导入" onOk={async () => { setLoading(true); try { const result = await call('importBookmarks', preview); setData(result); setPreview(null); setView(LIBRARY_VIEW.BOOKMARKS); message.success(`已导入 ${result.added} 条，跳过 ${result.skipped} 条重复书签`); } catch (error) { message.error(error.message); } finally { setLoading(false); } }}><Alert type="info" title="保留文件夹路径；相同文件夹中的相同网址自动去重，只导入 HTTP/HTTPS 链接。" /><Table size="small" rowKey={(item) => `${item.folder}:${item.url}`} dataSource={preview || []} pagination={{ defaultPageSize: 6 }} scroll={{ y: 'max(120px, calc(100dvh - 390px))' }} columns={[{ title: '名称', dataIndex: 'title', ellipsis: true }, { title: '文件夹', dataIndex: 'folder', ellipsis: true }, { title: '网址', dataIndex: 'url', ellipsis: true }]} /></Modal>
    <Modal title={editing?.id ? '编辑书签' : '添加书签'} open={!!editing} onCancel={() => setEditing(null)} onOk={async () => { const values = await form.validateFields(); try { setData(await call('updateLibrary', { action: LIBRARY_ACTION.ADD, id: editing.id, item: values })); setEditing(null); } catch (error) { message.error(error.message); } }}><Form form={form} layout="vertical"><Form.Item name="title" label="名称" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="url" label="网址" rules={[{ required: true }, { pattern: /^https?:\/\/\S+$/i, message: '请输入 HTTP/HTTPS 网址' }]}><Input /></Form.Item><Form.Item name="folder" label="文件夹路径"><Input placeholder="例如：工作/研发工具" /></Form.Item></Form></Modal>
  </main>;
}
