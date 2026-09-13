# 统一页签工作台

顶部 Logo 本身就是固定会话入口，不再显示独立「会话」页签。产品登录后显示「个人任务看板」。固定入口没有关闭按钮；退出登录会立即隐藏看板并释放该账号的页面状态。macOS 原生关闭、最小化和全屏按钮与 Logo、页签位于同一行，顶部空白区域仍可拖动窗口。

## 个人任务看板

- 使用产品内置 React + Ant Design 组件，不加载 Downloads 中的 HTML，也不依赖 `window.siaHttp`。
- 从产品认证获取当前用户的 ERP，通过主进程固定接口读取需求、任务及排期；接口失败明确提示，不展示模拟任务。
- 左侧 Ant Design 表格与右侧甘特图同时展示、逐行对齐，排序/筛选/分组共用同一份行数据，双向同步纵向滚动，横向可独立滚动，中间分隔条可拖动调宽。
- 支持项目、版本、平台状态、个人状态及关键词筛选，列显隐，开发/联调/测试/发布排期，个人任务编辑和 JSON 导入导出。默认隐藏已上线与挂起任务，可在「我的状态」中调整。
- 甘特图显示月份、日期、今日线和任务标签，范围可调整至一年；文字使用浅色/深色主题独立高对比配色，不使用白字浅底。
- 个人修改保存在产品数据目录的 `task-board/`，按 ERP 隔离；不会回写需求平台。
- 旧 HTML 导出的 JSON 可迁移个人修改；导入前确认覆盖范围，不允许导入其他账号的文件。

## 网页、书签与历史

- `+` 新建普通页签，锁形按钮新建无痕页签；网页直接展示在主窗口，不弹独立浏览器窗口。
- 地址栏支持 HTTP/HTTPS 地址和搜索词。普通网页页签可在重启后恢复。
- 「书签管理 / 导入」支持选择本机 Chrome 配置或 Chrome 导出的 HTML 文件；先预览后确认，保留文件夹路径，按文件夹和网址去重。
- 本机导入仅只读访问所选 Chrome 配置的书签，不读取密码或 Cookie，不进行持续同步。
- 「历史记录」区分访问历史与最近关闭，支持搜索、重新打开和清空。最多保存 5000 条访问记录及 50 条最近关闭记录。

## 无痕边界

无痕页签使用非持久化会话分区，同一轮无痕页签共享临时登录态；关闭最后一个无痕页签后清理缓存、站点存储和连接，下一轮使用新分区。

无痕页签不自动同步产品京东登录态，不记录访问历史、最近关闭或重启恢复信息，不采集 Console/Network 调试记录，也不向 Agent 浏览器工具开放。主动收藏和下载仍会保留；无痕不代表网站或企业网络无法记录访问。

## 隔离预览与验收

```sh
npm run build:renderer
./node_modules/.bin/electron scripts/preview-workspace.js
```

预览使用独立临时数据目录，只复制当前产品的加密认证文件以验证真实登录；不复制会话或个人任务数据，不启动收件箱、邮件、全局快捷键及第三方集成。关闭预览不会替换正式版。测试数据在启动日志输出的临时目录中，可以在预览关闭后删除该目录。

预览启动后输出 `WORKSPACE_PREVIEW=<目录>`。可使用同一个 msg-agent-browser MCP 实现检查真实产品窗口：

```sh
node scripts/preview-workspace-tool.js '<目录>' browser_list_tabs
node scripts/preview-workspace-tool.js '<目录>' browser_open '{"url":"msg-agent://app"}'
node scripts/preview-workspace-tool.js '<目录>' browser_get_page_snapshot
node scripts/preview-workspace-tool.js '<目录>' browser_get_console_logs '{"levels":["error"]}'
node scripts/preview-workspace-tool.js '<目录>' browser_get_requests
node scripts/preview-workspace-tool.js '<目录>' browser_take_screenshot
```

预览检查器只绑定预览主窗口，复用真实 IPC，不伪造 `window.agent` 或业务数据。书签、登录退出、看板编辑等验证均应在隔离预览内进行。
