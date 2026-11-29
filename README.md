# msg-agent — 消息驱动的多项目自动化 Agent

把你收到的消息丢进来，AI 自动判断该去哪个项目、干什么活，拉起 subAgent 在对应目录完成任务，结果保存在会话中并发送桌面通知。

## 核心链路

```
消息(手动/inbox投递)
   ↓
AI 路由(router)          判断项目 + 任务类型 + 是否写操作 + 分支/关联/新建应用
   ↓
调度器(scheduler)        并发控制 + 工作区目录锁 + backup 副本「干净优先」选目录
   ↓
执行前准备(dispatcher)   按需切分支 → codegraph sync → 直接注入 .joycode 规则/技能索引
   ↓
subAgent 执行            Claude/Codex/DSH 按会话权限档位执行
   ↓
结果回传                保存在会话中，桌面通知点击返回应用
```

## 快速上手

```bash
# 手动跑一条(默认只路由不执行，dry-run)
node agent.js "观星台首页打不开"

# 真正执行(只读任务自动跑，写操作会二次确认)
node agent.js "有数报表导出坏了" --execute

# 完成后发桌面通知
node agent.js "..." --execute --notify

# 监听模式：往 inbox/ 丢文件就自动处理
node watch.js                          # 只路由不执行(最安全)
node watch.js --execute                # 执行只读任务，写操作交人工
node watch.js --execute --allow-write  # 无人值守也执行写操作(慎用)
node watch.js --execute --concurrent 3 # 最多并行 3 个任务
# 然后：echo "有客客户列表加载慢" > inbox/task.txt
```

## 桌面应用

- Claude 与 Codex 都支持运行中补充消息；补充消息先显示为待发送气泡，真正注入当前任务前可取消。
- Codex App Server 会把当前配置的任意 MCP server 工具动态桥接给模型，不依赖 Chrome、Deco 等服务的硬编码适配。
- Deco MCP 默认不加载；任务提到 Deco/高保真/线上代码时，按当前引擎自己的 MCP 配置临时挂载 `deco-mcp-server-prod`，避免每轮都带一份工具定义。DSH 不支持 MCP，JoyCode 的 Deco 配置被禁用时也不会挂载。

命令行之外，还打包了一个 macOS 桌面应用（对话界面 + 实时进度 + 会话树 + 开关配置）。

**日常使用**：双击 `/Applications/msg-agent.app`（或启动台搜 msg-agent）。
- 首次登录后自动完成初始化：同步京东模型授权、安装 JoyCode CLI、打开 JoyCode 登录页，登录后自动同步网关模型；失败可在「设置 → 通用 → 账号」重新运行。
- 聊天框发消息 → 实时看路由/准备/执行各阶段 → 在会话中查看执行结果和本地截图
- 右上角 ⚙️ 设置：默认引擎/模型、模型供应商（Base URL、协议、加密 API Key）、并发数、inbox 监听、桌面通知
- Codex 可直连 Responses Provider；仅支持 Chat Completions 的服务会自动经过应用内临时兼容代理。Claude 可直连 Anthropic Messages 兼容服务。
- 设置 → 通用 → 执行可按需启用应用私有 Headroom；默认关闭，启用后在本机代理压缩 Claude/Codex 上下文，异常时自动降级直连。
- subAgent 固定自动执行，并使用最大写权限

### 内置浏览器

- 顶部“浏览器”入口支持多标签页、前进后退、刷新、缩放、完整页面截图和原生 DevTools。
- 内置 Console / Network 调试面板最多保留 500 条日志和 1000 条请求；敏感请求头自动脱敏，响应正文按需读取且限制为 2 MB。
- 浏览器使用独立持久化 Session，不与 msg-agent 页面共享 Cookie；摄像头、麦克风等网页权限默认拒绝。
- 内置浏览器默认在独立窗口中运行，也可通过工具栏双向切换为主窗口内嵌模式；切换时保留标签页、历史、授权及调试数据。
- Agent 默认无权读取或操作网页。开启“允许 Agent 操作当前标签页”后，当前会话可导航、点击、填写、按键、等待页面内容，并读取 Console、Network、响应正文和截图。
- 可在“设置 → 通用 → 内置浏览器”隐藏浏览器入口。

### 电脑操作（Computer Use）

