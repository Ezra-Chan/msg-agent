#!/bin/bash
# 把项目里的 .joycode/{rules,skills} 同步到 .claude/ 下
# 让 subAgent(claude) 能用上项目自带的规则和技能。
# 策略：只同步 rules 和 skills；只增不删(保留 .claude 里手动添加的内容)；
#       跳过密钥/mcp/modes/memory 等不该进 .claude 的东西。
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
  DST="$PROJ/.claude/$sub"
  if [ -d "$SRC" ]; then
    mkdir -p "$DST"
    # -a 保持属性, 不加 --delete(只增不删), 排除系统与密钥文件
    rsync -a \
      --exclude='.DS_Store' \
      --exclude='apikey.json' \
      --exclude='*.key' \
      "$SRC/" "$DST/"
    cnt=$(find "$DST" -maxdepth 1 -mindepth 1 2>/dev/null | wc -l | tr -d ' ')
    SYNCED="$SYNCED $sub($cnt)"
  fi
done

if [ -n "$SYNCED" ]; then
  echo "OK: .joycode →.claude 同步完成 -$SYNCED"
else
  echo "SKIP: $PROJ/.joycode 下无 rules/skills"
fi
