# JoyAnywhere 双向集成设计

> 文档状态：初版已在 `feature/joyanywhere-integration-v1` 落地
>
> 目标读者：产品、前端、Electron/Node.js 开发
>
> 相关组件：`msg-agent`、`@jd/joyanywhere-hook`、`@jd/joyanywhere-hook-codex`

## 1. 一句话结论

可以集成，而且不需要修改 JoyAnywhere 移动端或 `@jd/joyanywhere-hook` 包，但不能只把全局 Hook 打开就算完成。

当前安装的 `@jd/joyanywhere-hook@0.1.4` 已从包入口公开 `sessionStart`、`reportMessage`、`sessionEnd` 和 `DEVICE_ID`。因此，`msg-agent` 可以只修改自身，在 Electron 主进程中增加长期运行的 **JoyAnywhere Bridge**：使用公开 API 建立远程会话和回传任务状态，并使用包当前的 `/ws/daemon/{agentId}` 协议保持在线、接收移动端消息和发送 ACK。移动端和 Hook 包均无需改动。

移动端消息进入 Bridge 后，仍交给产品已有的消息入口；产品的任务进度、提问和最终结果也统一由 Bridge 上报。这样移动端和桌面端看到的是同一条产品会话，而不是两个互不知情的 Claude 进程。

初版同时检测 `@jd/joyanywhere-hook-codex@0.2.0`。该版本发布包声明的 `dist/index.js` 实际不存在，所以产品不直接加载其入口。当前实现统一使用 `@jd/joyanywhere-hook` 的公开上行 API，并按两个包共同使用的 daemon WebSocket 帧协议完成下行；当产品会话使用 Codex 时，远程 session 仍以 `agentType=codex` 创建。

## 2. 为什么不能直接使用现有 Hook

### 2.1 当前产品如何运行 Claude

`msg-agent` 不是打开一个永久存在的 Claude Code 终端，而是每轮任务启动一次 `claude -p` 子进程：

1. 用户消息进入 `app/main.js` 的 `handleMessage`。
2. 消息经 `pipeline`、`dispatcher` 路由和准备。
3. `lib/claude.js` 启动一次 headless Claude 子进程。
4. 子进程通过 `stream-json` 输出进度。
5. 本轮结束后，子进程退出；产品只保存 `sessionId`，下一轮再使用 `--resume`。

```mermaid
flowchart LR
    User[桌面端用户] --> Handle[handleMessage]
    Handle --> Pipeline[pipeline / dispatcher]
    Pipeline --> Claude[claude -p 子进程]
    Claude --> Stream[stream-json 事件]
    Stream --> Store[会话与任务状态落盘]
    Stream --> UI[桌面端实时进度]
    Claude --> Exit[本轮结束后进程退出]
    Exit --> Session[保存 sessionId，下一轮 resume]
```

关键代码位置：

- 消息总入口：`app/main.js:362`
- 运行中任务表：`app/main.js:181`
- 运行中补充消息 IPC：`app/main.js:1156`
- Claude stdin steering：`lib/claude.js:115`
- Claude 子进程启动：`lib/claude.js:141`
- Agent session 持久化：`lib/store.js:407`

### 2.2 JoyAnywhere Hook 的默认工作方式

当前 `@jd/joyanywhere-hook` 的默认模式是：

1. Claude Code 的 `SessionStart` Hook 启动一个守护进程。
2. 守护进程通过 WebSocket 接收移动端消息。
3. 守护进程通过终端注入或 Claude Agent SDK 把消息送回 Claude。
4. 守护进程依赖宿主 Claude Code PID 判断是否继续存活。

这个模式适合“用户长期打开一个 Claude Code 终端”的场景，但与 `msg-agent` 的一次性 headless 子进程存在三个冲突：

| 冲突 | 直接后果 |
| --- | --- |
| Claude 正在执行时，Hook daemon 会把 session 标记为 busy | 移动端补充消息可能被直接拒绝 |
| Claude 本轮结束后进程退出 | daemon 随后退出，移动端无法稳定继续发消息 |
| SDK 注入会启动另一个 Claude 执行过程 | 新过程不在 `msg-agent` 的 `running`、Store 和 UI 管理范围内 |

因此，现有全局 Hook 可以继续服务普通终端里的 Claude Code，但不应直接承担 `msg-agent` 的完整双向通信。

## 3. 设计目标

### 3.1 必须实现

1. 移动端能看到 `msg-agent` 的会话、进度、提问和最终结果。
2. 移动端发来的消息进入原产品会话，不创建“产品不知道”的独立 Claude 进程。
3. 任务运行中，消息走现有 steering；任务空闲时，消息创建新一轮任务。
4. 桌面端和移动端共享同一份会话记录、Agent session 和任务状态。
5. 重复投递不会重复执行。
6. 断网、应用重启、Claude 执行失败时都有明确状态和恢复路径。
7. 安装第三方组件时展示当前阶段和进度条。
8. 用户主动选择项目后，该 Conversation 永久绑定这个项目及其实际工作目录；后续桌面消息、移动端消息、自动恢复和 Agent 自身都不能切到其他项目或其他副本目录。

### 3.2 本期不做

1. 移动端上传图片或文件附件。
2. 在移动端编辑多 Agent 编排计划。
3. Windows 支持。当前 Hook 包只声明 macOS/Linux 支持，Windows 后续单独评估。
4. 把 JoyAnywhere 的账号体系合并进 `msg-agent`。

## 4. 总体架构

### 4.1 目标结构

