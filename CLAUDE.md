# CLAUDE.md — msg-agent 项目指南

给未来在本仓库工作的 Claude / subAgent 的快速上手指南。动手前先读这份。

## 这是什么

msg-agent 是一个消息驱动的多项目调度器：用户发一句自然语言消息 → 路由判断该交给哪个京东前端项目、干什么活 → 拉起 subAgent 在目标项目目录里执行 → 会话保存结果 + 通知。

两个入口：
- CLI：node agent.js（单条）、node watch.js（监听 inbox/）
- Electron 桌面应用：npm start（开发）/ /Applications/msg-agent.app（打包版），对话界面 + 实时进度 + 会话树。

## 架构与数据流

用户消息
  → router.js       LLM 路由：判断 projectId / taskType / isWrite / confidence
  → pipeline.js     编排：路由→(写确认)→dispatch→记忆，产出结构化结果
  → scheduler.js    并发控制 + 工作区目录锁 + backup 副本「干净优先」选目录
  → dispatcher.js   执行前准备(切分支/codegraph sync/joycode) + 拉起 subAgent + 超时兜底
  → claude.js       claude -p headless 调用封装(权限模式/工具白名单/stream-json/超时/abort)

关键：router 决定去哪，dispatcher 真正执行，claude 是最底层进程封装。

## 关键文件职责

- lib/router.js：LLM 路由(loadProjects/route/extractTasks) + matchOtherProject 词面匹配
- lib/dispatcher.js：准备工作区 + 构造 taskPrompt + 调 claude；describeEvent/toolLabel 把 stream 事件转中文进度；makeTodoTracker 累积任务清单；超时分级
- lib/claude.js：callClaude spawn claude -p。支持 streamJson+onEvent 逐行事件、resumeSessionId 续接、signal 打断。usageToContextTokens 算上下文占用
- lib/pipeline.js：processMessage 全流程编排，返回结构化结果(decision/status/result/sessionId/contextTokens 等)
- lib/cache.js：设置中的分类缓存统计与清理；只删除本产品可确认的缓存，不删除会话、附件或登录态。文档导出放 cache/joyspace，不再生成 HTML 归档或自动上传截图到 JoySpace。
- lib/store.js：会话持久化(conversations/)：会话树(parentId/children)、projectSessions、setProjectWorkdir(只写目录不要求 sessionId)、setContextUsage、deleteConversation(级联清子节点+附件)
- lib/scheduler.js：并发上限 + 工作区锁 + backup「干净优先」选目录(异步单飞 pump)
- lib/projects-store.js：projects.json 读写(设置面板用)，过滤 selfDev
- lib/paths.js：dataPath(可写副本,优先) / codePath(仓库原件) 解析
- app/main.js：Electron 主进程：IPC handlers、handleMessage(路由/直连/selfDev 分支)、task:start/stage/done 推送
- app/preload.js：contextBridge 暴露 window.agent.* API（只读对象，测试时不可覆盖其方法）
- app/renderer/：Vite + React 19 + antd 6 + Zustand 架构（不是单文件了）
  - src/store.js：Zustand store，全局状态(convs/currentConvId/runningByConv/statusFilter…)
  - src/App.jsx：根组件 + 全局键盘处理(Esc 打断当前会话任务)
  - src/components/ConvList.jsx：会话列表(行1项目中文名 + 行2需求简介 clamp2行)
  - src/components/Chat.jsx：消息区 + 实时进度 + 排队气泡
  - src/components/Settings.jsx：设置弹窗(通用/项目/记忆 三 tab)
  - src/components/ProjectSettings.jsx：项目管理 + 新建项目(目录选择器+自动 id)
  - src/components/MemorySettings.jsx：记忆管理(按项目/全局分组，可删)
  - src/components/WorkspacePanel.jsx：会话顶部固定工作区栏(当前分支/改动文件/点文件看 diff/支持选择外部应用打开)
  - src/components/{Header,Sidebar,TaskCard,ContextRing}.jsx
