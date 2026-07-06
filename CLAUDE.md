# CLAUDE.md — msg-agent 项目指南

给未来在本仓库工作的 Claude / subAgent 的快速上手指南。动手前先读这份。

## 这是什么

msg-agent 是一个消息驱动的多项目调度器：用户发一句自然语言消息 → 路由判断该交给哪个京东前端项目、干什么活 → 拉起一个 claude -p headless subAgent 在目标项目目录里执行 → 结果归档 + 通知。

两个入口：
- CLI：node agent.js（单条）、node watch.js（监听 inbox/）
- Electron 桌面应用：npm start（开发）/ /Applications/msg-agent.app（打包版），对话界面 + 实时进度 + 会话树。

## 架构与数据流

用户消息
  → router.js       LLM 路由：判断 projectId / taskType / isWrite / confidence
  → pipeline.js     编排：路由→(写确认)→dispatch→归档→记忆，产出结构化结果
  → scheduler.js    并发控制 + 工作区目录锁 + 同项目忙时分流 backup 副本
  → dispatcher.js   执行前准备(切分支/codegraph sync/joycode) + 拉起 subAgent + 超时兜底
  → claude.js       claude -p headless 调用封装(权限模式/工具白名单/stream-json/超时/abort)

关键：router 决定去哪，dispatcher 真正执行，claude 是最底层进程封装。

## 关键文件职责

- lib/router.js：LLM 路由(loadProjects/route/extractTasks) + matchOtherProject 词面匹配
- lib/dispatcher.js：准备工作区 + 构造 taskPrompt + 调 claude；describeEvent/toolLabel 把 stream 事件转中文进度；makeTodoTracker 累积任务清单；超时分级
- lib/claude.js：callClaude spawn claude -p。支持 streamJson+onEvent 逐行事件、resumeSessionId 续接、signal 打断。usageToContextTokens 算上下文占用
- lib/pipeline.js：processMessage 全流程编排，返回结构化结果(decision/status/result/sessionId/contextTokens 等)
- lib/store.js：会话持久化(conversations/)：会话树(parentId/children)、projectSessions、setContextUsage、deleteConversation(级联清子节点+附件)
- lib/scheduler.js：并发上限 + 工作区锁 + backup 分流
- lib/projects-store.js：projects.json 读写(设置面板用)，过滤 selfDev
- lib/paths.js：dataPath(可写副本,优先) / codePath(仓库原件) 解析
- app/main.js：Electron 主进程：IPC handlers、handleMessage(路由/直连/selfDev 分支)、task:start/stage/done 推送
- app/preload.js：contextBridge 暴露 window.agent.* API
- app/renderer/renderer.js：渲染进程：会话列表/消息/实时进度/任务清单/上下文环形图/右键菜单等全部 UI 逻辑
- app/renderer/index.html：单文件 HTML + 全部 CSS(三档主题:浅/深/跟随系统)

## 核心概念

- 会话树：父会话(路由会话，parentId=null)下挂它路由到的项目 subAgent 子节点(独立 conv 文件)。父/子各自有 sessionId，靠 --resume 续接。
- directDispatch：跳过 LLM 路由，直连指定项目。三种情况：子节点续发、selfDev 元会话、父会话沿用上次项目(lastRoutedProject + matchOtherProject 判断)。
- selfDev 元会话：conv.selfDev=true，直连本仓库(msg-agent 自身)，默认可写。顶部「开发 msg-agent」进入，不混在业务项目列表。
- 权限模式：只读=default(白名单 allowedTools) / 写=acceptEdits / 全权限=bypassPermissions(设置里开)。headless default 模式遇未 allow 的工具会自动跳过而非挂起。
- 上下文占用：从 claude json 的 usage(input+cache_read+cache_creation) 算 token，modelUsage.contextWindow 取窗口。记在真正跑 claude 的会话上(子节点/元会话)。
- 实时进度事件：dispatcher 通过 onStage(stage, detail) 推送。activity(工具动作/说话)、warn(临近超时)、todos(任务清单)是瞬时事件，main.js 只推送不持久化。

## 开发约定

- 改完源码要重启才生效：npm start 起的 Electron 主进程会缓存 require 的 lib/*，改 lib 或 app/main.js 后必须重启进程；改 renderer.js/index.html 刷新窗口即可。
- 打包：npm run repack（= dist + 装到 /Applications）。打包版数据在 ~/Library/Application Support/msg-agent/，开发版数据在仓库根目录。
- 两份 projects.json：dataPath 副本(可写,设置面板改的是它)优先于 codePath 原件。main.js 启动时增量合并原件里的新项目到副本。
- 代码里中文直接写，不做 i18n。
- 改前端后用 CDP(--remote-debugging-port=9222) + DOM 断言验证，别只靠截图。
- 语法自查：node -c <file>。
- 提交/打包/push 需用户明确要求，不要自作主张。

## 常见坑

- subAgent 在大项目(如有数 2.1G，node_modules 1.3G)里别用 grep -r / find 全盘扫(单次十几秒)，taskPrompt 已要求用 Grep 工具(ripgrep 自动跳过 node_modules)。
- abort 是 SIGKILL 硬杀 claude 子进程；被杀的 session 一般仍可 resume，但要留意状态。
- stream-json 模式 claude 首个 assistant 事件有几秒到几十秒延迟(ttft)，这期间只有 system 事件，属正常。
- 这个 claude 版本用 TaskCreate/TaskUpdate(逐条)管理任务清单，不是一次性的 TodoWrite。makeTodoTracker 两者都兼容。
