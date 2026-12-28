# 公开版更新与发行设计

## 用户更新链路

1. 公开版每天第一次使用时静默读取 GitHub Releases 的发行版列表，也可在“设置 → 通用 → 版本与更新”手动检查。
2. 请求直接访问公开仓库 `Ezra-Chan/msg-agent` 的 Releases API，不要求用户登录 GitHub，也不读取源码仓库。
3. 只接受 `v主版本.次版本.修订号` 格式的正式发行版，并按当前系统和 CPU 架构选择安装包。
4. 有更新时在顶部 Logo 旁显示“有更新”，点击后显示下载、校验、安装准备进度；下载完成后校验配套的 SHA-256 文件。
5. macOS 在应用退出后替换 `.app`，从 App Translocation 运行时安装到 `/Applications`，失败时恢复旧版本；Windows 校验 NSIS 静默安装结果。安装完成后自动重新打开应用。

发行版必须同时包含安装包和同名校验文件：

- macOS：`msg-agent-<version>-mac-<arch>.zip` 与 `.zip.sha256`
- Windows：`msg-agent-<version>-windows-<arch>.exe` 与 `.exe.sha256`

旧的普通 Git 标签、草稿、预发行版、缺少当前平台安装包或校验文件的发行版不会推送给公开版用户。

## 何时创建发行版

合并代码到 `main` 不自动创建发行版。满足以下任一条件，并完成验收后，由维护者显式发布：

- 新增或调整公开用户可感知的稳定功能：提升次版本号，例如 `1.1.0`。
- 修复影响公开用户的缺陷或安全问题：提升修订号，例如 `1.1.1`；严重问题验证后立即发布。
- 存在不兼容的数据、配置或交互变化：提升主版本号，例如 `2.0.0`，并在发行说明中写明迁移方式。
- 仅内部 owner 能力、文档、测试或尚未验收的改动：不创建正式发行版；需要试用时发布预发行版。

每个正式发行版必须满足：

- `main` 工作区干净，且本地 `HEAD` 与 `origin/main` 一致。
- `package.json` 已更新为本次语义化版本号并提交。
- 自动化测试通过，公开版安装包在对应平台完成启动、登录、更新检查验证。
- 发行说明包含用户可感知变化、重要修复和必要的升级提示。

## 发布操作

当前平台一键完成测试、公开版打包、校验文件生成和上传（发行构建要求固定签名，需先导出证书 SHA-1，见下文）：

```bash
MSG_AGENT_PUBLIC_SIGNING_IDENTITY=<证书 SHA-1> npm run release
```

也可以分步执行：

```bash
npm test
MSG_AGENT_PUBLIC_SIGNING_IDENTITY=<证书 SHA-1> npm run release:build
npm run release:publish
```

发布预发行版：

```bash
npm run release:publish -- --pre
```

使用单独的发行说明文件：

```bash
npm run release:publish -- --notes-file ./release-notes.md
```

发布脚本优先读取 `GITHUB_TOKEN`（或 `GH_TOKEN`），否则读取 git 凭据（`git credential fill`，macOS 为 osxkeychain）中保存的 GitHub 凭据。脚本会拒绝脏工作区、非 `main` 分支、未同步远端或重复版本；创建发行版后上传安装包与校验文件，上传失败会自动删除刚创建的发行版。多平台发布时，先分别执行 `release:build`，把各平台产物及校验文件汇总到 `dist-app/release/`，再执行一次 `release:publish`。公开版更新检查直接匿名访问 GitHub Releases API，因此 `Ezra-Chan/msg-agent` 仓库必须保持公开。

首次包含更新器的版本仍需用户手动安装；从该版本开始，后续正式发行版可以在产品内一键更新。

## macOS 固定签名（公开发行版必须）

公开版安装包也用固定的本机自签名证书签名，不再使用 `codesign --sign -`（adhoc）。原因：辅助功能、屏幕录制这类系统授权绑定的是「bundle identifier + 证书根」，adhoc 签名下实际绑定 cdhash，产品内更新替换 `.app` 后 cdhash 变化，用户的电脑操作授权会全部失效。

发行构建必须显式指定证书 SHA-1，脚本不会自动挑选同名证书，也不会退回 adhoc：

```bash
security find-identity -v -p codesigning "$HOME/Library/Keychains/login.keychain-db"
MSG_AGENT_PUBLIC_SIGNING_IDENTITY=83A60F324BDE1443B6E44FEEA62D62463F5368E1 npm run release:build
```

- 证书名称相同不代表同一张证书：换构建机后用同名证书自动生成的新证书根不同，签出来的包 identifier 一致，用户更新后授权会整体失效且很难排查，所以 pin 的是 SHA-1。
- `MSG_AGENT_PUBLIC_SIGNING_IDENTITY` 只接受 40 位十六进制 SHA-1，填证书名称会直接报错。
- 构建机首次使用可先执行 `npm run setup:owner-signing` 创建证书，命令会打印证书 SHA-1。
- 服务端 CI 需把 `.p12` 导入临时钥匙串，并用 `MSG_AGENT_SIGNING_KEYCHAIN` 指向该钥匙串：

```bash
security create-keychain -p "$KEYCHAIN_PW" build.keychain
security import sign.p12 -k build.keychain -P "$P12_PW" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$KEYCHAIN_PW" build.keychain
security unlock-keychain -p "$KEYCHAIN_PW" build.keychain
MSG_AGENT_SIGNING_KEYCHAIN="$PWD/build.keychain" \
MSG_AGENT_PUBLIC_SIGNING_IDENTITY=83A60F324BDE1443B6E44FEEA62D62463F5368E1 \
npm run release:build
```

- 脚本会先用同一张证书给 `Contents/Resources` 下的原生 helper（含 `computer-use-helper`）按稳定 identifier 单独签名，再整体签名 `.app`；helper 不在 `--deep` 的覆盖范围内。
- 该证书只解决「更新后授权不丢」，不等于 Apple 公证：对外分发仍需 Developer ID 证书 + hardened runtime + notarize，否则用户首次打开会被 Gatekeeper 拦截。