- lib/computer-use-service.js：电脑操作服务（应用白名单、授权弹窗、原生 helper 调用、截图缓存 LRU、界面快照 ref 校验）；MCP 入口 app/computer/computer-use-mcp-server.js，设置 UI 为 ComputerUseSettings.jsx。工具支持 skeleton/interactive/root 裁剪、find_elements 定位、wait_for 等待；ref 带快照前缀，界面变化返回 STALE_REF/AMBIGUOUS_TARGET。默认后台（headless）执行：不激活应用、不移动鼠标，点击走 AXPress、键盘/滚轮按 pid 投递；必须模拟全局鼠标时由调用方传 foreground:true，否则返回 NEEDS_FOREGROUND。浏览器（Chrome/Safari/Edge 等）读取前会自动置 AXEnhancedUserInterface 并等网页树就绪，网页元素可直接用 ref 操作；快照有 64KB 返回预算（maxBytes 可调）、默认深度 20、interactive 只返回可操作元素，结果带 elapsedMs。改 app/native/computer-use-helper.swift 后必须 npm run build:computer-use-helper
- lib/git-info.js：只读 git 查询(gitInfo 分支+改动文件+增删行；gitFileDiff 单文件 patch；isClean 工作区是否干净，供调度器选目录用)。execFile 数组传参防注入、超时(8~10s)、失败返回空
- lib/markdown-doc.js：外部 Markdown 文档读写(仅 .md/.markdown/.mdx，2MB 上限、二进制拒绝、mtime 冲突返回 code=STALE)；app/markdown-ipc.js 注册 markdown:read/write/pick，preload 暴露 window.agent.markdown。
- app/renderer/src/components/MarkdownWorkspace.jsx：Markdown 文档工作区(顶部页签、Monaco 编辑 + 实时预览、分栏/编辑/预览三模式，⌘S 保存)；MarkdownPreview.jsx 是内置编辑器与文档工作区共用的 md 渲染(含 mermaid)。入口：新标签页拖入 .md，或 Finder「打开方式」(main.js 的 open-file + argv 队列，经 markdown:ready 握手推送)。打包版要在 package.json build.fileAssociations 声明并通过 npm run repack 才会出现在右键「打开方式」。

## 核心概念

