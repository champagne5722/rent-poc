#!/usr/bin/env bash
# heavy.sh 的測試。執行：scripts/heavy.test.sh（或 npm run test:scripts）
# 全程用暫存的名額目錄、極小的預算與 sleep，不跑任何真正的重命令。
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
HEAVY="$HERE/heavy.sh"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/heavy-test.XXXXXX")
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$TMP"' EXIT

passed=0
failed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1"; shift; [ $# -gt 0 ] && echo "     $*"; }
expect_eq() { # 名稱 預期 實際
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "預期「$2」，實際「$3」"; fi
}

# 每個案例用自己的名額目錄，互不影響。
new_dir() { mktemp -d "$TMP/case.XXXXXX"; }
# 乾淨的環境：沒有 CI、沒有外層排程，記憶體、磁碟與 Docker 檢查關閉，輪詢 1 秒。
heavy() {
  env -u CI -u HEAVY_HELD -u HEAVY_COST -u HEAVY_BUDGET -u HEAVY_TIMEOUT -u HEAVY_QUEUE_TIMEOUT \
    -u HEAVY_DISK_FREE_GB -u HEAVY_DISK_FREE_FILE \
    HEAVY_FREE_WAIT=0 HEAVY_FREE_MIN=0 HEAVY_POLL=1 HEAVY_DOCKER_RUNNING=0 HEAVY_DISK_MIN_GB=0 "$@"
}
cost_of() { heavy HEAVY_DIR="$(new_dir)" HEAVY_PRINT_COST=1 "$HEAVY" t "$@"; }
cost_with() { local e=$1; shift; heavy HEAVY_DIR="$(new_dir)" HEAVY_PRINT_COST=1 "$e" "$HEAVY" t "$@"; }

# --- 成本表 ---
expect_eq "成本：完整 vitest 4" 4 "$(cost_of vitest run)"
expect_eq "成本：指定目錄的 vitest 3" 3 "$(cost_of vitest run src/lib)"
expect_eq "成本：指定檔案的 vitest 3" 3 "$(cost_of vitest run foo.test.ts)"
expect_eq "成本：eslint 3" 3 "$(cost_of eslint src)"
expect_eq "成本：tsc 1" 1 "$(cost_of tsc --noEmit)"
expect_eq "成本：next build 3" 3 "$(cost_of next build)"
expect_eq "成本：next dev 3" 3 "$(cost_of next dev -p 3192)"
expect_eq "成本：verify.sh 4" 4 "$(cost_of scripts/verify.sh)"
expect_eq "成本：measure-full-run.sh 4" 4 "$(cost_of scripts/measure/measure-full-run.sh /wt)"
expect_eq "成本：npm test 4" 4 "$(cost_of npm test)"
expect_eq "成本：npm test 加路徑 3" 3 "$(cost_of npm test -- src/lib/a.test.ts)"
expect_eq "成本：npm run lint 3" 3 "$(cost_of npm run lint)"
expect_eq "成本：npm run typecheck 1" 1 "$(cost_of npm run typecheck)"
expect_eq "成本：E2E 外殼 9（預算夠大時）" 9 "$(cost_with HEAVY_BUDGET=16 scripts/e2e/run-e2e.sh flows)"
expect_eq "成本：npm run e2e 9（預算夠大時）" 9 "$(cost_with HEAVY_BUDGET=16 npm run e2e)"
expect_eq "成本：其他命令 3" 3 "$(cost_of echo hi)"
expect_eq "成本：HEAVY_COST 覆寫" 2 "$(cost_with HEAVY_COST=2 vitest run)"
expect_eq "成本：不超過預算" 2 "$(cost_with HEAVY_BUDGET=2 vitest run)"

# --- 基本行為 ---
d=$(new_dir)
heavy HEAVY_DIR="$d" "$HEAVY" t sh -c 'exit 7'
expect_eq "結束碼原樣傳回" 7 $?

heavy HEAVY_DIR="$d" "$HEAVY" >/dev/null 2>&1
expect_eq "沒有命令時回傳 64" 64 $?

out=$(heavy HEAVY_DIR="$d" "$HEAVY" t echo hello)
expect_eq "命令的輸出照常出現" hello "$out"
expect_eq "結束後名額檔被移除" 0 "$(find "$d/slots" -type f 2>/dev/null | wc -l | tr -d ' ')"