```mermaid
flowchart TB
    Mobile[JoyAnywhere 移动端]
    Server[JoyAnywhere Server]

    subgraph Desktop[msg-agent Electron]
        Bridge[JoyAnywhere Bridge]
        Router[Inbound Router]
        Reporter[Event Reporter]
        Handle[handleMessage]
        Running[running / control.steer]
        Store[Conversation Store]
        UI[Renderer UI]
    end

    subgraph Agent[执行引擎]
        Claude[Claude Code]
        Codex[Codex]
        DSH[DeepSeek Harness]
    end

    Mobile <--> Server
    Server <--> Bridge
    Bridge --> Router
    Router -->|任务运行中| Running
    Router -->|任务空闲| Handle
    Running --> Claude
    Handle --> Claude
    Handle --> Codex
    Handle --> DSH
    Store --> Reporter
    Handle --> Store
    Running --> Store
    Store --> UI
    Reporter --> Bridge
```

### 4.2 核心原则

**JoyAnywhere 只是一条消息渠道，不是新的执行引擎。**

移动端消息与桌面输入框消息最终必须走同一个 `handleMessage` / `control.steer`。这样路由、权限、分支纪律、上下文恢复、自动验收、会话结果保存等能力都只保留一份，不在 Bridge 内重复实现。

**用户主动选择的项目高于 Agent 路由结果。** Conversation 创建时只要带有 `initialProjectId`，后续消息中的项目名、路由模型判断、恢复逻辑和 backup 调度都无权改变目标项目目录；目录不可用时应排队或报错，不能静默切换。

## 5. 模块划分

建议新增以下模块：

```text
lib/
  joyanywhere/
    constants.js          状态、事件、回执等命名常量
    config.js             配置归一化，不保存 token
    runtime.js            检测/安装全局组件，产生安装进度
    transport.js          与 JoyAnywhere Server 通信
    bridge.js             生命周期、重连、收发、去重
    delivery-queue.js     持久化收件队列、状态迁移和崩溃恢复
    session-mapping.js    产品会话与远程 session 映射
    event-mapper.js       产品阶段事件转移动端事件
test/
  joyanywhere-config.test.js
  joyanywhere-runtime.test.js
  joyanywhere-bridge.test.js
  joyanywhere-delivery-queue.test.js
  joyanywhere-routing.test.js
```

主进程只负责把已有能力作为依赖传给 Bridge：

```javascript
createJoyAnywhereBridge({
  getConfig,
  getConversation,
  findRunningControl,
  handleMessage,
  sendToRenderer,
  reportAudit,
});
```

Bridge 不直接引用 UI，也不直接启动 Claude。

## 6. 与 Hook 包的接口边界

### 6.1 当前可直接落地的方式

当前安装的 `@jd/joyanywhere-hook@0.1.4` 已从包入口公开以下 API：

- `sessionStart`
- `reportMessage`
- `pullMessages`
- `ackMessage`
- `sessionEnd`

线上服务的 `/relay/pending` 当前返回 404，不能使用包中遗留的 `pullMessages` 轮询实现。第一版实际使用 `/ws/daemon/{agentId}` 长连接接收 `deliver` 帧，以 `ping/pong` 保活，并在消息安全落盘后返回 `accepted / duplicate / rejected` ACK。全局包通过安装探测得到绝对路径，再由独立 Node 子进程加载；配置变化时重启子进程，即可重新读取 `~/.joyanywhere/config.json`。

产品启动 Claude 时使用 Claude CLI 已支持的 `--setting-sources ''`，不加载用户、项目和本地 settings，因此不会执行全局安装的 JoyAnywhere Hooks。产品所需的模型、权限、MCP 和附加目录继续通过现有 CLI 参数显式传入；认证、会话文件和 `--resume` 不依赖 settings source，仍使用原有能力。这样无需不存在的环境变量，也不会让 Hook daemon 与产品 Bridge 重复收发。

不建议直接复制或引用以下内部实现：

- `dist/daemon/deliverDaemon.js`
- `dist/daemon/injectors/*`
- `dist/daemon/frameSchema.js`

这些路径不属于稳定公共 API，产品不直接加载或复制其中代码。WebSocket 只实现两个包共同使用的最小帧协议，并通过回归测试监控兼容性；包升级后需重新验证。

当前公共 API 在模块加载时读取一次配置，所以 Bridge 运行在独立 Node 子进程中；配置变化时重启该进程即可热重连。连接检测也由该子进程执行最小 API 探测，不依赖 `joyanywhere verify` 的旧验证脚本。

在不修改移动端和 Hook 包的前提下，正式开发前只需联调确认以下服务端约束：

1. `sessionStart` 是否接受 `agentType: 'msg_agent'`，以及移动端是否能展示该类型。
2. `/ws/daemon/{agentId}` 的投递顺序、ACK 和重复投递行为是否保持兼容。
3. `reportMessage` 支持的事件类型是否足以表达任务进度、待拍板问题和最终结果。

如果移动端只识别现有 `agentType`，首版可使用服务端支持的类型值建立远程会话，但产品界面不展示底层引擎名称。若服务端或移动端拒绝产品创建的远程会话，产品侧无法单方面改变该限制，此时改用第 20 节的京ME机器人通道。

## 7. 会话模型

### 7.1 三种 ID 不应混用

| ID | 含义 | 生命周期 |
| --- | --- | --- |
| `conversationId` | 产品左侧的一条 UI 会话 | 用户删除前长期存在 |
| `remoteSessionId` | JoyAnywhere 中对应的远程会话 | 与产品会话一致，长期存在 |
| `agentSessionId` | Claude/Codex/DSH 的底层 session | 可因引擎、项目、工作区变化而更换 |

