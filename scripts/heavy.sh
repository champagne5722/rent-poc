#!/usr/bin/env bash
# 用法：scripts/heavy.sh <標籤> <命令...>
# 整台機器的「記憶體預算」排程。vitest、eslint、tsc、next dev、next build 與冒煙腳本都必須經過它。
# package.json 的 test、lint、typecheck、verify、build 已經包好，直接用 npm run 即可。
#
# 為什麼：開發機只有 16 GB。2026-11-09 多個測試同時執行，把記憶體用完，整台機器停止回應。
# 做法參考 Bazel 的 --local_resources 與 make jobserver：每個命令有成本（GB），總和不超過預算才放行。
#
# 成本（GB，MIL-163 之後的實測加餘裕）：
#   完整 vitest（沒有指定路徑）、verify.sh   4   實測尖峰 3.0 GB（2 個 worker）
#   指定路徑的 vitest                        3   PGlite 測試檔每檔 1.1 到 1.5 GB，2 個 worker
#   eslint                                   3   實測 2.5 GB
#   next dev、next build、冒煙腳本           3   沒實測，保守估
#   E2E（npm run e2e、e2e:visual）           9   2026-12-19 實測 dev server 7.7 GB 加瀏覽器 1.4 GB（#1006）。超過預算時獨佔排程。成本寫在 package.json 的 HEAVY_COST
#   tsc                                      1   實測 0.9 GB
#   其他                                     3
# 預算預設 8 GB。命令的成本由命令字串判斷，也能用 HEAVY_COST=<整數> 覆寫。
# Docker 虛擬機在執行時常駐約 5 GB（2026-12-19 實測 5,041 MB），所以它在跑時，可用預算扣掉這個數字（#1007）。
# 預算 8 GB 時只剩 3 GB，重命令一次只能跑一個。命令的成本超過可用預算時，成本降到可用預算。
#
# 行為：
# - CI=true 時直接執行命令，不排隊。
# - 命令已經在排程內執行時（環境變數 HEAVY_HELD 指向還活著的排程行程），內層直接執行，不再排隊也不重複計成本。
# - 預算不夠就等，每 30 秒印一行。等超過 8 分鐘回傳 75。不要繞過排程；回傳 75 兩次就不再重試，推送後由 CI 驗（規則在 docs/agents/implementing.md）。
# - 放行前，系統空閒記憶體低於 35% 就再等，最多 2 分鐘。仍低於 25% 回傳 76，停下來回報。
#   這項檢查只在有 memory_pressure 指令的 macOS 上進行。
# - 放行前，資料磁碟的可用空間低於 10 GB 就等，最多 2 分鐘，仍不足回傳 77，停下來回報（#1007）。
#   2026-12-19 磁碟剩 3.5 GB 時 swap 無法再長，系統強制結束程式（#940）。CI 不檢查。
# - 執行中每 5 秒監看一次（#1006）：行程群組的常駐記憶體超過「成本加餘裕 2 GB」，回傳 78；
#   系統空閒記憶體低於 10%，回傳 79。兩種都把整個群組收掉。
# - 標籤含 e2e 的命令，同一個標籤與目錄連續失敗 2 次後，第三次拒絕執行，回傳 80。要回報，不要重跑。
#   成功一次歸零，超過 1 小時也歸零。HEAVY_RESET_FAILS=1 手動歸零。
# - 命令執行期間用 caffeinate 綁住排程行程，避免睡眠。
# - 命令在自己的行程群組執行。結束、被中斷或超過逾時（預設 1500 秒）時，整個群組一起收掉，
#   不留殘留的子行程（例如沒關的 dev server）。逾時回傳 124。
# - 持有者的行程不在了，它佔的名額自動失效。
#
# 環境變數：
#   HEAVY_DIR            名額目錄。預設 ${XDG_STATE_HOME:-$HOME/.local/state}/rent-poc/heavy，所有 worktree 共用。
#   HEAVY_BUDGET         預算（GB），預設 8
#   HEAVY_COST           覆寫這次命令的成本
#   HEAVY_TIMEOUT        命令逾時（秒），預設 1500
#   HEAVY_QUEUE_TIMEOUT  排隊上限（秒），預設 480
#   HEAVY_POLL           排隊時的輪詢間隔（秒），預設 5
#   HEAVY_FREE_WAIT      空閒記憶體百分比低於這個值就再等，預設 35
#   HEAVY_FREE_MIN       空閒記憶體百分比低於這個值就拒絕執行，預設 25
#   HEAVY_DISK_MIN_GB    資料磁碟可用空間低於這個值（GB）就等，預設 10
#   HEAVY_DISK_WAIT_SEC  磁碟空間不足時最多等幾秒，預設 120
#   HEAVY_DISK_PATH      量哪個路徑所在的磁碟，預設 $HOME（macOS 的資料磁碟）
#   HEAVY_DOCKER_GB      Docker 虛擬機執行時從預算扣掉的 GB，預設 5
#   HEAVY_MARGIN_MB      常駐記憶體上限 = 成本 x 1024 加這個值（MB），預設 2048
#   HEAVY_MONITOR_SEC    監看間隔（秒），預設 5
#   HEAVY_FREE_KILL      執行中系統空閒記憶體百分比低於這個值就收掉，預設 10
#   HEAVY_MAX_FAILS      e2e 標籤連續失敗幾次後拒絕，預設 2
#   HEAVY_RESET_FAILS=1  清掉這個 e2e 標籤的失敗計數
#   HEAVY_PRINT_COST=1   只印出成本就結束（測試用）
#   HEAVY_NO_MONITOR=1   測試用：關閉執行中監看
#   HEAVY_FREE_PCT_FILE  測試用：從這個檔案讀系統空閒記憶體百分比
#   HEAVY_DOCKER_RUNNING 測試用：1 或 0，略過偵測 Docker
#   HEAVY_DISK_FREE_GB   測試用：直接指定可用磁碟（GB），略過 df
#   HEAVY_DISK_FREE_FILE 測試用：從這個檔案每次讀可用磁碟（GB）
set -u