# --- 失效名額 ---
d=$(new_dir)
mkdir -p "$d/slots"
sh -c 'exit 0' & dead=$!
wait "$dead"
echo "8 ghost 00:00:00 /nowhere" > "$d/slots/$dead"
out=$(heavy HEAVY_DIR="$d" HEAVY_BUDGET=8 HEAVY_COST=8 HEAVY_QUEUE_TIMEOUT=3 "$HEAVY" t echo alive)
expect_eq "持有者已死的名額自動失效" alive "$out"

# --- CI 直接放行 ---
d=$(new_dir)
mkdir -p "$d/slots"
echo "8 busy 00:00:00 /x" > "$d/slots/$$" # 用本行程的 pid，視為活著且佔滿
out=$(env CI=true HEAVY_DIR="$d" HEAVY_BUDGET=8 HEAVY_COST=8 HEAVY_QUEUE_TIMEOUT=2 "$HEAVY" t echo ci-ran)
expect_eq "CI=true 時不排隊" ci-ran "$out"
expect_eq "CI=true 時結束碼原樣" 5 "$(env CI=true HEAVY_DIR="$d" "$HEAVY" t sh -c 'exit 5'; echo $?)"

# --- 重入 ---
d=$(new_dir)
out=$(heavy HEAVY_DIR="$d" HEAVY_BUDGET=4 HEAVY_COST=4 HEAVY_QUEUE_TIMEOUT=3 \
  "$HEAVY" outer env HEAVY_DIR="$d" HEAVY_BUDGET=4 HEAVY_COST=4 HEAVY_QUEUE_TIMEOUT=3 "$HEAVY" inner echo nested-ok 2>&1)
expect_eq "已在排程內的命令不再排隊" nested-ok "$out"

# --- 排隊：預算滿時第二個命令等第一個結束 ---
d=$(new_dir)
a_end="$d/a_end"
heavy HEAVY_DIR="$d" HEAVY_BUDGET=4 HEAVY_COST=4 "$HEAVY" a sh -c "sleep 3; date +%s > '$a_end'" &
a_pid=$!
for _ in $(seq 1 50); do [ -n "$(ls "$d/slots" 2>/dev/null)" ] && break; sleep 0.1; done
t0=$(date +%s)
b_start=$(heavy HEAVY_DIR="$d" HEAVY_BUDGET=4 HEAVY_COST=4 "$HEAVY" b date +%s 2>/dev/null)
b_waited=$(( $(date +%s) - t0 ))
wait "$a_pid"
if [ -f "$a_end" ] && [ "$b_start" -ge "$(cat "$a_end")" ]; then ok "排隊：第二個命令在第一個結束後才開始"; else bad "排隊：第二個命令在第一個結束後才開始" "b_start=$b_start a_end=$(cat "$a_end" 2>/dev/null)"; fi
if [ "$b_waited" -ge 2 ]; then ok "排隊：第二個命令確實等了（${b_waited} 秒）"; else bad "排隊：第二個命令確實等了" "只等了 ${b_waited} 秒"; fi

# --- 預算夠時兩個命令同時跑 ---
d=$(new_dir)
a_end="$d/a_end"
heavy HEAVY_DIR="$d" HEAVY_BUDGET=8 HEAVY_COST=3 "$HEAVY" a sh -c "sleep 3; date +%s > '$a_end'" &
a_pid=$!
for _ in $(seq 1 50); do [ -n "$(ls "$d/slots" 2>/dev/null)" ] && break; sleep 0.1; done
b_start=$(heavy HEAVY_DIR="$d" HEAVY_BUDGET=8 HEAVY_COST=3 "$HEAVY" b date +%s 2>/dev/null)
wait "$a_pid"
if [ "$b_start" -lt "$(cat "$a_end")" ]; then ok "預算夠時不排隊（3 加 3 不超過 8）"; else bad "預算夠時不排隊" "b_start=$b_start a_end=$(cat "$a_end")"; fi

# --- 排隊逾時回傳 75 ---
d=$(new_dir)
heavy HEAVY_DIR="$d" HEAVY_BUDGET=4 HEAVY_COST=4 "$HEAVY" a sleep 5 &
a_pid=$!
for _ in $(seq 1 50); do [ -n "$(ls "$d/slots" 2>/dev/null)" ] && break; sleep 0.1; done
heavy HEAVY_DIR="$d" HEAVY_BUDGET=4 HEAVY_COST=4 HEAVY_QUEUE_TIMEOUT=2 "$HEAVY" b echo never >/dev/null 2>&1
expect_eq "排隊逾時回傳 75" 75 $?
kill "$a_pid" 2>/dev/null; wait "$a_pid" 2>/dev/null