推荐映射：

```text
remoteSessionId = "msg-agent:" + conversationId
```

不要把 Claude 的 `sessionId` 直接当作 JoyAnywhere 长期会话 ID。底层 Agent session 会因为切换项目、切换引擎、工作区变化或 rehydrate 而改变，而产品会话仍然是同一条。

### 7.2 Store 扩展

在 Conversation 中增加渠道映射：

```json
{
  "remoteChannels": {
    "joyAnywhere": {
      "sessionId": "msg-agent:c123",
      "agentId": "server-returned-agent-id",
      "status": "connected",
      "lastInboundId": "client-message-id",
      "lastSyncedAt": 0
    }
  }
}
```

`status` 必须使用统一常量，不在业务代码中散落字符串：

```text
DISABLED
MISSING_RUNTIME
MISSING_CONFIG
CONNECTING
CONNECTED
OFFLINE
ERROR
```

### 7.3 远程 session 生命周期

```mermaid
stateDiagram-v2
    [*] --> Disabled
    Disabled --> Connecting: 用户启用
    Connecting --> Connected: sessionStart + 连接成功
    Connecting --> Error: 配置或网络失败
    Connected --> Offline: 断网 / 服务不可达
    Offline --> Connecting: 自动重连
    Error --> Connecting: 用户重试 / 配置修复
    Connected --> Disabled: 用户关闭
    Disabled --> [*]
```

- 应用退出只关闭连接，不删除远程历史。
- 应用重启后用相同 `remoteSessionId` 重连。
- 用户删除产品会话时，才调用 `sessionEnd`。
- 第一版只同步启用后的新事件，不自动上传本地已有历史消息。
- 应用未运行时，移动端消息由服务端保留为 pending；应用恢复连接后再按顺序接收。

### 7.4 用户选定项目与目录锁

产品现有 `conv:create` 会在用户主动选项目时写入 `initialProjectId` 和 `initialWorkspace`。完整集成必须把这两个字段视为不可被 Agent 修改的会话边界，而不是仅作为第一次路由的提示。

建议使用命名枚举表达绑定方式：

```text
PROJECT_BINDING_MODE.AUTO
PROJECT_BINDING_MODE.PINNED
```

规则如下：

1. Conversation 没有 `initialProjectId`：保持 `AUTO`，允许产品路由器选择项目。
2. Conversation 有 `initialProjectId`：设为 `PINNED`，所有消息直接派发到该项目，路由器只能识别任务类型，不能改项目。
3. `initialWorkspace` 为 `MAIN` 或 `BACKUP`：始终使用用户选定的那一侧；忙碌时排队，不能切到另一侧。
4. `initialWorkspace` 为 `AUTO`：第一次实际取得工作目录后，将规范化绝对路径保存为 `pinnedWorkdir`；后续续接、重试和崩溃恢复都复用它。
5. `pinnedWorkdir` 不存在、项目配置失效或目录不可访问：任务进入明确错误或 `RECOVERY_REQUIRED`，不能回退到其他项目、主目录或 backup。
6. 即使移动端消息中写了“去另一个项目处理”，也不能解除绑定；用户必须在桌面端新建/切换到目标项目 Conversation。
7. Conversation 分支继承原会话的项目绑定和 `pinnedWorkdir`。

```mermaid
flowchart TD
    Message[桌面或移动端消息] --> Selected{Conversation 有 initialProjectId?}
    Selected -->|否| Auto[允许路由器选择项目]
    Selected -->|是| Pin[锁定 initialProjectId]
    Pin --> Workdir{已有 pinnedWorkdir?}
    Workdir -->|是| Reuse[只使用该目录]
    Workdir -->|否| Resolve[按 initialWorkspace 获取一次目录并落盘]
    Resolve --> Reuse
    Reuse --> Available{目录可用?}
    Available -->|是| Dispatch[派发任务]
    Available -->|否| Stop[排队或报错，不切换目录]
```

## 8. 移动端消息进入产品

### 8.1 统一入口

新增主进程内部函数：

```javascript
deliverRemoteMessage({
  channel,
  clientMsgId,
  remoteSessionId,
  text,
});
```

它只做四件事：

1. 校验与去重。
2. 找到对应 `conversationId`。
3. 读取 Conversation 的项目绑定；若为 `PINNED`，把 `projectId` 和 `pinnedWorkdir` 作为不可覆盖参数传入后续流程。
4. 判断该会话是否有运行中任务。
5. 选择 steering 或新一轮 `handleMessage`。

Bridge 不解析消息里的项目名，也不允许移动端请求覆盖绑定。项目锁校验必须放在主进程公共入口中，使桌面 IPC、JoyAnywhere、邮件和崩溃恢复共用同一规则，不能只在移动端适配层判断。

### 8.2 任务运行中

```mermaid
sequenceDiagram
    participant M as 移动端
    participant S as JoyAnywhere Server
    participant B as Bridge
    participant R as running/control.steer
    participant C as Claude stdin
    participant T as Store

    M->>S: 发送补充消息
    S->>B: deliver(clientMsgId, sessionId, text)
    B->>B: 持久化 PENDING 并 fsync
    B->>S: ack(accepted)
    B->>B: 状态改为 PROCESSING
    B->>R: steer(text)
    R->>C: 写入 stream-json user message
    R->>T: 追加用户消息和 activeTask 记录
    B->>B: 状态改为 COMPLETED
    C-->>R: 后续执行事件
    R-->>B: 进度/结果事件
    B-->>S: reportMessage
    S-->>M: 展示实时反馈
```

