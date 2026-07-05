# msg-agent — 消息驱动的多项目自动化 Agent

把你收到的消息丢进来，AI 自动判断该去哪个项目、干什么活，拉起 subAgent（`claude -p`）在对应目录完成任务，结果归档成 HTML 并发桌面通知。

## 核心链路

```
消息(手动/inbox投递)
   ↓
AI 路由(router)          判断项目 + 任务类型 + 是否写操作 + 分支/关联/新建应用
   ↓
调度器(scheduler)        并发控制 + 工作区目录锁 + 同项目忙时分流到 backup 副本
   ↓
执行前准备(dispatcher)   按需切分支 → codegraph sync → .joycode 同步到 .claude
   ↓
subAgent 执行            claude -p，只读用 default+只读白名单，写用 acceptEdits
   ↓
结果归档(results)        存成可在浏览器打开的 HTML
   ↓
结果回传(notify)         桌面通知，点击打开归档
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

## 目录结构

```
agent.js            CLI 入口(单条消息)
watch.js            inbox 文件夹监听(自动接入 + 并发调度)
projects.json       项目注册表(路由的唯一依据) —— 见下方"数据结构"
build-codegraph.sh  批量给常用项目建 codegraph 索引
sync-joycode.sh     把项目 .joycode/{rules,skills} 同步到 .claude/
lib/
  router.js         AI 路由：读注册表+消息，结构化输出路由决策
  scheduler.js      并发调度器：并发上限 + 工作区目录锁 + backup 分流
  dispatcher.js     执行前准备(切分支/sync/joycode) + 拉起 subAgent + 总超时兜底
  claude.js         claude -p headless 调用封装(权限模式/工具白名单/超时)
  pipeline.js       核心流程 processMessage()，CLI 和 watch 共用
  results.js        结果落盘成 HTML(内置 Markdown 渲染)
  notify.js         桌面通知(terminal-notifier，回退 osascript)
  logger.js         审计日志(logs/audit-YYYY-MM-DD.jsonl)
inbox/              投递箱：丢 .txt/.md/.message 文件即触发
inbox/processed/    处理后归档(带时间戳+状态+原名)
outputs/            每次任务结果的 HTML
logs/               审计日志 + watch 运行日志
```

## 安全设计

- **默认 dry-run**：不加 `--execute` 只路由不执行
- **权限分级**：只读任务用 `default` 模式 + 只读工具白名单(含 codegraph MCP)；写任务用 `acceptEdits`，禁危险 Bash(rm/push/reset/checkout)
- **写操作确认**：CLI 交互确认；watch 无人值守默认跳过写操作交人工(除非 `--allow-write`)
- **切分支护栏**：仅 front-utils 这类分支即插件的库才切；有未提交改动就中止，绝不硬切/stash
- **总超时兜底**：dispatch 12 分钟硬超时，防任何一步 hang 卡死工作区锁
- **低置信度停止**：路由置信度 <0.5 不执行
- **全局忽略**：`.claude/` 和 `.codegraph/` 已加进 ~/.gitignore_global，不污染仓库

## projects.json 数据结构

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
  "backupWorkspaces": {        // 主项目的第二副本，供 backup 分流(免切分支并行)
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

## 已知限制

- **front-utils 分支即插件**：切分支后 codegraph 需重新 sync(dispatcher 已自动处理)；索引只反映当前分支的文件
- **消息接入**：目前靠 inbox 文件投递。真正接咚咚需额外做浏览器自动化桥接(未实现)
- **codegraph 索引**：是纯文件快照(无分支维度)，dispatcher 每次执行前自动 sync 对齐
