# 固定签名（个人开发版 / 公开发行版）

macOS 打包统一使用固定的本机自签名证书，不再按版本切换成临时签名。这样覆盖更新后，“下载”“文稿”等目录权限，以及电脑操作需要的辅助功能、屏幕录制授权，都不会因为 cdhash 变化而失效。

- 个人开发版（`dist:owner` / `repack`）：自动查找或创建证书，不需要额外参数。
- 公开版（`dist:mac`）：查找本机已有固定证书；没有则报错并提示先执行 `npm run setup:owner-signing`，不会退回 adhoc 签名。
- 公开发行版（`--release`）：必须显式指定证书 SHA-1，见 `docs/releasing.md` 的「macOS 固定签名」。

首次执行以下任一命令时会自动创建证书、导入登录钥匙串，并限定为代码签名用途：

```bash
npm run setup:owner-signing
npm run dist:owner
npm run repack
```

首次实际签名时，macOS 可能询问是否允许 `codesign` 使用私钥，请选择“始终允许”；这是一次性的钥匙串授权，不是文件夹访问权限。

后续打包会复用同一证书。请勿删除钥匙串中的 `msg-agent Local Development Code Signing`；删除或重建证书后，macOS 可能再次要求目录权限，已授权的辅助功能、屏幕录制也会失效。

如需使用已经存在的本机代码签名证书，可指定证书名称或 SHA-1：

```bash
MSG_AGENT_OWNER_SIGNING_IDENTITY="证书名称或 SHA-1" npm run dist:owner
```

个人开发版使用名称或 SHA-1 都可以；公开发行版只接受 SHA-1 pin，因为同名证书在不同构建机上是不同的证书根，用错会导致用户更新后系统授权全部失效。

该方案解决“更新后授权不丢”，但不替代 Apple Developer ID 签名和公证：对外分发仍需 Developer ID 证书 + hardened runtime + notarize。
