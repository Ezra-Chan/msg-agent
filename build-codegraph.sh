#!/bin/bash
# 批量给常用项目建 codegraph 索引，串行执行，记录成败与耗时
LOG=~/msg-agent/logs/codegraph-build.log
> "$LOG"

paths=(
  "~/Downloads/bf/commision-bifang"
  "~/Downloads/bf/diy-installation-bifang"
  "~/Downloads/bf/fs-expandCustomer-bf"
  "~/Downloads/bf/fs-salesTarget-bf"
  "~/Downloads/bf/fs-storeTasks-bf"
  "~/Downloads/xlt/xlt-web"
  "~/Downloads/gxt-web"
  "~/Downloads/op-web"
  "~/Downloads/fs-comfortHome-web"
  "~/Downloads/youfang/youfang-web"
  "~/Downloads/youfang/reconciliation-web"
  "~/Downloads/youfang/finance-web"
  "~/Downloads/youfang/orsa-web"
  "~/Downloads/x5-dispatch-order"
  "~/Downloads/fs-xzlt-web"
  "~/Downloads/i18n-front-helper"
  "~/Downloads/i18n-preview"
  "~/Downloads/front-utils"
)

total=${#paths[@]}
i=0
for p in "${paths[@]}"; do
  i=$((i+1))
  name=$(basename "$p")
  start=$(date +%s)
  if [ ! -d "$p" ]; then
    echo "[$i/$total] SKIP $name (目录不存在)" | tee -a "$LOG"
    continue
  fi
  echo "[$i/$total] START $name ..." | tee -a "$LOG"
  if codegraph init "$p" >/dev/null 2>&1 && codegraph index "$p" --quiet >/dev/null 2>&1; then
    end=$(date +%s)
    stats=$(codegraph status "$p" 2>/dev/null | grep -E "file |function " | tr '\n' ' ')
    echo "[$i/$total] OK   $name ($(($end-$start))s) $stats" | tee -a "$LOG"
  else
    echo "[$i/$total] FAIL $name" | tee -a "$LOG"
  fi
done
echo "=== 全部完成 ===" | tee -a "$LOG"