# --- 命令逾時：回傳 124，整個行程群組收掉 ---
# 標記必須每次執行都不同，所以含本行程編號。
# 舊測試用固定的 sleep 31337。
# 同時執行的另一份測試會被它影響。
# pgrep 會誤判對方的行程是殘留。
# pkill 會收掉對方的 heavy.sh。
# 對方因此得到 130 或 143（#658 留言第 6 項）。
mark="31$$"
d=$(new_dir)
t0=$(date +%s)
heavy HEAVY_DIR="$d" HEAVY_TIMEOUT=1 "$HEAVY" t sh -c "sleep $mark & wait" >/dev/null 2>&1
rc=$?
expect_eq "命令逾時回傳 124" 124 "$rc"
if pgrep -f "sleep $mark( |\$)" >/dev/null; then bad "逾時後沒有殘留行程"; pkill -f "sleep $mark( |\$)"; else ok "逾時後沒有殘留行程"; fi
if [ $(( $(date +%s) - t0 )) -le 10 ]; then ok "逾時後 10 秒內收完"; else bad "逾時後 10 秒內收完"; fi

# --- 回歸（#658 留言第 6 項）：逾時案例不得收掉旁邊的命令 ---
# 旁邊的命令和逾時案例的命令形狀相同。
# 旁邊的命令用的數字，以本案例的標記開頭。
# 這樣能確認比對有加字尾界線。
d=$(new_dir)
heavy HEAVY_DIR="$d" "$HEAVY" other sh -c "sleep ${mark}9 & wait" >/dev/null 2>&1 &
other_pid=$!
sleep 1
d2=$(new_dir)
heavy HEAVY_DIR="$d2" HEAVY_TIMEOUT=1 "$HEAVY" t sh -c "sleep $mark & wait" >/dev/null 2>&1
if pgrep -f "sleep $mark( |\$)" >/dev/null; then pkill -f "sleep $mark( |\$)"; fi
sleep 1  # 給 pkill 的訊號時間送達
if pgrep -f "sleep ${mark}9" >/dev/null; then ok "逾時案例不影響旁邊同形狀的命令"; else bad "逾時案例不影響旁邊同形狀的命令" "旁邊的命令被收掉了"; fi
# 只殺子殼層會讓 heavy.sh 與 sleep 掛到 PID 1，所以直接收掉 sleep。
# sleep 結束後，sh 與 heavy.sh 會跟著結束。
kill "$other_pid" 2>/dev/null
pkill -f "sleep ${mark}9( |\$)" 2>/dev/null
wait "$other_pid" 2>/dev/null
sleep 1  # 給收尾的訊號時間送達
if pgrep -f "sleep ${mark}9( |\$)" >/dev/null; then bad "旁邊的命令收乾淨" "收尾後仍有 sleep ${mark}9"; pkill -9 -f "sleep ${mark}9( |\$)"; else ok "旁邊的命令收乾淨"; fi

# --- 磁碟（#1007）：可用空間低於門檻時等待，仍不足回傳 77 ---
d=$(new_dir)
t0=$(date +%s)
heavy HEAVY_DIR="$d" HEAVY_DISK_MIN_GB=10 HEAVY_DISK_FREE_GB=3 HEAVY_DISK_WAIT_SEC=3 "$HEAVY" t echo never >"$TMP/disk.out" 2>"$TMP/disk.err"
rc=$?
expect_eq "磁碟不足且等不到回傳 77" 77 $rc
expect_eq "磁碟不足時命令沒有執行" 0 "$(wc -c < "$TMP/disk.out" | tr -d ' ')"
if [ $(( $(date +%s) - t0 )) -ge 3 ]; then ok "磁碟不足時先等滿等待時間"; else bad "磁碟不足時先等滿等待時間"; fi
if grep -q "3 GB" "$TMP/disk.err" && grep -q "10 GB" "$TMP/disk.err"; then ok "磁碟不足時說明可用量與門檻"; else bad "磁碟不足時說明可用量與門檻" "$(cat "$TMP/disk.err")"; fi
expect_eq "磁碟不足時名額已釋放" 0 "$(find "$d/slots" -type f 2>/dev/null | wc -l | tr -d ' ')"