- 设置 → 通用 → 电脑操作默认关闭；开启后需在系统设置中授予辅助功能与屏幕录制权限。
- 在输入框用 `/computer <任务>` 可直接发起桌面操作任务；未开启时会先确认开启。
- 支持 `list_apps`、`get_app_state`、`click`、`drag`、`type_text`、`press_key`、`scroll`、`set_value`、`perform_secondary_action`、`screenshot`。
- 操作前先读取 Accessibility 树，优先按元素 `ref` 执行 `set_value` / `AXPress` 等后台动作；坐标点击只作为兜底。
- 每个应用首次操作会弹窗确认，可选择“仅本次”或“始终允许”；始终允许列表可在设置中移除。
- 终端、系统设置、密码管理和 msg-agent 自身始终禁止操作。应用级授权只决定能否操作该应用、不区分具体动作，涉及登录、支付、删除数据等敏感操作时请核对 Agent 的操作内容。
- 截图压成最大 1280 宽的 JPEG，只写入 `cache/computer-use`，默认上限 400 MB，超限自动清理最旧文件，不写入会话文件。

### 桌面应用特性

- **收件箱式会话列表**：所有会话（含需求会话）统一按项目分组展示，不额外标注需求归属；顶部按状态筛选(全部/进行中/需拍板/已完成)，支持搜索项目名/会话全文。
- **实时流式进度**：subAgent 执行时用 `stream-json` 逐步展示"正在做什么"——🔧 工具动作(读取/编辑/执行/搜索…带关键参数)、💬 agent 阶段性说话，不再是干等"执行中"。
- **运行中补充消息**：Claude 与 Codex 执行过程中可继续发送要求，消息会直接加入当前 turn，不需要先停止任务；引擎暂不可接收时自动回退为顺序排队。
- **会话工作区面板**：会话顶部固定一栏，显示当前工作目录的 🌿 分支、改动文件数(领先/落后上游标记)；展开列出每个改动文件(新增/修改/删除着色 + 增删行数)，点某文件内联展开该文件的 git diff(逐行 +绿/-红 着色)；支持用 VSCode、SourceTree、终端或 iTerm2 打开当前文件夹。展示的是 agent 实际所在目录——backup 项目挑了副本目录时，这里跟着显示副本(派发时即落库，不必等任务结束)。任务结束自动刷新。
- **消息区智能滚动**：贴在底部时新消息/实时进度自动跟随到底；一旦往上翻看历史记录就不再打扰，即便别的会话正在跑、进度在刷新，也不会把当前视图强拉回底部。切换会话时回到最新。
- **上下文占比环形图**：左下角环形图显示当前会话上下文用量(仿 Claude Code)，悬浮看百分比，颜色分级(绿<70%/黄70-90%/红≥90%)；点击环形即调 `/compact` 压缩历史，压缩时环形转圈动画。
- **排队与打断**：执行中再发消息即时显示为"排队"气泡，当前任务完成后自动接着处理；按 `Esc` 打断当前会话正在跑的任务。
- **父会话续发沿用项目**：在会话里连续发消息，默认沿用上一条路由到的项目、直连那个 subAgent 不再重新路由；只有消息命中别的项目关键词时才重新路由。
- **按会话记发送/停止**：每个会话各自维护运行态，切到哪个会话按钮就反映那个会话在跑/空闲；停止只作用于当前会话的任务，不误伤其他会话。等待工作区目录或全局并发名额的任务也可立即停止并退出队列，不会释放其他任务占用的目录锁。
- **需求↔分支自动记忆**：不用在设置里手填，直接在对话里说"在 feature/xxx 上做 YY"，agent 自动记住，下次相关任务自动切到对应分支。
- **混合记忆召回**：同时使用关键词匹配和 macOS 本地 embedding 语义召回，并通过排序融合选出相关记忆；语义能力不可用时自动退回关键词召回。
- **设置面板**：通用/项目/记忆三个 tab。项目 tab 可搜索/星标常用/编辑描述关键词，顶部「新建项目」用系统目录选择器选路径、id 默认取目录名可改；记忆 tab 按项目/全局分组查看与删除。
- **会话右键菜单**：对话列表右键 → 复制会话 id / 删除。
- **开发 msg-agent 元会话**：顶部「🛠 开发 msg-agent」按钮进入元会话，直接跟 Claude 说需求改 msg-agent 自身(直连本仓库、默认可写)。

