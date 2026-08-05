#!/bin/bash
# 把项目里的 .joycode/{rules,skills} 复制到 .claude/，软链接到 .codex/ 下
# 让不同引擎都能自动加载项目自带的规则和技能。
# 策略：只同步 rules 和 skills；只增不删(保留目标目录里手动添加的内容)；
#       跳过密钥/mcp/modes/memory 等不该同步的东西。
# 用法: sync-joycode.sh <项目路径>
set -e
PROJ="$1"
if [ -z "$PROJ" ]; then echo "用法: sync-joycode.sh <项目路径>"; exit 1; fi
if [ ! -d "$PROJ/.joycode" ]; then
  echo "SKIP: $PROJ 无 .joycode 目录"
  exit 0
fi

SYNCED=""
for sub in rules skills; do
  SRC="$PROJ/.joycode/$sub"
  if [ -d "$SRC" ]; then
    CLAUDE_DST="$PROJ/.claude/$sub"
    mkdir -p "$CLAUDE_DST"
    # -a 保持属性, 不加 --delete(只增不删), 排除系统与密钥文件
    rsync -a \
      --exclude='.DS_Store' \
      --exclude='apikey.json' \
      --exclude='*.key' \
      "$SRC/" "$CLAUDE_DST/"

    mkdir -p "$PROJ/.codex"
    CODEX_DST="$PROJ/.codex/$sub"
    if [ ! -e "$CODEX_DST" ] || [ -L "$CODEX_DST" ]; then
      ln -sfn "../.joycode/$sub" "$CODEX_DST"
    fi

    cnt=$(find "$CLAUDE_DST" -maxdepth 1 -mindepth 1 2>/dev/null | wc -l | tr -d ' ')
    SYNCED="$SYNCED $sub($cnt)"
  fi
done

if [ -n "$SYNCED" ]; then
  echo "OK: .joycode → .claude 复制、.codex 软链接完成 -$SYNCED"
else
  echo "SKIP: $PROJ/.joycode 下无 rules/skills"
fi