产品已有 `control.steer` 能力，不再新增第二套 Claude 注入逻辑。

如果任务已经进入 `running`，但 `control.steer` 尚未准备好，消息仍保留在持久队列的 `PENDING` 状态；`onSteerReady` 到达后再按顺序发送。不能使用仅存在于内存中的临时队列，否则应用退出会丢失已经 ACK 的消息。

超过等待时间仍不可 steering 时，不直接删除消息：可重试错误进入 `RETRY_WAIT`，确定无法处理的错误才进入 `REJECTED` 并向服务端回报失败。Bridge 不能偷偷启动另一个 Claude 进程。

### 8.3 任务空闲

```mermaid
sequenceDiagram
    participant M as 移动端
    participant S as JoyAnywhere Server
    participant B as Bridge
    participant H as handleMessage
    participant P as Pipeline
    participant T as Store

    M->>S: 发送新指令
    S->>B: deliver(clientMsgId, sessionId, text)
    B->>B: 持久化 PENDING 并 fsync
    B->>S: ack(accepted)
    B->>B: 状态改为 PROCESSING
    B->>H: handleMessage(text, "joyanywhere", convId)
    H->>T: 追加用户消息
    H->>P: 路由并执行
    P-->>H: 阶段事件和结果
    H-->>B: 返回终态
    B->>B: 状态改为 COMPLETED
    H-->>B: 产品事件
    B-->>S: reportMessage
    S-->>M: 展示进度和结果
```

ACK 表示“消息已经写入本地持久队列，即使应用立刻崩溃也能在重启后继续处理”，不表示任务已经执行完成。只有 `PENDING` 记录完成落盘并执行 `fsync` 后才能返回 `accepted`；落盘失败必须返回 `rejected`。任务完成结果通过后续事件上报。

### 8.4 待拍板状态

当产品最后一条 Agent 消息状态为 `needs_input` 时，移动端下一条文本仍进入同一个 Conversation。现有 `handleMessage` 会结合任务状态恢复上下文。

第一版只支持文本回答；移动端结构化选项、附件和复杂表单后续再做。

## 9. 产品事件同步到移动端

### 9.1 事件来源

不应从 Claude 原始 Hook 事件直接拼移动端状态，应使用产品已经整理过的事件：

- `task:start`
- `task:stage`
- `task:done`
- Store 中的用户消息和 Agent 消息
- `needs_input` 的问题列表

这样 Codex、DSH 也能使用同一套移动端能力，而不是只有 Claude 可用。

### 9.2 建议映射

| 产品事件 | JoyAnywhere 展示 | 说明 |
| --- | --- | --- |
| 用户消息入库 | `role=user` | 标记来源为 desktop 或 mobile |
| `routing` / `queued` | 任务进度 | 只发摘要，不刷屏 |
| `preparing` / `dispatching` | 任务进度 | 最多每秒一次 |
| `text` | Assistant 增量文本 | 合并后节流上报 |
| `needs_input` | 待用户回答 | 带问题文本和可选项 |
| `executed` | 最终结果 | 发送完整结果或安全截断后的摘要 |
| `dispatch_error` | 执行失败 | 带可读错误，不带 token/路径隐私 |
| `aborted` | 已停止 | 区分用户停止和执行异常 |

### 9.3 防止重复和刷屏

1. 每条事件带 `eventId` 和 `clientMsgId` 关联信息。
2. 文本增量按 300～500ms 合并。
3. 同一个阶段的重复文案只保留最后一条。
4. 最终结果只上报一次。
5. Bridge 重连后从 Store 恢复“最后已同步事件”，不重放整段历史。

## 10. 去重、排队和失败处理

### 10.1 持久化任务队列

`deliveries.jsonl` 不能只是“这个 ID 见过”的去重日志，它必须是一份可以恢复执行的持久化收件队列。建议使用 append-only JSONL 记录每次状态迁移，写入后调用 `fsync`；启动时按 `clientMsgId` 合并出最后状态，并定期压缩旧记录。

保存位置：

```text
joyanywhere/deliveries.jsonl
```

任务记录至少包含：

```json
{
  "clientMsgId": "mobile-message-id",
  "remoteSessionId": "msg-agent:c123",
  "conversationId": "c123",
  "projectBindingMode": "PINNED",
  "projectId": "msg-agent",
  "workdir": "/Users/example/msg-agent",
  "sequence": 18,
  "text": "继续修复并运行测试",
  "status": "PENDING",
  "dispatchKind": null,
  "requestMessageId": null,
  "taskId": null,
  "agentSessionId": null,
  "attempt": 0,
  "nextRetryAt": null,
  "lastError": null,
  "createdAt": 0,
  "updatedAt": 0
}
```

正文必须保存在受应用数据目录保护的本地文件中，因为只保存消息 ID 无法在服务端已经收到 ACK、但本地进程随后崩溃时恢复任务。日志和 UI 状态中仍不得输出完整正文。

### 10.2 队列状态机

所有状态使用命名常量：

```text
PENDING
PROCESSING
RETRY_WAIT
COMPLETED
RECOVERY_REQUIRED
REJECTED
```