**开发调试**（不打包，直接跑）：
```bash
npm start        # electron . 启动，改完 app/ 或 lib/ 重启即可看到效果
```

**数据位置**（打包版）：`~/Library/Application Support/msg-agent/`
- `projects.json` 项目注册表（首次启动从代码拷入，**打包版改这里**）
- `logs/` `cache/` `inbox/` 审计日志、文档读取缓存、投递箱

### 如何更新 app（改了代码后）

```bash
cd ~/msg-agent
# 1. 改代码(app/ 或 lib/)，先用 npm start 验证效果
#    (renderer 改动靠 Vite HMR 热更；改 lib/main.js/preload.js 要重启进程)
npm start
# 2. 一步重新打包并重装到 /Applications(含 build:renderer + 去隔离属性)
npm run repack
```

公开版通过“设置 → 通用 → 版本与更新”从行云 Coding 发行版一键更新。版本创建时机、产物规范和发布命令见 [公开版更新与发行设计](docs/releasing.md)。

> ⚠️ 注意：打包版读的是 `~/Library/Application Support/msg-agent/projects.json`（首次启动拷入的副本），不是代码里的。
> - 只想加/改项目：直接用 app 里「设置 → 项目 → 新建项目」，或手动编辑那个副本，重启 app 生效，**无需重新打包**。
> - 改了代码逻辑：走 `npm run repack`；`projects.json` 副本已存在时不会被覆盖，需要同步的话手动拷 `cp projects.json ~/Library/Application\ Support/msg-agent/`。

## 目录结构

```
agent.js            CLI 入口(单条消息)
watch.js            inbox 文件夹监听(自动接入 + 并发调度)
projects.json       项目注册表(路由的唯一依据) —— 见下方"数据结构"
build-codegraph.sh  批量给常用项目建 codegraph 索引
app/                Electron 桌面应用
  main.js           主进程(窗口/IPC/PATH修复/打包时数据目录重定向/内置inbox监听)
  preload.js        安全 IPC 桥接
  config.js         开关配置读写(config.json)
  fix-path.js       修复 Finder 启动拿不到 shell PATH 的问题
  renderer/         对话界面(Vite + React 19 + antd 6 + Zustand)
    index.html      Vite 入口
    src/App.jsx     根组件 + 全局键盘(Esc 打断)
    src/store.js    Zustand 全局状态
    src/components/  ConvList/Chat/WorkspacePanel/Settings/ProjectSettings/MemorySettings…
lib/
  paths.js          统一可写目录解析(打包后指向 userData，CLI 用项目目录)
  router.js         AI 路由：读注册表+消息，结构化输出路由决策
  scheduler.js      并发调度器：并发上限 + 工作区目录锁 + backup「干净优先」选目录
  dispatcher.js     执行前准备(切分支/sync/.joycode 索引) + 拉起 subAgent + 总超时兜底
  git-info.js       只读 git 查询(分支/改动文件/单文件 diff/工作区是否干净)，供工作区面板与调度器用
  claude.js         claude -p headless 调用封装(权限模式/工具白名单/超时)
  pipeline.js       核心流程 processMessage()，CLI/watch/桌面应用共用
  cache.js          本产品缓存分类统计与安全清理
  notify.js         桌面通知(terminal-notifier，回退 osascript)
  logger.js         审计日志(logs/audit-YYYY-MM-DD.jsonl)
inbox/              投递箱：丢 .txt/.md/.message 文件即触发
inbox/processed/    处理后归档(带时间戳+状态+原名)
cache/joyspace/     文档读取导出的 Markdown 缓存
logs/               审计日志 + watch 运行日志
```

## 缓存管理

在「设置 → 通用 → 缓存管理」查看各分类的磁盘占用、文件数和保存位置，可选择分类清理或一键清理全部缓存。分类包含文档读取缓存、临时截图、运行临时文件、运行日志、旧版结果文件和浏览器缓存。任务或更新安装运行时暂停清理。

JoySpace 阅读导出统一保存到应用数据目录的 `cache/joyspace/`，历史文件仅纳入本产品会话执行记录可确认的临时 Markdown。不会扫描删除整个 `/tmp` 或第三方 CLI 缓存。会话、附件、项目源码、看板数据、模型、Cookie、书签和登录信息不在清理范围内。

不再生成结果 HTML 或自动将结果、截图写入 JoySpace。旧版 `outputs/` 文件可通过缓存管理主动清理；会话文字结果仍然保留。本地截图清理后不可再打开，显式要求发布 JoySpace 文档的能力不受影响。

