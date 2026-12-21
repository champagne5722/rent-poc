#!/usr/bin/env bash
# scripts/pg-test.sh 與 scripts/lib/pg-test-container.sh 的測試（#1191）。
# 執行：scripts/pg-test.test.sh（npm run test:scripts 會跑）
# 全程用替身的 docker 指令（放在暫存目錄、排在 PATH 最前面），不呼叫真的 docker，也不跑 vitest。
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
LIB="$HERE/lib/pg-test-container.sh"
SCRIPT="$HERE/pg-test.sh"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/pg-test-test.XXXXXX")
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$TMP"' EXIT
passed=0; failed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1"; shift; [ $# -gt 0 ] && echo "     $*"; }
expect_eq() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "預期「$2」，實際「$3」"; fi; }

# 替身 docker：容器清單在 $FAKE_DOCKER_STATE/containers（一行一個名稱），所有呼叫記在 $FAKE_DOCKER_STATE/calls。
FAKEBIN="$TMP/bin"; mkdir -p "$FAKEBIN"
cat > "$FAKEBIN/docker" <<'DOCKER'
#!/usr/bin/env bash
s=$FAKE_DOCKER_STATE
echo "$*" >> "$s/calls"
touch "$s/containers"
case "$1" in
  info) exit 0 ;;
  ps) [ -n "${FAKE_DOCKER_PS_FAIL:-}" ] && exit 1; cat "$s/containers" ;;
  rm) name=${*: -1}; grep -vx "$name" "$s/containers" > "$s/containers.new"; mv "$s/containers.new" "$s/containers" ;;
  run) shift; while [ $# -gt 0 ]; do [ "$1" = "--name" ] && { echo "$2" >> "$s/containers"; break; }; shift; done ;;
  exec) exit 0 ;;
esac
exit 0
DOCKER
chmod +x "$FAKEBIN/docker"
# 替身 docker 排在最前面時，`command -v docker` 必須指到替身。不是的話整個測試不跑，避免碰到真的容器。
[ "$(PATH="$FAKEBIN:$PATH" command -v docker)" = "$FAKEBIN/docker" ] || { echo "替身 docker 沒有生效，停止"; exit 2; }

# 每個案例一組全新的狀態：替身 docker、名額目錄。
new_case() {
  CASE=$(mktemp -d "$TMP/case.XXXXXX")
  export FAKE_DOCKER_STATE=$CASE/docker; mkdir -p "$FAKE_DOCKER_STATE"
  export PG_TEST_STATE_DIR=$CASE/state
  unset TEST_DATABASE_URL PG_TEST_KEEP PG_TEST_CONTAINER PG_TEST_PORT
}
containers() { tr '\n' ' ' < "$FAKE_DOCKER_STATE/containers" 2>/dev/null | sed 's/ $//'; }
# 呼叫 pg-test.sh：略過排程（HEAVY_HELD）與 vitest（PG_TEST_RUN_CMD 取代 vitest 與數量檢查）。
# 替身 docker 經 PG_TEST_PATH_PREFIX 排在 PATH 最前面（腳本自己的 Homebrew 路徑排在它後面）。
run_script() { # [環境變數...]
  env -u CI HEAVY_HELD=$$ PG_TEST_PATH_PREFIX="$FAKEBIN" PG_TEST_RUN_CMD="${RUN_CMD:-true}" "$@" "$SCRIPT"
}
# 在子 shell 載入函式庫，用指定的行程編號當「使用者」。
lib() { # <使用者 pid> <函式> [參數...]
  local me=$1; shift
  PATH="$FAKEBIN:$PATH" PGC_ME=$me bash -c '. "$1"; shift; "$@"' _ "$LIB" "$@"
}
live_pid() { sleep 300 >/dev/null 2>&1 & echo $!; }