```mermaid
stateDiagram-v2
    [*] --> PENDING: 消息落盘并 fsync
    PENDING --> PROCESSING: 同会话 worker 领取
    PROCESSING --> COMPLETED: steering 已确认或任务到达终态
    PROCESSING --> RETRY_WAIT: 临时网络/引擎错误
    RETRY_WAIT --> PENDING: 到达重试时间
    PROCESSING --> RECOVERY_REQUIRED: 无法判断是否已产生外部副作用
    PENDING --> REJECTED: 永久参数或会话错误
    RECOVERY_REQUIRED --> PENDING: 用户确认安全重放
    RECOVERY_REQUIRED --> REJECTED: 用户放弃
    COMPLETED --> [*]
    REJECTED --> [*]
```

状态含义：

| 状态 | 含义 |
| --- | --- |
| `PENDING` | 已可靠落盘，尚未交给产品执行 |
| `PROCESSING` | worker 已领取，正在 steering 或执行新一轮任务 |
| `RETRY_WAIT` | 临时失败，等待退避后重新进入 `PENDING` |
| `COMPLETED` | 本条输入已被产品确认处理，并保存了终态关联信息 |
| `RECOVERY_REQUIRED` | 崩溃发生在可能产生外部副作用的区间，禁止盲目重放 |
| `REJECTED` | 永久失败或用户明确放弃，不再自动执行 |

### 10.3 ACK 时序

收到服务端 `deliver` 后严格按以下顺序处理：

1. 校验消息、远程 session 和本地 Conversation。
2. 检查 `clientMsgId` 是否已经存在。
3. 以 `PENDING` 写入完整任务记录并执行 `fsync`。
4. 只有第 3 步成功后，才向服务端返回 `ack(accepted)`。
5. 后台 worker 将状态改为 `PROCESSING` 并执行任务。
6. 任务达到可确认终态后写入 `COMPLETED`。

如果第 3 步失败，返回 `ack(rejected, persist-failed)`。如果 ACK 本身丢失、服务端再次投递相同 `clientMsgId`，Bridge 根据本地队列返回 `duplicate`，不会创建第二个任务。

```mermaid
sequenceDiagram
    participant S as JoyAnywhere Server
    participant B as Bridge
    participant Q as Durable Queue
    participant W as Conversation Worker
    participant P as 产品消息管线

    S->>B: deliver(clientMsgId, text)
    B->>Q: append(PENDING) + fsync
    Q-->>B: durable
    B->>S: ack(accepted)
    B->>W: 唤醒对应会话 worker
    W->>Q: append(PROCESSING) + fsync
    W->>P: steer 或 handleMessage
    P-->>W: 已确认处理/任务终态
    W->>Q: append(COMPLETED) + fsync
```

### 10.4 同会话串行

同一 Conversation 的远程消息按 `sequence` 串行处理：前一条未进入 `COMPLETED`、`RECOVERY_REQUIRED` 或 `REJECTED` 前，后一条保持 `PENDING`。不同 Conversation 可以并行，具体工作区并发仍由现有 Scheduler 控制。

Bridge 重启时必须先恢复本地队列，再开始拉取服务端消息，防止恢复任务与新消息乱序。

### 10.5 重启恢复与安全重放

应用启动时对每条未完成记录进行对账：

| 本地队列状态 | 产品 Store 中的证据 | 恢复动作 |
| --- | --- | --- |
| `PENDING` / 到期的 `RETRY_WAIT` | 无要求 | 按原 `sequence` 重新入队 |
| `PROCESSING` | 没有对应用户消息 | 说明崩溃发生在执行前，退回 `PENDING` |
| `PROCESSING` | 有用户消息，但没有 `taskId` / Agent session | 使用同一个 `requestMessageId` 继续派发，不重复追加消息 |
| `PROCESSING` | 有 `activeTask` 和 `agentSessionId` | 使用现有 bootstrap/resume/rehydrate 规则恢复原任务，不新建 Agent session |
| `PROCESSING` | 已有对应终态 Agent 消息 | 补写 `COMPLETED`，不再执行 |
| `PROCESSING` | 无法判断外部写操作是否已完成 | 进入 `RECOVERY_REQUIRED`，等待用户确认 |

恢复前还要校验队列记录中的 `projectId`、`workdir` 与 Conversation 当前项目锁完全一致。任何不一致都进入 `RECOVERY_REQUIRED`，不得用路由器重新选择项目或让 Scheduler 切换到其他目录。

为了完成对账，产品用户消息、`activeTask` 和最终 Agent 消息都应保存同一个 `remoteDeliveryId = clientMsgId`。恢复逻辑先查这个字段，再决定继续、补状态或人工处理，不能仅凭最近一条文本猜测。

重放遵循两条安全规则：

1. **未开始执行的任务可以自动重放。**
2. **已经开始且可能产生外部副作用的任务只能续接原 Agent session；无法续接时不自动从头执行。**

这样既不会永久丢失已经 ACK 的消息，也避免崩溃恢复时重复执行提交、发布、删除等写操作。

### 10.6 完成判定

- 空闲时创建的新任务：`handleMessage` 返回 `executed`、`needs_input`、`dispatch_error` 或 `aborted` 等终态，并且结果已写入 Store 后，队列记录才能进入 `COMPLETED`。
- 运行中 steering：用户消息已写入 Store，且引擎确认接收后进入 `COMPLETED`。如果当前引擎没有输入确认事件，保持 `PROCESSING` 到下一条 Agent 事件或任务终态；崩溃恢复时按 10.5 对账。
- `RETRY_WAIT` 使用有限次指数退避；超过上限进入 `RECOVERY_REQUIRED`，不能无限静默重试。

### 10.7 数据清理

`COMPLETED` 和 `REJECTED` 记录保留最近 7 天或最近 5000 条，用于服务端重复投递去重。`PENDING`、`PROCESSING`、`RETRY_WAIT` 和 `RECOVERY_REQUIRED` 永不因普通清理任务删除。