## 安全设计

- **默认 dry-run**：不加 `--execute` 只路由不执行
- **权限跟随会话档位**：只读 / 工作区写入 / 完全访问会映射到各引擎：Claude=`plan`/`acceptEdits`/`bypassPermissions`，Codex=`read-only`/`workspace-write`/`danger-full-access`，DSH=`DSH_PERMISSION_MODE=read-only/workspace-write/danger-full-access`；历史低权限 Codex 线程不续接
- **DSH 上下文恢复**：同模型、同权限的后续消息通过 SDK 原生 `resume_session` 恢复持久化历史；运行时缺少该接口或历史不可用时，退回任务记录和对话上下文重建，不绕过会话占用锁。暂不支持终端续接，请在应用内继续任务。应用层摘要压缩后使旧 DSH 会话失效，下一轮按摘要重建。
- **DSH 上下文压缩（应用层摘要）**：DSH 没有可交给引擎的 `/compact`，`/compact` 会把较早对话压成应用层摘要保存到会话，后续 prompt 只带摘要和未被摘要覆盖的新消息；它只影响下一轮重建的 prompt，不处理单轮执行中的上下文溢出（单轮压力由 DSH 原生 compaction 负责）。摘要按字符预算保留最近历史、只推进到完整纳入的消息，并用只读权限、禁用工具插件在目标项目目录执行；压缩后不再发探针，占用值按最终上下文长度估算。环形上下文占用按最后一次模型请求计算，不再把整轮多次请求累加。
- **DSH 运行时版本**：新装默认安装 `deepseek-harness-sdk 0.2.1rc2`（含原生 compaction 与 `dsh_home` patch 能力）。这个默认值取应用验证过的版本，不等同于本机实际运行时；已有 0.1.x 环境可在设置里更新运行时。
- **DSH 网关兼容**：`0.1.x` 保留原生 Chat Completions 请求，包括已支持 `dsh_home` 的 `0.1.2/0.1.5`；`0.2.x` 起自定义网关通过原生 pi-ai 适配器明确使用 Chat Completions，避免官方 Provider 改用 Messages 后协议错配。模型请求发生超时、限流或临时服务错误时，先在当前工具步骤内最多重试 3 次；仍失败时应用续接原生会话，不从头重复执行工具。
- **DeepSeek 思考与网关重试**：Codex 的 Responses ↔ Chat 桥接保留 `reasoning_content` 和并行工具调用的归属；缺失思考内容的旧会话在应用内续接失败时自动重建上下文。HTTP 408 和网关 `400/code=4014` 原样重试请求，最多额外 2 次，不重放工具；其他非法请求直接报错。
- **写操作确认**：CLI 交互确认；watch 无人值守默认跳过写操作交人工(除非 `--allow-write`)
- **切分支护栏**：仅 front-utils 这类分支即插件的库才切；有未提交改动就中止，绝不硬切/stash
- **总超时兜底**：dispatch 硬超时(只读任务 12 分钟 / 写任务 21 分钟)，防任何一步 hang 卡死工作区锁；内部 subAgent 超时只读 10 分 / 写 18 分，超时前 1 分钟推临近预警，超时/中断时在错误里附带"最后进行的操作"便于回溯卡点
- **低置信度停止**：路由置信度 <0.5 不执行
- **全局忽略**：`.claude/`、`.codex/` 和 `.codegraph/` 应加进 ~/.gitignore_global，避免污染仓库

## 项目自描述 `.msgagent.json`

设置页“新建项目”会在所选项目根目录生成 `.msgagent.json`。项目名、路由描述、关键词、运行访问方式和特殊平台由项目自身维护；物理路径由配置文件所在目录推导。中央 `projects.json` 只需保留 `{ "id", "path" }` 作为发现索引，并继续兼容尚未迁移的旧条目。编辑旧项目时会自动把项目字段迁入项目根目录配置。

```json
{
  "version": 1,
  "project": {
    "id": "demo-web",
    "name": "演示项目",
    "description": "演示项目 Web 前端",
    "keywords": ["演示", "demo"],
    "capabilities": ["code", "query"],
    "runAccess": { "type": "devLogin" },
    "platform": "speedloop"
  }
}
```

