'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// 安全桥接：只暴露需要的 API 给渲染进程
contextBridge.exposeInMainWorld('agent', {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  // 发消息
  sendMessage: (msg) => ipcRenderer.invoke('msg:send', msg),
  // 环境信息
  envInfo: () => ipcRenderer.invoke('env:info'),
  // 打开归档文件
  openFile: (file) => ipcRenderer.invoke('open:file', file),
  // 事件订阅
  onTaskStart: (cb) => ipcRenderer.on('task:start', (e, d) => cb(d)),
  onTaskStage: (cb) => ipcRenderer.on('task:stage', (e, d) => cb(d)),
  onTaskDone: (cb) => ipcRenderer.on('task:done', (e, d) => cb(d)),
  onInboxStatus: (cb) => ipcRenderer.on('inbox:status', (e, d) => cb(d)),
});