### 10.8 回执状态

使用命名常量：

| 状态 | 含义 |
| --- | --- |
| `ACCEPTED` | 已进入本地处理流程 |
| `DUPLICATE` | 已处理过，不重复执行 |
| `REJECTED` | 无法处理，附带原因 |

常见拒绝原因：

- 找不到远程 session 对应的产品会话；
- Bridge 已关闭；
- 消息为空或超长；
- steering 等待超时；
- 本地会话已删除。

## 11. 配置与设置界面

### 11.1 配置结构

在 `app/config.js` 增加：

```json
{
  "joyAnywhere": {
    "enabled": false,
    "connectionMode": "websocket",
    "pollIntervalMs": 2000,
    "permissionPolicy": "inherit",
    "reportProgress": true
  }
}
```

Token 不写入 `msg-agent` 的 `config.json`。继续由 `~/.joyanywhere/config.json` 保存，并保持 `0600` 权限；设置页只显示“已配置/未配置”和脱敏后的服务地址。

### 11.2 页面位置

保持现有“顶部四个一级分类”不变，在“通用”左侧二级菜单增加 **JoyAnywhere**：

```text
偏好设置
├─ 通用
│  ├─ 外观
│  ├─ 内置浏览器
│  ├─ 快捷键
│  ├─ 执行
│  ├─ 权限
│  ├─ 通知与监听
│  ├─ JoyAnywhere   ← 新增
│  ├─ 邮件插件
│  └─ 语音插件
├─ 项目
├─ 记忆
└─ 数据
```

设置项：

1. 组件状态：未安装、未配置、已连接、离线、错误。
2. 服务地址：配置完成后只读展示。
3. 启用移动端双向控制开关。
4. 远程权限策略：继承会话权限、仅只读。
5. 上报实时进度开关。
6. “安装组件”“重新检测”操作。

产品启动和打开启用开关时只做检测，不静默安装第三方包。只有用户在设置页确认“安装组件”后，才通过 npm 全局安装 `@jd/joyanywhere-hook@0.1.4` 与 `@jd/joyanywhere-hook-codex@0.2.0`；安装结束后重新检测，再按启用状态启动 Bridge。

### 11.3 安装进度

安装过程复用 Headroom/runtime 的 IPC 进度模式：

```text
检测已安装组件                         0%
安装 @jd/joyanywhere-hook             1%～50%
安装 @jd/joyanywhere-hook-codex      51%～99%
重新检测组件                          99%
完成                                 100%
```

每次进度事件至少包含：

```json
{
  "stage": "installing",
  "step": "正在下载 JoyAnywhere 组件…",
  "percent": 48
}
```

不能只显示无限旋转图标，也不能在安装结束后才一次性提示成功或失败。

## 12. 主进程生命周期

### 12.1 启动

在 `app.whenReady()` 后：

1. 读取 JoyAnywhere 配置。
2. 检测运行时和 token 状态。
3. 恢复 Conversation 与远程 session 映射。
4. 加载持久队列并对账所有 `PENDING`、`PROCESSING`、`RETRY_WAIT` 记录。
5. 先启动每会话 worker，恢复可安全重放或续接的任务。
6. 如果已启用，再启动 Bridge 接收服务端新消息。
7. 连接成功后向 Renderer 推送状态。

必须先恢复本地队列、后连接服务端，避免新消息越过崩溃前的旧消息。

### 12.2 配置变化

`config:set` 收到 `joyAnywhere` 更新时立即应用：

- 从关闭切到开启：检测配置并启动 Bridge；
- 从开启切到关闭：停止拉取/WS，但保留历史映射；
- 服务地址或 token 被外部 CLI 修改：重启 Bridge；
- 权限策略变化：下一条远程消息起生效。

### 12.3 退出

应用退出时：

1. 停止接收新消息。
2. 停止 worker 领取新的 `PENDING` 任务。
3. 等待正在进行的状态迁移和 ACK 写完并 `fsync`。
4. 保留尚未完成的 `PENDING` / `PROCESSING` 记录，供下次启动恢复。
5. 关闭 WebSocket/轮询定时器。
6. 不删除远程会话历史。

## 13. 权限与安全

1. **不复制 token**：产品只读取 Hook 包配置，不把 token 写入日志、Store 或 Renderer。
2. **不绕过会话权限**：移动端消息默认继承 Conversation 的权限模式。
3. **不改变用户选定目录**：存在项目锁时，任何消息渠道、Agent 路由、backup 调度和恢复流程都不能改变 `projectId` 或 `pinnedWorkdir`。
4. **来源可见**：Store 中的用户消息增加 `source: joyanywhere`，桌面 UI 显示移动端标识。
5. **危险操作仍由 Agent 规则约束**：Bridge 不直接执行 shell，也不解释命令。
6. **长度限制**：移动端文本应设置最大长度，超限拒绝。
7. **日志脱敏**：日志只记录消息长度、ID、状态，不记录 token 和完整敏感正文。
8. **远程关闭**：设置页可一键停止 Bridge；停止后所有新投递明确回绝。

## 14. 与现有功能的关系

### 14.1 与邮件桥接

可以复用邮件桥接的生命周期思路：

- 主进程持有控制器；
- `start` / `stop` / `isRunning`；
- 外部消息最终进入 `handleMessage`；
- 配置变更立即启停。