配置还可在顶层声明 `scaffolding`、`runAccessTypes` 和 `platforms`，应用加载时会与中央兼容配置合并。`o2`、JoySpace、SpeedLoop 仍是应用内置集成。

## projects.json（兼容与全局配置）

```jsonc
{
  "projectRoot": "/Users/chenxin559/Downloads/jd",
  "runAccessTypes": {          // 项目跑起来后怎么访问才有登录态
    "chenxin-proxy": "用 http://chenxin.jd.com:<端口> 访问(localhost 无登录态)",
    "devLogin": "先访问 /devLogin 拿登录态，再从首页逐层点进",
    "mock": "直接访问走 mock 数据，真实接口需 App 环境"
  },
  "scaffolding": {             // 新建应用的脚手架规则
    "micro-frontend": { "createIn": "...", "command": "npx @jd/weaf-cli create", "doc": "..." },
    "light-app":      { "createIn": ".../bf", "command": "npx @jd/meaf-m-cli create", "doc": "..." }
  },
  "projects": [
    {
      "id": "gxt-web",
      "path": "/Users/chenxin559/Downloads/jd/gxt-web",
      "description": "【观星台】数据看板...",   // 越准路由越准
      "keywords": ["观星台", "gxt"],           // 强路由提示
      "capabilities": ["code", "query"],
      "frequent": true,                        // 常用项目(已建 codegraph 索引)
      "related": [{ "id": "xlt-web", "relation": "共用后端..." }],  // 联动提示
      "runAccess": { "type": "devLogin" }      // 访问规则
      // front-utils 专有: "branches": [{plugin, branch, package, ...}]  分支即插件
    }
  ],
  "backupWorkspaces": {        // 主项目的第二副本：新任务派发前挑 git 干净的那个目录，也用于同项目并发免切分支
    "youke-web": ".../backup/youke-web"
  }
}
```

## 常见维护

```bash
# 新增/修改项目后，给它建 codegraph 索引
codegraph init <项目路径> && codegraph index <项目路径> --quiet

# 批量给常用项目建索引
bash build-codegraph.sh

# 看某天的审计日志
cat logs/audit-2026-07-05.jsonl | node -e "..."   # JSONL 格式

# watch 卡住/换账号时清理锁
rm -f .watch.lock
```

## 需求

需求是会话的容器：需求管理放在侧栏可折叠的「需求」区块里，点需求进入详情页（仓库与分支、一键切换、新建会话、归档/删除），区块右上角可新建需求。收件箱统一展示所有会话（含需求会话），但不在会话行上标注需求归属。设置里不再有需求页签。

### 更换需求绑定的分支

结束需求任务后，在左侧栏切到「需求」，点需求标题进入需求详情页，点「一键切换所有仓库」，填写迭代分支名（如 `fix/逆向分析数据问题`）后提交：应用会先检查每个仓库是否已有同名的本地或远程分支，已存在就直接切换并绑定（远程分支自动建立本地跟踪），都不存在才基于最新 `origin/master` 新建。工作区有未提交改动的仓库会跳过，结果里会列出每个仓库的成功、跳过和失败原因。也可以只在某个仓库行点「切换分支」做单仓库调整；历史消息和其他分支提交不受影响，切换后继续原会话即可。

如果已经用终端或 VS Code 手动切好本地分支，也可以点「绑定当前分支」直接确认，不会改动文件。临时查看另一分支时，切回原绑定分支即可，不用重新绑定。切换前先检查 `git status`，不要强制覆盖改动。

## 仓库记忆

记忆保存在应用数据目录，不修改业务仓库。独立项目、父目录中的子仓库和需求 worktree 都按源仓库读写同一份记忆。点名某个仓库（含文件路径）时只检索该仓库；跨仓库任务分别检索、分组展示，不读取需求 ID 或父目录的混合记忆。

多仓库任务用 `[[MEMORY:仓库:仓库名| 内容]]` 标明归属，不确定时不写入。旧版按需求入口拆出的仓库记录，能根据原仓库路径核对的会自动归并；混合记录须逐条确认，不会按文件名整组分摊。

子仓库无需单独注册：系统从实际工作目录、编辑器文件或已改动文件向上定位最近的 Git 根目录，不递归扫描整个项目。若只能定位到容器目录而不能确认任何仓库，则不读写项目记忆，全局记忆和用户偏好不受影响。

## 已知限制