# --- 1 沒設 KEEP：新啟動的容器跑完刪除 ---
new_case
run_script PG_TEST_CONTAINER=c1 > "$CASE/out" 2>&1; rc=$?
expect_eq "沒有容器時：結束碼 0" 0 "$rc"
grep -q "^run --name c1 " "$FAKE_DOCKER_STATE/calls" && ok "沒有容器時：啟動 c1" || bad "沒有容器時：啟動 c1"
expect_eq "沒有容器時：跑完刪除" "" "$(containers)"
grep -q "已刪除容器 c1" "$CASE/out" && ok "沒有容器時：印出已刪除" || bad "沒有容器時：印出已刪除"
expect_eq "沒有容器時：名額目錄沒有殘留使用者" 0 "$(ls "$PG_TEST_STATE_DIR/c1.users" 2>/dev/null | wc -l | tr -d ' ')"

# --- 2 沒設 KEEP：重用既有容器，跑完也刪除（驗收 1） ---
new_case
echo c1 > "$FAKE_DOCKER_STATE/containers"
run_script PG_TEST_CONTAINER=c1 > "$CASE/out" 2>&1; rc=$?
expect_eq "重用：結束碼 0" 0 "$rc"
grep -q "^run " "$FAKE_DOCKER_STATE/calls" && bad "重用：不得再啟動" || ok "重用：沒有再啟動容器"
expect_eq "重用：跑完刪除" "" "$(containers)"

# --- 3 修改前就留在機器上的同名容器，下一次不設 KEEP 的執行後被移除（驗收 2） ---
new_case
echo c1 > "$FAKE_DOCKER_STATE/containers"   # 名額目錄不存在，模擬舊版留下的容器
run_script PG_TEST_CONTAINER=c1 > /dev/null 2>&1
expect_eq "舊容器：下一次執行後移除" "" "$(containers)"

# --- 4 設 KEEP=1：保留並印出名稱與移除指令（驗收 3） ---
new_case
run_script PG_TEST_CONTAINER=c1 PG_TEST_KEEP=1 > "$CASE/out" 2>&1; rc=$?
expect_eq "KEEP：結束碼 0" 0 "$rc"
expect_eq "KEEP：容器保留" "c1" "$(containers)"
grep -q "docker rm -f c1" "$CASE/out" && ok "KEEP：印出容器名稱與移除指令" || bad "KEEP：印出容器名稱與移除指令" "$(cat "$CASE/out")"
# 啟動前清同名舊容器的 rm 是允許的；啟動之後不得再有 rm
sed -n '/^run /,$p' "$FAKE_DOCKER_STATE/calls" | grep -q "^rm " && bad "KEEP：啟動後不得呼叫 rm" || ok "KEEP：啟動後沒有呼叫 rm"
# 保留的容器，下一次不設 KEEP 的執行會重用並移除
run_script PG_TEST_CONTAINER=c1 > /dev/null 2>&1
expect_eq "KEEP 之後不設 KEEP 的執行：移除" "" "$(containers)"

# --- 5 測試失敗時仍然清理，並回傳測試的結束碼 ---
new_case
RUN_CMD="exit 7" run_script PG_TEST_CONTAINER=c1 > /dev/null 2>&1; rc=$?
expect_eq "測試失敗：結束碼原樣" 7 "$rc"
expect_eq "測試失敗：仍刪除容器" "" "$(containers)"

# --- 6 兩個執行共用容器：先跑完的不刪，最後跑完的刪（驗收 4） ---
new_case
A=$(live_pid); B=$(live_pid)
lib "$A" pgc_acquire c1 54399 >/dev/null
lib "$B" pgc_acquire c1 54399 >/dev/null
expect_eq "共用：第二個使用者重用，只啟動一次" 1 "$(grep -c '^run ' "$FAKE_DOCKER_STATE/calls")"
lib "$A" pgc_release c1 0 >/dev/null
expect_eq "共用：先跑完的不刪除" "c1" "$(containers)"
lib "$B" pgc_release c1 0 >/dev/null
expect_eq "共用：最後跑完的刪除" "" "$(containers)"
kill "$A" "$B" 2>/dev/null