但不能直接复制邮件桥接的同步轮询处理方式。邮件一次只处理一封，而 JoyAnywhere 需要实时 steering、ACK、去重和每会话串行队列。

### 14.2 与运行中补充消息

桌面 UI 与移动端必须共用同一个 steering 辅助函数。建议把 `ipcMain.handle('msg:steer')` 中的核心逻辑抽成主进程内部函数：

```javascript
steerConversation({
  taskId,
  conversationId,
  message,
  source,
  deliveryMode,
});
```

IPC 和 JoyAnywhere Bridge 都调用它，避免两份入库与 activeTask 更新逻辑。

### 14.3 与 Codex、DSH

Bridge 面向产品消息管线，不面向 Claude Hook，因此：

- Claude 运行中使用现有 stream-json steering；
- Codex 使用现有 App Server steering；
- 不支持 steering 的引擎进入本地等待队列或明确拒绝；
- 最终结果和状态同步逻辑完全复用。

## 15. 建议开发顺序

### 阶段一：产品基础接入

1. 增加全局包与配置探测，通过包入口加载公开 API。
2. 用独立 Node 子进程承载 daemon WebSocket Transport，配置变化时重启进程。
3. 产品启动 Claude 时传入 `--setting-sources ''`，隔离全局和项目 Hooks。
4. 增加设置页、安装进度、连接状态、Bridge 生命周期与持久化 session 映射。

### 阶段二：双向消息

1. 抽取通用 `steerConversation`。
2. 在公共消息入口实现 `PROJECT_BINDING_MODE.PINNED` 校验和 `pinnedWorkdir` 锁定。
3. 实现运行中 steering、空闲时 `handleMessage`。
4. 实现持久化状态队列、每会话串行 worker 和落盘后 ACK。
5. 为产品消息、`activeTask`、Agent 结果写入 `remoteDeliveryId`。
6. 同步阶段事件、待拍板问题和最终结果。

### 阶段三：稳定性

1. 增加启动对账、崩溃恢复、安全重放和人工恢复入口。
2. 增加断网重连、退避重试和坏 JSONL 尾部修复。
3. 增加限流、日志脱敏和已完成历史清理。
4. 完成自动化测试和真实移动端验收。

### 预计改动入口

| 文件 | 主要改动 |
| --- | --- |
| `app/main.js` | Bridge 生命周期、统一 steering、项目目录锁和任务事件上报 |
| `app/preload.js` | 状态、安装、启停和进度 IPC |
| `app/config.js` | JoyAnywhere 默认配置与归一化 |
| `app/renderer/src/components/Settings.jsx` | 通用分类下新增 JoyAnywhere 二级菜单 |
| `lib/claude.js` | Bridge 开启时给子进程传 Hosted 环境标记 |
| `lib/store.js` | 保存远程 session 映射、消息来源、项目绑定和 `pinnedWorkdir` |
| `lib/joyanywhere/*` | 新增运行时、Transport、Bridge、持久队列、恢复和事件映射 |

## 16. 测试方案

### 16.1 单元测试

- 配置默认值和旧配置迁移。
- runtime 检测与安装进度解析。
- `remoteSessionId` 映射。
- `clientMsgId` 去重、状态迁移和过期清理。
- `PENDING` 落盘失败时不得返回 accepted。
- JSONL 末尾半条记录损坏时能忽略坏尾并恢复前面的完整状态。
- `PINNED` Conversation 的消息即使包含其他项目名，也只能派发到 `initialProjectId`。
- `MAIN`、`BACKUP` 和首次 `AUTO` 落盘后的 `pinnedWorkdir` 均不会被 Scheduler 改写。
- running、starting、idle、deleted 四种路由分支。
- 产品阶段事件到 JoyAnywhere 事件的映射和节流。
- token、正文、路径的日志脱敏。

### 16.2 集成测试

使用 Fake Transport，不连接真实 JoyAnywhere Server：

1. 模拟移动端发消息。
2. 断言消息进入正确 Conversation。
3. 模拟运行中任务，断言调用 `control.steer`。
4. 模拟空闲任务，断言调用 `handleMessage`。
5. 模拟重复 `clientMsgId`，断言只执行一次。
6. 模拟 ACK 后、worker 执行前崩溃，重启后断言任务继续执行。
7. 模拟 `PROCESSING` 时崩溃，断言按 Store 证据续接原任务而非重复追加消息。
8. 模拟已有终态但队列仍为 `PROCESSING`，断言只补写 `COMPLETED`。
9. 模拟可能已产生外部副作用但无法续接，断言进入 `RECOVERY_REQUIRED` 而非自动重跑。
10. 模拟移动端要求切换到其他项目，断言仍使用原 `projectId` 和 `pinnedWorkdir`。
11. 模拟锁定目录忙碌或不可用，断言排队/报错而不是切换 backup 或其他项目。
12. 模拟断线重连，断言不会重放已完成任务。

### 16.3 人工验收矩阵