d=$(new_dir)
out=$(heavy HEAVY_DIR="$d" HEAVY_DISK_MIN_GB=10 HEAVY_DISK_FREE_GB=40 "$HEAVY" t echo disk-ok 2>&1)
expect_eq "磁碟足夠時放行" disk-ok "$out"

# 等待期間空間回復就放行
d=$(new_dir)
echo 3 > "$TMP/free.txt"
( sleep 2; echo 40 > "$TMP/free.txt" ) &
out=$(heavy HEAVY_DIR="$d" HEAVY_DISK_MIN_GB=10 HEAVY_DISK_FREE_FILE="$TMP/free.txt" HEAVY_DISK_WAIT_SEC=20 "$HEAVY" t echo recovered 2>/dev/null)
expect_eq "等待期間空間回復就放行" recovered "$out"

# 沒有測試覆寫時，真的量得到數字（門檻 0 一定放行）
d=$(new_dir)
out=$(heavy HEAVY_DIR="$d" HEAVY_DISK_MIN_GB=0 "$HEAVY" t echo real-df 2>&1)
expect_eq "門檻 0 時放行" real-df "$out"
# 真實量測：門檻設成不可能的大值，要回傳 77
d=$(new_dir)
heavy HEAVY_DIR="$d" HEAVY_DISK_MIN_GB=99999999 HEAVY_DISK_WAIT_SEC=1 "$HEAVY" t echo never >/dev/null 2>&1
expect_eq "真實 df：可用空間低於不可能的門檻回傳 77" 77 $?

# CI 不檢查磁碟
d=$(new_dir)
out=$(env CI=true HEAVY_DIR="$d" HEAVY_DISK_MIN_GB=99999999 HEAVY_DISK_FREE_GB=0 "$HEAVY" t echo ci-skip 2>&1)
expect_eq "CI=true 不檢查磁碟" ci-skip "$out"

# --- Docker 虛擬機（#1007）：執行中時預算扣掉它的常駐記憶體 ---
expect_eq "Docker 執行中：預算 8 扣 5，完整 vitest 成本從 4 降到 3" 3 \
  "$(heavy HEAVY_DIR="$(new_dir)" HEAVY_DOCKER_RUNNING=1 HEAVY_DOCKER_GB=5 HEAVY_PRINT_COST=1 "$HEAVY" t vitest run)"
expect_eq "Docker 執行中：tsc 成本不變" 1 \
  "$(heavy HEAVY_DIR="$(new_dir)" HEAVY_DOCKER_RUNNING=1 HEAVY_DOCKER_GB=5 HEAVY_PRINT_COST=1 "$HEAVY" t tsc --noEmit)"
expect_eq "Docker 沒在跑：成本不變" 4 \
  "$(heavy HEAVY_DIR="$(new_dir)" HEAVY_DOCKER_RUNNING=0 HEAVY_DOCKER_GB=5 HEAVY_PRINT_COST=1 "$HEAVY" t vitest run)"
expect_eq "Docker 佔用大於預算時仍留 1 GB" 1 \
  "$(heavy HEAVY_DIR="$(new_dir)" HEAVY_DOCKER_RUNNING=1 HEAVY_DOCKER_GB=20 HEAVY_PRINT_COST=1 "$HEAVY" t vitest run)"

# Docker 執行中，兩個 3 GB 的命令不能同時跑（3 加 3 超過 8 減 5）
d=$(new_dir)
heavy HEAVY_DIR="$d" HEAVY_BUDGET=8 HEAVY_COST=3 HEAVY_DOCKER_RUNNING=1 HEAVY_DOCKER_GB=5 "$HEAVY" a sleep 4 &
a_pid=$!
for _ in $(seq 1 50); do [ -n "$(ls "$d/slots" 2>/dev/null)" ] && break; sleep 0.1; done
heavy HEAVY_DIR="$d" HEAVY_BUDGET=8 HEAVY_COST=3 HEAVY_DOCKER_RUNNING=1 HEAVY_DOCKER_GB=5 HEAVY_QUEUE_TIMEOUT=2 "$HEAVY" b echo never >/dev/null 2>&1
expect_eq "Docker 執行中：預算 8 的兩個 3 GB 命令第二個排隊（逾時 75）" 75 $?
kill "$a_pid" 2>/dev/null; wait "$a_pid" 2>/dev/null

