---
name: project-discovery
description: 用户首次使用 msg-agent 且没有项目时，引导用户提供项目父目录，扫描并生成待导入项目列表。
---

# 项目发现

1. 询问用户项目集中存放的父目录，不要猜测路径。
2. 执行 `node scripts/discover-projects.js "<父目录>"`。
3. 向用户展示识别出的项目名称和绝对路径，确认后再导入。
4. 没有结果时，提示支持的标记文件：`.git`、`package.json`、`pom.xml`、Gradle、Go、Cargo、Python 工程文件。
5. 不扫描 `node_modules`、`vendor`、`target`、`dist`、`build` 等产物目录。
