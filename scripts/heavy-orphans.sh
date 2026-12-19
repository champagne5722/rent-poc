#!/usr/bin/env bash
# 列出開發用的殘留行程（唯讀，只列不收）。用法：scripts/heavy-orphans.sh（#1006）
# 比對：next dev、next start、next build、vitest、playwright、無頭瀏覽器、PGlite socket。
# 輸出欄位：pid、ppid、常駐記憶體 MB、已執行時間、是否孤兒（ppid 為 1）、命令。
# 要收掉時，由人確認是自己啟動的之後，再自己結束它。這支指令本身不動任何行程。
set -u
PATTERN=${HEAVY_ORPHAN_PATTERN:-'next (dev|start|build)|next-server|vitest|playwright|chrome-headless-shell|headless_shell|pg-socket-server'}
self=$$
rows=$(ps -axo pid=,ppid=,rss=,etime=,command= 2>/dev/null | awk -v self="$self" -v pat="$PATTERN" '
  $1 != self && $0 ~ pat && $0 !~ /heavy-orphans/ && $0 !~ /awk -v self/ {
    cmd = ""; for (i = 5; i <= NF; i++) cmd = cmd " " $i
    printf "%s %s %d %s %s %s\n", $1, $2, $3 / 1024, $4, ($2 == 1 ? "孤兒" : "-"), substr(cmd, 2, 100)
  }')
if [ -z "$rows" ]; then echo "沒有符合的殘留行程"; exit 0; fi
echo "pid ppid MB 已執行 孤兒 命令"
echo "$rows"