# --- 監看實際用量（#1006）：群組的常駐記憶體超過成本加餘裕就整組收掉，回傳 78 ---
mark2="32$$"
d=$(new_dir)
heavy HEAVY_DIR="$d" HEAVY_NO_MONITOR=0 HEAVY_MONITOR_SEC=1 HEAVY_COST=1 HEAVY_MARGIN_MB=-900 \
  "$HEAVY" hog perl -e '$x = "a" x 400_000_000; sleep 60' "$mark2" >"$TMP/hog.out" 2>"$TMP/hog.err"
rc=$?
expect_eq "實際用量超過成本加餘裕：回傳 78" 78 $rc
if grep -q "超過" "$TMP/hog.err"; then ok "超量時說明用量與上限"; else bad "超量時說明用量與上限" "$(cat "$TMP/hog.err")"; fi
sleep 1
if pgrep -f "sleep 60" >/dev/null && pgrep -f "perl -e .*$mark2" >/dev/null; then bad "超量後沒有殘留行程"; pkill -f "perl -e .*$mark2"; else ok "超量後沒有殘留行程"; fi

d=$(new_dir)
heavy HEAVY_DIR="$d" HEAVY_NO_MONITOR=0 HEAVY_MONITOR_SEC=1 HEAVY_COST=3 \
  "$HEAVY" small sh -c 'sleep 2; exit 0' >/dev/null 2>&1
expect_eq "用量在上限內：不收掉，結束碼原樣" 0 $?

# 系統空閒記憶體掉到下限以下：收掉整組，回傳 79
d=$(new_dir)
echo 5 > "$TMP/pct.txt"
heavy HEAVY_DIR="$d" HEAVY_NO_MONITOR=0 HEAVY_MONITOR_SEC=1 HEAVY_FREE_PCT_FILE="$TMP/pct.txt" HEAVY_FREE_KILL=10 \
  "$HEAVY" low sleep 30 >/dev/null 2>"$TMP/low.err"
expect_eq "系統空閒記憶體低於收掉下限：回傳 79" 79 $?

# --- 同一個 E2E 失敗兩次就停下（#1006）---
d=$(new_dir)
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows sh -c 'exit 1' >/dev/null 2>&1; r1=$?
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows sh -c 'exit 1' >/dev/null 2>&1; r2=$?
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows sh -c 'exit 1' >"$TMP/f3.out" 2>"$TMP/f3.err"; r3=$?
expect_eq "E2E 第一次失敗：結束碼原樣" 1 $r1
expect_eq "E2E 第二次失敗：結束碼原樣" 1 $r2
expect_eq "E2E 已失敗兩次：第三次拒絕執行，回傳 80" 80 $r3
if grep -q "回報" "$TMP/f3.err"; then ok "拒絕時說明要回報，不重跑"; else bad "拒絕時說明要回報" "$(cat "$TMP/f3.err")"; fi
heavy HEAVY_DIR="$d" HEAVY_RESET_FAILS=1 "$HEAVY" e2e-flows echo again >/dev/null 2>&1
expect_eq "HEAVY_RESET_FAILS=1 清掉計數後可再跑" 0 $?
d=$(new_dir)
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows sh -c 'exit 1' >/dev/null 2>&1
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows true >/dev/null 2>&1
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows sh -c 'exit 1' >/dev/null 2>&1
heavy HEAVY_DIR="$d" "$HEAVY" e2e-flows true >/dev/null 2>&1
expect_eq "成功一次就歸零" 0 $?
d=$(new_dir)
for _ in 1 2 3; do heavy HEAVY_DIR="$d" "$HEAVY" test sh -c 'exit 1' >/dev/null 2>&1; done
heavy HEAVY_DIR="$d" "$HEAVY" test true >/dev/null 2>&1
expect_eq "非 E2E 的命令不計次（測試紅燈可重跑）" 0 $?