if [ $# -lt 2 ]; then echo "用法：heavy.sh <標籤> <命令...>" >&2; exit 64; fi
label=$1; shift
cmd="$*"

BUDGET=${HEAVY_BUDGET:-8}
TIMEOUT=${HEAVY_TIMEOUT:-1500}
QUEUE_TIMEOUT=${HEAVY_QUEUE_TIMEOUT:-480}
POLL=${HEAVY_POLL:-5}
FREE_WAIT=${HEAVY_FREE_WAIT:-35}
FREE_MIN=${HEAVY_FREE_MIN:-25}
MARGIN_MB=${HEAVY_MARGIN_MB:-2048}
MONITOR_SEC=${HEAVY_MONITOR_SEC:-5}
FREE_KILL=${HEAVY_FREE_KILL:-10}
MAX_FAILS=${HEAVY_MAX_FAILS:-2}
DISK_MIN=${HEAVY_DISK_MIN_GB:-10}
DISK_WAIT=${HEAVY_DISK_WAIT_SEC:-120}
DISK_PATH=${HEAVY_DISK_PATH:-$HOME}
DOCKER_GB=${HEAVY_DOCKER_GB:-5}
DIR=${HEAVY_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/rent-poc/heavy}
SLOTS=$DIR/slots
MUTEX=$DIR/mutex

cost=${HEAVY_COST:-}
if [ -z "$cost" ]; then
  has_path=0
  if printf '%s\n' "$cmd" | grep -qE '(^| )(src/|[^ ]+\.test\.ts)'; then has_path=1; fi
  case "$cmd" in
    *verify.sh*|*measure-full-run*|*"npm run verify"*) cost=4 ;;
    *vitest*|*"npm test"*|*"npm run test"*) if [ $has_path -eq 1 ]; then cost=3; else cost=4; fi ;;
    *eslint*|*"npm run lint"*) cost=3 ;;
    *"next dev"*|*"next build"*|*"npm run build"*|*smoke*) cost=3 ;;
    *tsc*|*"npm run typecheck"*) cost=1 ;;
    *run-e2e*|*"npm run e2e"*) cost=9 ;;
    *) cost=3 ;;
  esac
fi

docker_running() {  # Docker 虛擬機是否在跑
  case "${HEAVY_DOCKER_RUNNING:-}" in 1) return 0 ;; 0) return 1 ;; esac
  pgrep -f 'com\.docker\.(virtualization|backend)|Docker\.app/Contents/MacOS' >/dev/null 2>&1
}
eff_budget() {  # 可用預算：Docker 在跑時扣掉它的常駐記憶體，至少留 1 GB
  local b=$BUDGET
  if docker_running; then b=$((BUDGET - DOCKER_GB)); fi
  [ "$b" -lt 1 ] && b=1
  echo "$b"
}
cap_cost() {  # 成本不超過可用預算，否則永遠排不到
  local eb; eb=$(eff_budget)
  if [ "$cost" -gt "$eb" ]; then echo "$eb"; else echo "$cost"; fi
}

if [ "${HEAVY_PRINT_COST:-}" = "1" ]; then cap_cost; exit 0; fi

# 放行 1：CI
if [ "${CI:-}" = "true" ]; then exec "$@"; fi
# 放行 2：已在排程內
if [ -n "${HEAVY_HELD:-}" ] && kill -0 "$HEAVY_HELD" 2>/dev/null; then exec "$@"; fi

