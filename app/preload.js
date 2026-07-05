'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// 安全桥接：只暴露需要的 API 给渲染进程
contextBridge.exposeInMainWorld('agent', {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  // 发消息（新签名：{message, convId, attachments}）
  sendMessage: (payload) => ipcRenderer.invoke('msg:send', payload),
  // 环境信息
  envInfo: () => ipcRenderer.invoke('env:info'),
  // 打开归档文件
  openFile: (file) => ipcRenderer.invoke('open:file', file),
  // 会话管理
  listConversations: () => ipcRenderer.invoke('conv:list'),
  getConversation: (id) => ipcRenderer.invoke('conv:get', id),
  getChildren: (id) => ipcRenderer.invoke('conv:children', id),
  createConversation: () => ipcRenderer.invoke('conv:create'),
  deleteConversation: (id) => ipcRenderer.invoke('conv:delete', id),
  conversationSize: (id) => ipcRenderer.invoke('conv:size', id),
  // 打断某个正在跑的任务
  abort: (taskId) => ipcRenderer.invoke('msg:abort', taskId),
  // 选本地文件
  pickFiles: () => ipcRenderer.invoke('dialog:pickFiles'),
  // 事件订阅
  onTaskStart: (cb) => ipcRenderer.on('task:start', (e, d) => cb(d)),
  onTaskStage: (cb) => ipcRenderer.on('task:stage', (e, d) => cb(d)),
  onTaskDone: (cb) => ipcRenderer.on('task:done', (e, d) => cb(d)),
  onInboxStatus: (cb) => ipcRenderer.on('inbox:status', (e, d) => cb(d)),
  onTreeUpdate: (cb) => ipcRenderer.on('tree:update', (e, d) => cb(d)),
});