# --- caffeinate（#1006）：命令執行期間綁住睡眠 ---
if command -v caffeinate >/dev/null 2>&1; then
  d=$(new_dir)
  # 只查這次排程行程自己的 caffeinate：執行中把 HEAVY_HELD（排程行程的編號）記到檔案，結束後用 `caffeinate -i -w <編號>$` 查。
  # 結尾的 $ 避免 123 比對到 1234。不比較全系統的數量，因為外層的 npm run verify 與別的 worktree 的重命令各有自己的 caffeinate。
  held="$d/held"
  n=$(heavy HEAVY_DIR="$d" "$HEAVY" t sh -c 'echo "$HEAVY_HELD" > "'"$held"'"; pgrep -f "caffeinate -i -w $HEAVY_HELD$" | wc -l | tr -d " "')
  expect_eq "執行期間有 caffeinate 綁著排程行程" 1 "$n"
  pid=$(cat "$held" 2>/dev/null)
  [ -n "$pid" ] && ok "記到排程行程的編號" || bad "記到排程行程的編號" "編號是空的"
  sleep 1
  expect_eq "結束後這次排程行程的 caffeinate 已收掉" 0 "$(pgrep -f "caffeinate -i -w ${pid:-none}\$" | wc -l | tr -d ' ')"
fi

# --- 殘留行程清單（唯讀）---
ORPH="$HERE/heavy-orphans.sh"
mark3="33$$"
sh -c "exec sleep $mark3" & sp=$!
out=$(HEAVY_ORPHAN_PATTERN="sleep $mark3" "$ORPH" 2>&1)
if printf '%s\n' "$out" | grep -q "$sp"; then ok "殘留行程清單列出符合的行程"; else bad "殘留行程清單列出符合的行程" "$out"; fi
kill "$sp" 2>/dev/null; wait "$sp" 2>/dev/null
out2=$(HEAVY_ORPHAN_PATTERN="sleep $mark3" "$ORPH" 2>&1)
if printf '%s\n' "$out2" | grep -q "沒有"; then ok "沒有符合的行程時說沒有"; else bad "沒有符合的行程時說沒有" "$out2"; fi
# 啟動參數後面可能接著環境變數（#1646）：清單只印程式名稱與比對到的樣式，不印其餘的啟動參數
mark4="orphan-mark-$$"
sh -c "exec perl -e 'sleep 60' $mark4 SECRET_TOKEN=leaked" & sp=$!
sleep 0.3
out3=$(HEAVY_ORPHAN_PATTERN="$mark4" "$ORPH" 2>&1)
if printf '%s\n' "$out3" | grep -q "^$sp "; then ok "查行程的清單用啟動參數找得到行程"; else bad "查行程的清單用啟動參數找得到行程" "$out3"; fi
if command -v lsof >/dev/null 2>&1; then
  if printf '%s\n' "$out3" | grep -qF "$(pwd -P)"; then ok "查行程的清單列出工作目錄"; else bad "查行程的清單列出工作目錄" "$out3"; fi
fi
if printf '%s\n' "$out3" | grep -q "SECRET_TOKEN"; then bad "查行程的清單不印出啟動參數與環境變數"; else ok "查行程的清單不印出啟動參數與環境變數"; fi
kill "$sp" 2>/dev/null; wait "$sp" 2>/dev/null
if ! grep -qE "kill|rm -" "$ORPH"; then ok "清單指令唯讀（不含 kill 與 rm）"; else bad "清單指令唯讀"; fi

# --- 記憶體不足回傳 76（只在有 memory_pressure 的 macOS 測）---
if command -v memory_pressure >/dev/null 2>&1; then
  d=$(new_dir)
  env -u CI -u HEAVY_HELD HEAVY_DIR="$d" HEAVY_FREE_WAIT=0 HEAVY_FREE_MIN=101 "$HEAVY" t echo never >/dev/null 2>&1
  expect_eq "空閒記憶體低於下限回傳 76" 76 $?
fi

# --- 回歸（#1764）：訊息裡的變數後面接全形標點，set -u 下不得中斷 ---
# bash 逐個位元組用 isalnum 判斷變數名到哪裡結束。macOS 的 UTF-8 語系把全形標點的第一個位元組
# 當成字母，於是讀到一個不存在的變數（bash 3.2 與較新版都會）。glibc 的 UTF-8 語系不會，
# 所以 Linux 上用 localedef 做一個 ISO-8859-1 語系，重現同一個判斷。
reproduces() { # bash執行檔 環境變數...：這個語系下，這支 bash 會不會把全形標點吃進變數名
  local sh_bin=$1; shift
  # 危險寫法在執行時才接起來，檔案裡不出現（scripts/ci/shell-var-boundary.test.mjs 不留例外）
  local ref='$x' punct='，'
  ! env "$@" "$sh_bin" -c "set -u; x=1; : \"${ref}${punct}\"" >/dev/null 2>&1
}
mkdir -p "$TMP/locales" "$TMP/fakebin"
command -v localedef >/dev/null 2>&1 &&
  localedef -i en_US -f ISO-8859-1 "$TMP/locales/en_US.ISO-8859-1" >/dev/null 2>&1