# --- 7 異常中斷：使用者的行程已不在（kill -9），不會擋住刪除，也不會誤刪還在用的 ---
new_case
A=$(live_pid); B=$(live_pid)
lib "$A" pgc_acquire c1 54399 >/dev/null
lib "$B" pgc_acquire c1 54399 >/dev/null
kill -9 "$A"; wait "$A" 2>/dev/null
expect_eq "kill -9：留下的容器等下一次執行" "c1" "$(containers)"
lib "$B" pgc_release c1 0 >/dev/null
expect_eq "kill -9：死掉的使用者不擋住最後一個的刪除" "" "$(containers)"
kill "$B" 2>/dev/null
# 還活著的使用者不被誤判為已死：C 還在，D 先跑完不得刪除
new_case
C=$(live_pid); D=$(live_pid)
lib "$C" pgc_acquire c1 54399 >/dev/null
lib "$D" pgc_acquire c1 54399 >/dev/null
lib "$D" pgc_release c1 0 >/dev/null
expect_eq "還在執行的使用者：不誤刪" "c1" "$(containers)"
kill "$C" "$D" 2>/dev/null
# 行程編號被別的行程重用時（啟動時間不同），不當成還在用
new_case
C=$(live_pid)
mkdir -p "$PG_TEST_STATE_DIR/c1.users"; echo "Thu Jan  1 00:00:00 1970" > "$PG_TEST_STATE_DIR/c1.users/$C"
echo c1 > "$FAKE_DOCKER_STATE/containers"
D=$(live_pid)
lib "$D" pgc_acquire c1 54399 >/dev/null
lib "$D" pgc_release c1 0 >/dev/null
expect_eq "行程編號被重用：不當成使用者，最後一個刪除" "" "$(containers)"
kill "$C" "$D" 2>/dev/null