| 场景 | 预期结果 |
| --- | --- |
| 桌面发起任务，移动端查看 | 能看到进度和最终结果 |
| 任务运行中移动端补充要求 | 进入同一轮 steering，不新建 Claude 进程 |
| 任务空闲时移动端发新指令 | 在原 Conversation 新增一轮任务 |
| Agent 需要拍板 | 移动端看到问题，回复后原任务继续 |
| 同一消息重复投递 | 只执行一次，第二次返回 duplicate |
| ACK 后立即强杀应用 | 重启后从 `PENDING` 恢复并继续处理 |
| 执行中强杀应用 | 重启后续接原 Agent session，不重复创建用户消息 |
| 写操作执行状态无法判断 | 进入人工恢复，不自动重复执行写操作 |
| 移动端消息提到另一个项目 | 仍在用户主动选择的项目目录执行，不触发跨项目路由 |
| 锁定工作目录繁忙 | 等待该目录，不切换主目录/backup/其他项目 |
| 锁定工作目录不存在 | 明确报错或进入人工恢复，不静默选择新目录 |
| 网络中断后恢复 | 自动重连，不丢已确认消息 |
| 应用重启 | 使用原远程 session，历史不重复上报 |
| 关闭 JoyAnywhere | 新消息被明确拒绝，桌面本地功能不受影响 |
| 切换 Claude/Codex/DSH | 移动端仍看到统一产品状态 |

## 17. 风险与对策

| 风险 | 对策 |
| --- | --- |
| Hook 包升级 | 只依赖包入口当前已公开的五个函数；Transport 单独封装并做版本兼容检查 |
| 全局 Hook 重复上报 | 产品 Claude 子进程使用官方 `--setting-sources ''` 隔离所有 settings Hooks |
| 移动端消息重复执行 | 持久化 `clientMsgId` 去重 |
| ACK 成功后进程崩溃 | ACK 前持久化完整 `PENDING` 任务；重启时恢复队列并重放 |
| `PROCESSING` 重放造成重复写操作 | 用 `remoteDeliveryId` 对账 Store，优先续接原 session；不明确时进入 `RECOVERY_REQUIRED` |
| Agent 或消息文本诱导切换项目 | 主进程以 Conversation 项目锁覆盖路由结果；锁定目录不可用时停止而非回退 |
| 高频阶段事件刷屏 | 合并、节流、同阶段去重 |
| 远程消息获得过高权限 | 默认继承会话权限，设置中提供“仅只读”策略 |
| 全局 npm 环境不可控 | 优先检测现有组件；安装流程显示阶段和进度；失败不影响主产品 |
| Windows 不可用 | 设置页明确显示“不支持”，不静默失败 |

## 18. 最终验收标准

以下条件全部满足，才算“完整双向集成”完成：

1. 移动端发来的消息能稳定进入指定产品 Conversation。
2. 运行中补充消息不启动第二个独立 Agent 进程。
3. 空闲时的新消息能走完整路由、权限、调度和上下文恢复。
4. 移动端能看到产品级进度、待拍板问题和最终结果。
5. 桌面端能看到移动端消息及来源标识。
6. 重复投递、断网重连、应用重启不会造成重复执行。
7. 启停 Bridge 不影响用户终端中的普通 Claude Code Hook。
8. 安装过程有明确进度条和当前阶段。
9. ACK 后任意时点强杀应用，重启后消息不会永久丢失。
10. 崩溃前已开始的写任务不会被无条件从头重放；无法安全续接时进入人工恢复。
11. 用户主动选择项目后，桌面、移动端、自动重试和崩溃恢复都无法把任务切到其他项目目录。
12. 锁定目录繁忙或失效时，系统只允许排队、报错或人工处理，不允许自动选择其他目录。

## 19. 推荐决策

推荐采用“**Hook 包公开 API + 产品应用层 Bridge**”方案，不等待移动端或 Hook 包改造，也不采用“直接复用 Hook daemon 的 SDK 注入”方案。

原因很简单：`msg-agent` 已经具备完整的消息入口、实时 steering、任务状态、会话持久化和多引擎适配。JoyAnywhere 只需要负责可靠传输，执行权仍由产品掌握，改动最清晰，也最不容易出现重复任务和状态分裂。

## 20. JoyAnywhere 不兼容时的移动端替代方案

备选方案是创建京ME机器人，把京ME作为移动端入口。该方案同样不需要修改移动端，但不能只靠桌面应用完成，必须增加一个可被京ME访问的服务端中继：

```mermaid
flowchart LR
  ME[京ME机器人] -->|HTTP 事件回调| Relay[云端中继]
  Relay -->|长轮询或 WebSocket| Desktop[msg-agent]
  Desktop -->|任务状态与结果| Relay
  Relay -->|sendRobotMsg| ME
```

落地要求：

1. 在京ME开放平台创建应用并开启机器人能力，申请消息事件和发送消息权限。
2. 云端中继接收 `chat_message` 回调，在 5 秒内返回 HTTP 200；使用 `eventId` 去重，并校验 Verification Token。配置 Encrypt Key 时还要先解密。
3. 桌面端主动连接中继拉取任务，避免要求用户电脑暴露公网端口。
4. 中继通过 `team_access_token` 调用 `sendRobotMsg`，把待拍板问题、进度和最终结果发送给个人或群聊。
5. AppSecret、Encrypt Key 和发送凭证只保存在服务端，不下发到桌面 Renderer。

该方案的优势是入口完全在京ME，组织内发布、权限和可用范围都有正式流程；代价是必须维护云端中继和京ME应用审批。若 JoyAnywhere 的公开 API 联调通过，优先使用 JoyAnywhere；只有在移动端不接受产品创建的远程会话时，再切换到京ME机器人方案。

参考资料：

- [京ME机器人概述](https://joyspace.jd.com/pages/t0d6wcBBpJXKLesNorQR)
- [机器人消息事件](https://joyspace.jd.com/pages/G5inDyIFVEcJ4BJUowVa)
- [事件订阅流程](https://joyspace.jd.com/pages/XWrW32zwKJBYwwDCcfdW)
- [通过机器人发送消息](https://joyspace.jd.com/pages/DHQgGtDpQbfBrIf5mvmC)