free_pct() {
  command -v memory_pressure >/dev/null 2>&1 || return 0
  memory_pressure 2>/dev/null | awk -F': ' '/free percentage/ {gsub("%","",$2); print $2}'
}

mkdir -p "$SLOTS"

# e2e 標籤的失敗計數（#1006）：鍵是標籤加目前目錄。
FAILS_DIR=$DIR/fails
fail_key=$(printf '%s' "$label $(pwd)" | cksum | awk '{print $1}')
fail_file=$FAILS_DIR/$fail_key
is_e2e=0; case "$label" in *e2e*) is_e2e=1 ;; esac
if [ "$is_e2e" -eq 1 ]; then
  mkdir -p "$FAILS_DIR"
  [ "${HEAVY_RESET_FAILS:-}" = "1" ] && rm -f "$fail_file"
  # 超過 1 小時的計數失效
  find "$FAILS_DIR" -type f -mmin +60 -delete 2>/dev/null
  fails=$(cat "$fail_file" 2>/dev/null || echo 0)
  if [ "${fails:-0}" -ge "$MAX_FAILS" ]; then
    echo "heavy.sh：「$label」在這個目錄已連續失敗 ${fails} 次，不再執行。停下來回報失敗原因，不要重跑。查明並修好後，用 HEAVY_RESET_FAILS=1 歸零。" >&2
    exit 80
  fi
fi

lock() {
  local n=0
  while ! mkdir "$MUTEX" 2>/dev/null; do
    # mutex 只在加總時短暫持有。超過 20 秒視為殘留。
    n=$((n + 1)); if [ $n -gt 100 ]; then rmdir "$MUTEX" 2>/dev/null; n=0; fi
    sleep 0.2
  done
}
unlock() { rmdir "$MUTEX" 2>/dev/null; }

used() {  # 清掉失效的名額，印出目前佔用的總成本
  local total=0 f pid c
  for f in "$SLOTS"/*; do
    [ -f "$f" ] || continue
    pid=${f##*/}
    if kill -0 "$pid" 2>/dev/null; then
      c=$(awk 'NR==1 {print $1}' "$f" 2>/dev/null)
      total=$((total + ${c:-0}))
    else
      rm -f "$f"
    fi
  done
  echo "$total"
}

