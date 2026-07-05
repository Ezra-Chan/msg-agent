#!/bin/bash
# Stop hook: 检测 app/、lib/、projects.json 是否有改动晚于上次打包的 .app。
# 有则提示用户运行 npm run repack。只提示不自动打包。
# 从 Claude Code 的 Stop hook 调用，工作目录为项目根。
set -e
APP="dist-app/mac-arm64/msg-agent.app"
BIN="$APP/Contents/MacOS/msg-agent"

# 还没打包过 → 不提示(尚无基线)
[ -f "$BIN" ] || exit 0

BUILD_TS=$(stat -f %m "$BIN" 2>/dev/null || echo 0)
# app/lib/projects.json 里最新的源码修改时间
NEWEST=$(find app lib projects.json -type f \
  \( -name '*.js' -o -name '*.html' -o -name '*.css' -o -name '*.json' -o -name '*.sh' \) \
  -not -path '*/node_modules/*' 2>/dev/null \
  -exec stat -f %m {} \; | sort -rn | head -1)
NEWEST=${NEWEST:-0}

if [ "$NEWEST" -gt "$BUILD_TS" ]; then
  echo '{"systemMessage":"📦 app/ 或 lib/ 有改动尚未打包到桌面应用。运行 npm run repack 重新打包并重装到 /Applications。"}'
fi
exit 0
