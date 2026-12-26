#!/usr/bin/env bash
# 列出開發用的殘留行程（唯讀，只列不收）。用法：scripts/heavy-orphans.sh（#1006）
# 比對：next dev、next start、next build、vitest、playwright、無頭瀏覽器、PGlite socket。
# 輸出欄位：pid、ppid、常駐記憶體 MB、已執行時間、是否孤兒（ppid 為 1）、比對到的樣式、工作目錄、程式名稱。
# 工作目錄用來判斷是哪個對話或工作樹啟動的；讀不到時印 -。
# 不印啟動參數：macOS 上啟動參數後面可能接著環境變數，金鑰會留在對話紀錄裡（#1646）。
#   所以用 pgrep -f 比對並只取編號，再用 ps 讀不含啟動參數的欄位。
# 要收掉時，由人確認是自己啟動的之後，再自己結束它。這支指令本身不動任何行程。
set -u
kinds=('next (dev|start|build)' next-server vitest playwright 'chrome-headless-shell|headless_shell' pg-socket-server)
[ -n "${HEAVY_ORPHAN_PATTERN:-}" ] && kinds=("$HEAVY_ORPHAN_PATTERN")
rows=""
seen=" $$ "
for kind in "${kinds[@]}"; do
  for pid in $(pgrep -f -- "$kind" 2>/dev/null); do
    case "$seen" in *" $pid "*) continue ;; esac
    seen="$seen$pid "
    # 比對之後才結束的行程，ps 沒有輸出，略過
    dir=$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)
    row=$(ps -o pid=,ppid=,rss=,etime=,comm= -p "$pid" 2>/dev/null | KIND="$kind" DIR="${dir:--}" awk '{
      comm = $5; for (i = 6; i <= NF; i++) comm = comm " " $i
      sub(/.*\//, "", comm)
      printf "%s %s %d %s %s %s %s %s\n", $1, $2, $3 / 1024, $4, ($2 == 1 ? "孤兒" : "-"), ENVIRON["KIND"], ENVIRON["DIR"], comm
    }')
    [ -n "$row" ] && rows="$rows$row"$'\n'
  done
done
if [ -z "$rows" ]; then echo "沒有符合的殘留行程"; exit 0; fi
echo "pid ppid MB 已執行 孤兒 比對到 工作目錄 程式"
printf '%s' "$rows"