- **front-utils 分支即插件**：切分支后 codegraph 需重新 sync(dispatcher 已自动处理)；索引只反映当前分支的文件
- **消息接入**：目前靠 inbox 文件投递。真正接咚咚需额外做浏览器自动化桥接(未实现)
- **codegraph 索引**：是纯文件快照(无分支维度)，dispatcher 每次执行前自动 sync 对齐

## 终端直连 JoyCode 海外模型（jcodex / jclaude）

让裸终端的 `codex` / `claude` 命令也能通过 JoyCode 登录态访问海外模型
（GPT-6 Sol / GPT-6 Astra / Claude-Opus-5-hq 等），复用本仓库 `lib/joycode-gateway-proxy.js`
的网关代理（v2.5.0 应用内同款路径），与 dongcc 等其他代理互不冲突。

### 一键接入

```bash
# 前提：安装并登录 joycode-cli（joycode-cli login），之后：
node scripts/joycode-gateway-term.js setup
```

setup 幂等可重复执行，会自动完成：
1. 启动长驻网关代理（`127.0.0.1:18789`，token 落在 `~/.joycode/gateway-term.json`，跨重启稳定）
2. 写 codex 配置：`~/.codex/config.toml`（provider，managed 块）+ `joycode.config.toml`（profile）+ 模型目录
3. 写 claude 配置：`~/.claude/profiles/joycode-gateway.json`（Anthropic 环境变量 + bypassPermissions）
4. 在 `~/.zshrc` / `~/.bashrc` 注入 `jcodex` / `jclaude` 包装函数（managed 块，代理未运行自动拉起）

也可在设置的「JoyCode 模型来源 → 终端接入」中点击「一键配置」「启动」「停止」「还原配置」。
首次写入前自动备份到 `~/.joycode/gateway-term-backup.json`，重复配置不会覆盖备份。
「同步 JoyCode 模型」会同时刷新已配置终端的 GPT 模型列表，无需另设刷新按钮。
终端代理与 msg-agent 内代理独立，停止或还原不会修改应用内模型配置或 JoyCode 登录态。

### 使用

```bash
jcodex            # = codex --profile joycode，默认 GPT-6 Sol，/model 可切 GPT 系
jclaude           # = claude --settings joycode-gateway.json，默认 Claude-Opus-5-hq，bypassPermissions
```

### 常用管理命令

```bash
node scripts/joycode-gateway-term.js status        # 代理状态
node scripts/joycode-gateway-term.js stop          # 停止代理
node scripts/joycode-gateway-term.js restore       # 停止代理并还原终端配置
node scripts/joycode-gateway-term.js write-catalog # JoyCode 上新 GPT 模型后刷新 codex 列表
node scripts/joycode-gateway-term.js models        # 列出网关可用模型
```

还原后请重开终端。还原只移除共享配置中的接入块，保留其他改动；专用配置恢复备份，原本不存在的文件删除。
旧版 setup 没有备份时，只清理可识别的接入配置，无法找回此前被覆盖的同名文件；不会删除 `~/.joycode/auth.json`。

### 已知限制（网关侧行为，实测确认）

- 网关 `/v1/responses` 端点只支持 **GPT 系**模型，`/v1/messages`（Anthropic）端点只支持
  **Claude 系**——传错模型名会报 `1032 HTTP调用异常`。因此 codex 模型列表只收 GPT 系、
  claude 只用 Claude 系。
- 依赖 `~/.joycode/auth.json` 登录态；任务启动前检查本地登录信息。网关返回登录失效（包括 HTTP 200 包裹的业务 401）时，会立即提示重新登录，不再显示为空响应错误。可在「设置 → 执行 → 模型来源」打开 JoyCode 登录页，或运行 `joycode-cli login`，完成后重试原任务；鉴权失败时会清除旧凭据缓存，但不会清除会话或模型配置。
- 需要独立调试或使用其他登录态文件时，可在「设置 → 执行 → 模型来源 → JoyCode 登录态文件」选择文件；点「恢复我的登录态」切回 `~/.joycode/auth.json`。也可设置环境变量 `MSG_AGENT_JOYCODE_AUTH_JSON=/path/to/auth.json`（支持 `~`），应用设置优先于环境变量。显式指定文件后不再回退 JoyCode 桌面端登录态；文件缺失或内容不完整会按未登录处理。
- 日志在 `~/.joycode/gateway-term.log`。