# 假的 memory_pressure：讓「放行前記憶體不足」在沒有這個指令的 Linux 上也走得到
printf '#!/bin/sh\necho "System-wide memory free percentage: 5%%"\n' > "$TMP/fakebin/memory_pressure"
chmod +x "$TMP/fakebin/memory_pressure"

punct_case() { # 名稱 預期結束碼 標籤 環境變數... -- 命令...
  local name=$1 want=$2 lb=$3; shift 3
  local envs=() d rc
  while [ "$1" != "--" ]; do envs+=("$1"); shift; done; shift
  d=${PUNCT_DIR:-$(new_dir)}
  heavy HEAVY_DIR="$d" "${loc[@]}" ${envs[@]+"${envs[@]}"} "$sh_bin" "$HEAVY" "$lb" "$@" >/dev/null 2>"$TMP/punct.err"
  rc=$?
  if [ "$rc" = "$want" ] && grep -qF "「${lb}」" "$TMP/punct.err"; then ok "全形標點（${sh_name}）：${name}"
  else bad "全形標點（${sh_name}）：${name}" "預期結束碼 ${want}，實際 ${rc}：$(cat "$TMP/punct.err")"; fi
}

path_bash=$(command -v bash)
shells=("$path_bash")
[ -x /bin/bash ] && [ ! /bin/bash -ef "$path_bash" ] && shells+=(/bin/bash)
for sh_bin in "${shells[@]}"; do
  sh_name="$sh_bin $("$sh_bin" -c 'echo ${BASH_VERSION%%(*}')"
  if reproduces "$sh_bin" LC_ALL=en_US.UTF-8; then loc=(LC_ALL=en_US.UTF-8)
  elif reproduces "$sh_bin" LOCPATH="$TMP/locales" LC_ALL=en_US.ISO-8859-1; then loc=(LOCPATH="$TMP/locales" LC_ALL=en_US.ISO-8859-1)
  else bad "全形標點（${sh_name}）：找不到能重現的語系" "Linux 需要 localedef 與 /usr/share/i18n（套件 locales）"; continue; fi

  d=$(new_dir); mkdir -p "$d/slots"
  echo "4 busy 00:00:00 /x" > "$d/slots/$$"
  PUNCT_DIR=$d punct_case "排隊逾時 75" 75 wait HEAVY_BUDGET=4 HEAVY_COST=4 HEAVY_QUEUE_TIMEOUT=2 -- true
  punct_case "放行前記憶體不足 76" 76 mem PATH="$TMP/fakebin:$PATH" HEAVY_FREE_MIN=25 -- true
  punct_case "磁碟不足 77" 77 disk HEAVY_DISK_MIN_GB=10 HEAVY_DISK_FREE_GB=3 HEAVY_DISK_WAIT_SEC=0 -- true
  punct_case "群組超量 78" 78 hog HEAVY_NO_MONITOR=0 HEAVY_MONITOR_SEC=1 HEAVY_COST=1 HEAVY_MARGIN_MB=-2048 -- sleep 30
  echo 5 > "$TMP/pct.txt"
  punct_case "執行中記憶體不足 79" 79 low HEAVY_NO_MONITOR=0 HEAVY_MONITOR_SEC=1 HEAVY_FREE_PCT_FILE="$TMP/pct.txt" -- sleep 30
  d=$(new_dir)
  for _ in 1 2; do heavy HEAVY_DIR="$d" "$HEAVY" e2e-punct false >/dev/null 2>&1; done
  PUNCT_DIR=$d punct_case "E2E 連續失敗 80" 80 e2e-punct -- true
  punct_case "命令逾時 124" 124 slow HEAVY_TIMEOUT=1 -- sleep 30
done

echo
echo "通過 ${passed}，失敗 $failed"
[ "$failed" -eq 0 ]