- 会话树：父会话(路由会话，parentId=null)下挂它路由到的项目 subAgent 子节点(独立 conv 文件)。父/子各自有 sessionId，靠 --resume 续接。
- directDispatch：跳过 LLM 路由，直连指定项目。三种情况：子节点续发、selfDev 元会话、父会话沿用上次项目(lastRoutedProject + matchOtherProject 判断)。
- selfDev 元会话：conv.selfDev=true，直连本仓库(msg-agent 自身)，默认可写。顶部「开发 msg-agent」进入，不混在业务项目列表。
- 执行型 subAgent 新会话统一使用最高权限：Claude=`bypassPermissions`，Codex=`--dangerously-bypass-approvals-and-sandbox`；历史低权限 Codex 线程不续接。
- 上下文占用：从 claude json 的 usage(input+cache_read+cache_creation) 算 token，modelUsage.contextWindow 取窗口。记在真正跑 claude 的会话上(子节点/元会话)。
- 实时进度事件：dispatcher 通过 onStage(stage, detail) 推送。activity(工具动作/说话)、warn(临近超时)、todos(任务清单)是瞬时事件，main.js 只推送不持久化。
- 会话列表展示(ConvList.jsx)：行1=项目中文名(前端拉 listProjects 建 id→中文名映射，__general__→通用)，行2=需求简介(title 去掉开头来源 emoji 后 clamp 2 行超出省略)。无项目的会话(projects 空)行1 回退显示需求本身、行2 留空。title 本身是纯需求文本(store.composeTitle 只取 summary 前24字，不含项目名)。
- 需求↔分支记忆：不在设置里手填，靠对话自然沉淀。subAgent 输出 [[MEMORY:需求| YY 对应分支 feature/xxx]] 入库，下次相关任务读记忆自主切分支。dispatcher memoryHint 注入项目记忆。
- 新建项目：设置-项目 tab 顶部「新建项目」→ 系统目录选择器(dialog:pickDir, openDirectory)选路径，id 默认取目录名可改并校验唯一/合法，projects-store.addProject 写 dataPath 副本，路由端下次读盘自动生效。
- backup 副本「干净优先」选目录：项目配了 backupWorkspaces[项目id] 时，scheduler 派发**新任务**前在 [主目录, backup] 里挑 git 工作区干净的那个(git-info.isClean 检测；都脏/都净按序取主目录；主目录被占用则自然用 backup)。用异步单飞 pump(pumping+pumpQueued)串行化目录预留，isClean 的 await 期间不会有第二个分配交错，杜绝两任务抢同一目录。会话内后续消息复用上次锁定目录(不重挑)，保证 --resume 续接不断。
- 会话工作区面板(WorkspacePanel.jsx)：Chat 顶部固定栏(非空会话才显示)，展示当前会话工作目录的分支/改动文件，点文件懒加载 git diff。工作目录由 main.js 的 resolveConvWorkdir(id) 解析(selfDev→conv.workdir；否则读 projectSession.workdir=调度器实际选中的目录，没跑过任务回退 project.path)，resumeCmd/compact 共用此 helper。projectSession.workdir 在派发(dispatching 事件)时就由 store.setProjectWorkdir 提前落库，面板执行中/手动刷新即反映真实目录(含 backup)，不必等任务结束。三个 IPC：workspace:info / workspace:fileDiff / workspace:openVscode(code CLI 优先，vscode:// 兜底)。任务结束(currentConv 变化)自动刷新。
- 消息区滚动跟随(Chat.jsx)：贴底(距底<60px)时新消息/进度流自动跟随到底；用户往上翻看历史时(stickRef=false)不打扰——即便别的会话在跑刷新了全局 liveProgress 也不强拉当前视图到底。切换会话时强制跳最新并重置为贴底。

## 开发约定

- 改完源码要重启才生效：npm start 起的 Electron 主进程会缓存 require 的 lib/*，改 lib 或 app/main.js/preload.js 后必须重启进程；改 renderer(src/**) 靠 Vite HMR 自动热更，刷新窗口即可，无需重启。
- 打包：npm run repack（= build:renderer + dist + 装到 /Applications）。打包版数据在 ~/Library/Application Support/msg-agent/，开发版数据在仓库根目录。
- 两份 projects.json：dataPath 副本(可写,设置面板改的是它)优先于 codePath 原件。main.js 启动时增量合并原件里的新项目到副本。新建项目走设置面板「新建项目」(projects-store.addProject)，写的是 dataPath 副本。
- 代码里中文直接写，不做 i18n。
- 改前端后用 CDP(electron 起时带 --remote-debugging-port=9223) + DOM 断言验证，别只靠截图。9223 的 /json 里挑 url 含 5173 的 page 拿 webSocketDebuggerUrl。
- 语法自查：lib/*.js 用 node -c；renderer 的 .jsx 不能 node -c(需 JSX 转译)，靠 Vite 转译是否报错为准(curl http://localhost:5173/src/... 看返回是否为编译后 JS)。
- 提交/打包/push 需用户明确要求，不要自作主张。

## 常见坑

- subAgent 在大项目(如有数 2.1G，node_modules 1.3G)里别用 grep -r / find 全盘扫(单次十几秒)，taskPrompt 已要求用 Grep 工具(ripgrep 自动跳过 node_modules)。
- abort 是 SIGKILL 硬杀 claude 子进程；被杀的 session 一般仍可 resume，但要留意状态。
- stream-json 模式 claude 首个 assistant 事件有几秒到几十秒延迟(ttft)，这期间只有 system 事件，属正常。
- 这个 claude 版本用 TaskCreate/TaskUpdate(逐条)管理任务清单，不是一次性的 TodoWrite。makeTodoTracker 两者都兼容。
