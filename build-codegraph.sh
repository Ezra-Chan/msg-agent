#!/bin/bash
# 批量给常用项目建 codegraph 索引，串行执行，记录成败与耗时
LOG=/Users/chenxin559/msg-agent/logs/codegraph-build.log
> "$LOG"

paths=(
  "/Users/chenxin559/Downloads/jd/bf/commision-bifang"
  "/Users/chenxin559/Downloads/jd/bf/diy-installation-bifang"
  "/Users/chenxin559/Downloads/jd/bf/fs-expandCustomer-bf"
  "/Users/chenxin559/Downloads/jd/bf/fs-salesTarget-bf"
  "/Users/chenxin559/Downloads/jd/bf/fs-storeTasks-bf"
  "/Users/chenxin559/Downloads/jd/xlt/xlt-web"
  "/Users/chenxin559/Downloads/jd/gxt-web"
  "/Users/chenxin559/Downloads/jd/op-web"
  "/Users/chenxin559/Downloads/jd/fs-comfortHome-web"
  "/Users/chenxin559/Downloads/jd/youfang/youfang-web"
  "/Users/chenxin559/Downloads/jd/youfang/reconciliation-web"
  "/Users/chenxin559/Downloads/jd/youfang/finance-web"
  "/Users/chenxin559/Downloads/jd/youfang/orsa-web"
  "/Users/chenxin559/Downloads/jd/x5-dispatch-order"
  "/Users/chenxin559/Downloads/jd/fs-xzlt-web"
  "/Users/chenxin559/Downloads/jd/i18n-front-helper"
  "/Users/chenxin559/Downloads/jd/i18n-preview"
  "/Users/chenxin559/Downloads/jd/front-utils"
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