# --- 8 Ctrl-C 與 kill（TERM）：EXIT 的清理照樣跑 ---
set -m   # 背景工作自成行程群組，才收得到 INT（非互動 shell 的背景工作預設忽略 INT）
for sig in INT TERM; do
  new_case
  RUN_CMD="sleep 30" run_script PG_TEST_CONTAINER=c1 > "$CASE/out" 2>&1 &
  pid=$!
  n=0; while [ ! -s "$FAKE_DOCKER_STATE/containers" ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done
  sleep 0.5
  kill -"$sig" -- -"$pid" 2>/dev/null   # 對整個群組送訊號，等於終端機的 Ctrl-C 或 heavy.sh 的收尾
  wait "$pid" 2>/dev/null
  # 外層函式的子 shell 先結束，腳本的清理可能還在跑：等整個群組都結束（最多 10 秒）
  n=0; while pgrep -g "$pid" >/dev/null 2>&1 && [ $n -lt 100 ]; do sleep 0.1; n=$((n + 1)); done
  expect_eq "收到 $sig：容器已刪除" "" "$(containers)"
  expect_eq "收到 $sig：名額目錄沒有殘留使用者" 0 "$(ls "$PG_TEST_STATE_DIR/c1.users" 2>/dev/null | wc -l | tr -d ' ')"
done
set +m

# --- 9 TEST_DATABASE_URL：不啟動、不刪除、不呼叫任何容器指令（驗收 5） ---
new_case
echo c1 > "$FAKE_DOCKER_STATE/containers"
run_script PG_TEST_CONTAINER=c1 TEST_DATABASE_URL=postgres://x@h/db > /dev/null 2>&1; rc=$?
expect_eq "TEST_DATABASE_URL：結束碼 0" 0 "$rc"
expect_eq "TEST_DATABASE_URL：既有容器不動" "c1" "$(containers)"
[ ! -s "$FAKE_DOCKER_STATE/calls" ] && ok "TEST_DATABASE_URL：沒有呼叫 docker" || bad "TEST_DATABASE_URL：沒有呼叫 docker" "$(cat "$FAKE_DOCKER_STATE/calls")"

# --- 10 不碰 rentpoc-pg-verify ---
new_case
echo rentpoc-pg-verify > "$FAKE_DOCKER_STATE/containers"
run_script PG_TEST_CONTAINER=rentpoc-pg-verify > "$CASE/out" 2>&1; rc=$?
expect_eq "拒絕使用 rentpoc-pg-verify：結束碼 2" 2 "$rc"
expect_eq "拒絕使用 rentpoc-pg-verify：容器不動" "rentpoc-pg-verify" "$(containers)"
grep -q "^rm " "$FAKE_DOCKER_STATE/calls" && bad "不得對 rentpoc-pg-verify 呼叫 rm" || ok "沒有對 rentpoc-pg-verify 呼叫 rm"
new_case
echo rentpoc-pg-verify > "$FAKE_DOCKER_STATE/containers"
run_script PG_TEST_CONTAINER=c1 > /dev/null 2>&1
expect_eq "其他名稱的執行不動 rentpoc-pg-verify" "rentpoc-pg-verify" "$(containers)"

# --- 11 不同名稱的容器各算各的名額 ---
new_case
A=$(live_pid); B=$(live_pid)
lib "$A" pgc_acquire c1 54399 >/dev/null
lib "$B" pgc_acquire c2 54398 >/dev/null
lib "$A" pgc_release c1 0 >/dev/null
expect_eq "不同容器：A 跑完只刪 c1" "c2" "$(containers)"
lib "$B" pgc_release c2 0 >/dev/null
kill "$A" "$B" 2>/dev/null

# --- 12 規則文字寫明派工不得使用 PG_TEST_KEEP=1 ---
ROOT=$(cd "$HERE/.." && pwd)
grep "PG_TEST_KEEP=1" "$ROOT/docs/agents/implementing.md" | grep -q "不得" && ok "implementing.md 寫明派工不得用 PG_TEST_KEEP=1" || bad "implementing.md 寫明派工不得用 PG_TEST_KEEP=1"
grep "PG_TEST_KEEP=1" "$ROOT/scripts/hooks/skill-flow/dispatch-template.md" | grep -q "不得" && ok "dispatch-template.md 寫明派工不得用 PG_TEST_KEEP=1" || bad "dispatch-template.md 寫明派工不得用 PG_TEST_KEEP=1"

# --- 13 審閱後補的案例 ---
# 語系與時區不同的兩個執行：活著的登記不得被當成已死
new_case
A=$(live_pid); B=$(live_pid)
LC_ALL=C TZ=UTC lib "$A" pgc_acquire c1 54399 >/dev/null
LC_ALL=en_US.UTF-8 TZ=Asia/Tokyo lib "$B" pgc_acquire c1 54399 >/dev/null
LC_ALL=en_US.UTF-8 TZ=Asia/Tokyo lib "$B" pgc_release c1 0 >/dev/null
expect_eq "語系與時區不同：不誤刪還在用的容器" "c1" "$(containers)"
kill "$A" "$B" 2>/dev/null
# docker ps 失敗：不得 rm
new_case
A=$(live_pid)
echo c1 > "$FAKE_DOCKER_STATE/containers"
FAKE_DOCKER_PS_FAIL=1 lib "$A" pgc_acquire c1 54399 >/dev/null 2>&1; rc=$?
expect_eq "docker ps 失敗：回傳 70" 70 "$rc"
grep -q "^rm " "$FAKE_DOCKER_STATE/calls" && bad "docker ps 失敗：不得 rm" || ok "docker ps 失敗：沒有 rm"
kill "$A" 2>/dev/null
# 殘留的鎖（持有者已死）：自動失效
new_case
A=$(live_pid); X=$(live_pid); kill -9 "$X"; wait "$X" 2>/dev/null
mkdir -p "$PG_TEST_STATE_DIR"; ln -s "$X" "$PG_TEST_STATE_DIR/c1.lock"
lib "$A" pgc_acquire c1 54399 >/dev/null; rc=$?
expect_eq "持有者已死的鎖：自動失效，取得成功" 0 "$rc"
lib "$A" pgc_release c1 0 >/dev/null
kill "$A" 2>/dev/null
# 持鎖期間收到訊號後的清理（鎖的持有者就是自己）：不等逾時，直接刪除
new_case
echo c1 > "$FAKE_DOCKER_STATE/containers"
start=$SECONDS
PATH="$FAKEBIN:$PATH" PGC_LOCK_WAIT_SEC=5 bash -c '. "$1"; _pgc_lock "$(_pgc_dir)/c1.lock"; pgc_release c1 0' _ "$LIB" >/dev/null 2>&1
expect_eq "持鎖時清理：容器已刪除" "" "$(containers)"
[ $((SECONDS - start)) -lt 3 ] && ok "持鎖時清理：沒有等鎖逾時" || bad "持鎖時清理：沒有等鎖逾時"

echo
echo "通過 $passed，失敗 $failed"
[ "$failed" -eq 0 ]
