# 个人开发版固定签名

macOS 个人开发版使用固定的本机自签名证书，减少覆盖更新后重新申请“下载”“文稿”等目录权限的情况。公开版仍使用原有临时签名，不受影响。

首次执行以下任一命令时会自动创建证书、导入登录钥匙串，并限定为代码签名用途：

```bash
npm run setup:owner-signing
npm run dist:owner
npm run repack
```

首次实际签名时，macOS 可能询问是否允许 `codesign` 使用私钥，请选择“始终允许”；这是一次性的钥匙串授权，不是文件夹访问权限。

后续打包会复用同一证书。请勿删除钥匙串中的 `msg-agent Local Development Code Signing`；删除或重建证书后，macOS 可能再次要求目录权限。

如需使用已经存在的本机代码签名证书，可指定证书名称或 SHA-1：

```bash
MSG_AGENT_OWNER_SIGNING_IDENTITY="证书名称或 SHA-1" npm run dist:owner
```

该方案只用于本机个人开发版，不用于公开发布，也不替代 Apple Developer ID 签名和公证。