holders() { cat "$SLOTS"/* 2>/dev/null | awk '{print $2"("$1")"}' | tr '\n' ' '; }

disk_free_gb() {  # 資料磁碟的可用空間（GB，整數）。量不到時印空字串
  if [ -n "${HEAVY_DISK_FREE_FILE:-}" ]; then cat "$HEAVY_DISK_FREE_FILE" 2>/dev/null; return 0; fi
  if [ -n "${HEAVY_DISK_FREE_GB:-}" ]; then echo "$HEAVY_DISK_FREE_GB"; return 0; fi
  df -k "$DISK_PATH" 2>/dev/null | awk 'NR==2 {printf "%d", $4 / 1048576}'
}

waited=0
next_report=0
while true; do
  c=$(cap_cost); eb=$(eff_budget)
  lock; u=$(used)
  if [ $((u + c)) -le "$eb" ]; then
    echo "$c $label $(date '+%H:%M:%S') $(pwd)" > "$SLOTS/$$"; unlock; break
  fi
  unlock
  if [ "$waited" -ge "$next_report" ]; then
    echo "heavy.sh：「$label」要 ${c} GB，已用 ${u}/${eb} GB，已等 ${waited} 秒。佔用者：$(holders)" >&2
    next_report=$((next_report + 30))
  fi
  sleep "$POLL"; waited=$((waited + POLL))
  if [ "$waited" -ge "$QUEUE_TIMEOUT" ]; then
    echo "heavy.sh：等了 ${waited} 秒仍沒有預算。不要繞過排程；回傳 75 兩次就不再重試，推送後由 CI 驗，並在回報寫明（docs/agents/implementing.md）。" >&2
    exit 75
  fi
done

child=""
caf=""
cleanup() {
  [ -n "$child" ] && kill -TERM -- -"$child" 2>/dev/null
  [ -n "$caf" ] && kill "$caf" 2>/dev/null
  rm -f "$SLOTS/$$"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# 系統空閒記憶體太低時再等一下，最多 2 分鐘。
i=0
while [ $i -lt 24 ]; do
  f=$(free_pct); [ -z "$f" ] && break
  [ "$f" -ge "$FREE_WAIT" ] && break
  [ $i -eq 0 ] && echo "heavy.sh：系統空閒記憶體 ${f}%，等它回到 ${FREE_WAIT}%" >&2
  sleep 5; i=$((i + 1))
done
f=$(free_pct)
if [ -n "$f" ] && [ "$f" -lt "$FREE_MIN" ]; then
  echo "heavy.sh：系統空閒記憶體只有 ${f}%，不執行「$label」。把這則訊息回報給交代工作的人。" >&2
  exit 76
fi

# 資料磁碟可用空間太低時等一下，等不到就拒絕（#1007）。量不到數字時不擋。
i=0; df_gb=$(disk_free_gb)
while [ -n "$df_gb" ] && [ "$df_gb" -lt "$DISK_MIN" ] && [ $((i * 2)) -lt "$DISK_WAIT" ]; do
  [ $i -eq 0 ] && echo "heavy.sh：資料磁碟可用 ${df_gb} GB，低於 ${DISK_MIN} GB，最多等 ${DISK_WAIT} 秒" >&2
  sleep 2; i=$((i + 1)); df_gb=$(disk_free_gb)
done
if [ -n "$df_gb" ] && [ "$df_gb" -lt "$DISK_MIN" ]; then
  echo "heavy.sh：資料磁碟可用只有 ${df_gb} GB（門檻 ${DISK_MIN} GB），不執行「$label」。磁碟滿了系統會強制結束程式。先清掉已合併的 worktree、Docker 建置快取與暫存，或改由 CI 跑。把這則訊息回報給交代工作的人。" >&2
  exit 77
fi

# 用 setsid 讓命令成為新行程群組的組長（pgid 等於 child），結束時能整組收掉。
# 有 HEAVY_HELD 的子行程遇到內層的 heavy.sh 時直接執行，不再排隊。
# 命令執行期間綁住睡眠。-w 讓 caffeinate 在排程行程結束時跟著結束。
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -i -w $$ >/dev/null 2>&1 &
  caf=$!
fi
HEAVY_HELD=$$ perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' -- "$@" &
child=$!
# 逾時由主行程自己數，不另開計時行程。每 0.25 秒檢查一次。
timed_out=0; ticks=0; killed_rc=""
group_mb() {  # 行程群組的常駐記憶體（MB）
  ps -axo pgid=,rss= 2>/dev/null | awk -v g="$child" '$1 == g {s += $2} END {print int(s / 1024)}'
}
sys_free_pct() {
  if [ -n "${HEAVY_FREE_PCT_FILE:-}" ]; then cat "$HEAVY_FREE_PCT_FILE" 2>/dev/null; return 0; fi
  free_pct
}
reap_group() {
  kill -TERM -- -"$child" 2>/dev/null
  # 給外殼 15 秒收尾（E2E 外殼要停伺服器並刪暫存目錄）
  n=0; while [ $n -lt 60 ] && kill -0 "$child" 2>/dev/null; do sleep 0.25; n=$((n + 1)); done
  kill -KILL -- -"$child" 2>/dev/null
}
while kill -0 "$child" 2>/dev/null; do
  sleep 0.25; ticks=$((ticks + 1))
  if [ "${HEAVY_NO_MONITOR:-}" != "1" ] && [ $((ticks % (MONITOR_SEC * 4))) -eq 0 ]; then
    mb=$(group_mb); limit=$((c * 1024 + MARGIN_MB))
    if [ "${mb:-0}" -gt "$limit" ]; then
      echo "heavy.sh：「$label」的行程群組用了 ${mb} MB，超過上限 ${limit} MB（成本 ${c} GB 加餘裕），整組收掉。把這則訊息回報給交代工作的人，不要重跑。" >&2
      killed_rc=78; reap_group; break
    fi
    f=$(sys_free_pct)
    if [ -n "$f" ] && [ "$f" -lt "$FREE_KILL" ]; then
      echo "heavy.sh：系統空閒記憶體只剩 ${f}%（下限 ${FREE_KILL}%），把「$label」整組收掉。把這則訊息回報給交代工作的人。" >&2
      killed_rc=79; reap_group; break
    fi
  fi
  if [ $((ticks / 4)) -ge "$TIMEOUT" ]; then
    echo "heavy.sh：「$label」超過 ${TIMEOUT} 秒，強制結束" >&2
    timed_out=1
    kill -TERM -- -"$child" 2>/dev/null
    n=0; while [ $n -lt 20 ] && kill -0 "$child" 2>/dev/null; do sleep 0.25; n=$((n + 1)); done
    kill -KILL -- -"$child" 2>/dev/null
    break
  fi
done
wait "$child" 2>/dev/null; rc=$?
[ $timed_out -eq 1 ] && rc=124
[ -n "$killed_rc" ] && rc=$killed_rc
# e2e 的失敗計數：只算命令自己的失敗，不算排程的收掉與逾時
if [ "$is_e2e" -eq 1 ]; then
  if [ "$rc" -eq 0 ]; then rm -f "$fail_file"
  elif [ "$rc" -ne 124 ] && [ "$rc" -ne 78 ] && [ "$rc" -ne 79 ]; then echo $((${fails:-0} + 1)) > "$fail_file"; fi
fi
exit $rc
