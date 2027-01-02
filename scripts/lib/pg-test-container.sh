#!/usr/bin/env bash
# 測試用 PostgreSQL 容器的「誰在用」登記（#1191）。用法：source 這個檔，再呼叫函式。scripts/pg-test.sh 使用它。
#
# 為什麼：舊版只刪除「這一次自己啟動」的容器。有人用 PG_TEST_KEEP=1 跑過一次之後，後來重用它的執行都不刪，
# 容器在 2026-12-20 起沒人負責地跑了 27 小時（#1006 留言、#1191）。
# 做法：每次執行開始時，在登記目錄登記自己；結束時取消登記，剩下沒有別人在用才刪除容器。
# 不看「誰啟動的」，所以重用既有容器（包含這次修改之前留下的）也會在最後一個使用者結束時刪除。
#
# 登記：登記目錄 <名稱>.users/<行程編號>，內容是該行程的啟動時間。
#   使用者還在 = 行程還活著，而且啟動時間與登記的相同（行程編號被別的行程重用時，啟動時間不同，不算）。
#   被 kill -9 或當機的執行來不及取消登記，下一次執行會把已死的登記清掉，所以不會擋住刪除。
#   代價：被 kill -9 的執行留下的容器，要等下一次不設 PG_TEST_KEEP=1 的執行結束才會被刪。
# 鎖：<名稱>.lock 符號連結，連結目標是持有者的行程編號（ln -s 是原子操作，建立與寫入持有者同時完成）。登記、啟動容器、取消登記並決定刪除，都在鎖裡做，
#   所以兩個執行同時結束時不會都認為對方還在用（沒人刪），也不會有人在對方剛登記時刪掉容器。
#   持有者死了鎖會自動失效；持有者就是自己時（持鎖期間收到 Ctrl-C 或 TERM，清理要再拿鎖）直接視為已取得。
#   已知極小的窗口：兩個等待者同時清除同一個已死持有者的鎖。鎖只在幾個 docker 指令的時間內持有。
#   拿不到鎖時不刪除（寧可留下容器，也不誤刪別人在用的）。
#
# 移除容器一律帶 -v（#1308）：postgres 映像宣告了資料目錄的匿名儲存區，不帶 -v 時容器刪了、匿名儲存區留在磁碟上。
#   -v 只刪匿名儲存區，不動有名稱的儲存區。
#
# 環境變數：
#   PG_TEST_STATE_DIR  登記目錄。預設 ${XDG_STATE_HOME:-$HOME/.local/state}/rent-poc/pg-test，所有 worktree 共用。
#   PGC_ME             自己的行程編號，預設 $$（測試用）
#   PGC_LOCK_WAIT_SEC  等鎖的上限（秒），預設 60
#
# pgc_acquire <名稱> <port>   登記自己，容器不存在就啟動。啟動失敗回傳 70。
# pgc_release <名稱> <keep>   取消登記。keep=1 時保留並印出移除指令；否則沒有別的使用者時刪除容器。
PGC_PROTECTED_NAMES="rentpoc-pg-verify"

_pgc_dir() { echo "${PG_TEST_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/rent-poc/pg-test}"; }
_pgc_me() { echo "${PGC_ME:-$$}"; }
# 固定語系與時區：ps 的輸出會隨它們改變，兩個執行設定不同時會被誤判為已死
_pgc_started_at() { LC_ALL=C TZ=UTC ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//; s/ *$//'; }

# 使用者登記檔 $1 是否還活著（行程在，且啟動時間相同）
_pgc_user_alive() {
  local pid=${1##*/} recorded now
  kill -0 "$pid" 2>/dev/null || return 1
  recorded=$(cat "$1" 2>/dev/null)
  now=$(_pgc_started_at "$pid")
  [ -n "$now" ] && [ "$recorded" = "$now" ]
}

_pgc_lock() {
  local lock=$1 wait=${PGC_LOCK_WAIT_SEC:-60} n=0 holder
  mkdir -p "$(dirname "$lock")"
  while ! ln -s "$$" "$lock" 2>/dev/null; do
    holder=$(readlink "$lock" 2>/dev/null)
    [ "$holder" = "$$" ] && return 0
    if [ -z "$holder" ] || ! kill -0 "$holder" 2>/dev/null; then rm -f "$lock"; continue; fi
    n=$((n + 1)); [ "$n" -gt $((wait * 10)) ] && return 1
    sleep 0.1
  done
}
_pgc_unlock() { rm -f "$1"; }

# 清掉已死的登記
_pgc_prune() {
  local f
  for f in "$1"/*; do
    [ -e "$f" ] || continue
    _pgc_user_alive "$f" || rm -f "$f"
  done
}

pgc_acquire() {
  local name=$1 port=$2 base users me running
  case " $PGC_PROTECTED_NAMES " in *" $name "*)
    echo "容器名稱 $name 是驗證者共用的，不得當成測試容器（會被刪除）。請改用別的 PG_TEST_CONTAINER。" >&2
    return 2 ;;
  esac
  base="$(_pgc_dir)/$name"; users="$base.users"; me=$(_pgc_me)
  _pgc_lock "$base.lock" || { echo "等不到容器 $name 的鎖" >&2; return 72; }
  mkdir -p "$users"
  _pgc_prune "$users"
  _pgc_started_at "$me" > "$users/$me"
  # docker ps 失敗時不能當成「容器不存在」：那會走到 rm -f，可能刪掉別人在用的容器
  if ! running=$(docker ps --format '{{.Names}}'); then
    echo "docker ps 失敗，不啟動也不刪除容器 $name" >&2
    rm -f "$users/$me"; _pgc_unlock "$base.lock"; return 70
  fi
  if echo "$running" | grep -qx "$name"; then
    echo "重用執行中的容器 $name"
  else
    docker rm -f -v "$name" >/dev/null 2>&1   # -v：舊容器的匿名儲存區一起清（#1308）
    if ! docker run --name "$name" -d -p "$port:5432" -e POSTGRES_PASSWORD=pw postgres:18 >/dev/null; then
      rm -f "$users/$me"; _pgc_unlock "$base.lock"; return 70
    fi
  fi
  _pgc_unlock "$base.lock"
}

pgc_release() {
  local name=$1 keep=${2:-0} base users me others
  base="$(_pgc_dir)/$name"; users="$base.users"; me=$(_pgc_me)
  if ! _pgc_lock "$base.lock"; then
    rm -f "$users/$me"
    echo "等不到容器 $name 的鎖，不刪除容器。需要時手動移除：docker rm -f -v $name" >&2
    return 0
  fi
  rm -f "$users/$me"
  _pgc_prune "$users"
  others=$(find "$users" -type f 2>/dev/null | wc -l | tr -d ' ')
  if [ "$keep" = 1 ]; then
    echo "保留容器 ${name}（PG_TEST_KEEP=1）。下一次不設 PG_TEST_KEEP=1 的執行結束時會移除它；要立刻移除：docker rm -f -v $name"
  elif [ "$others" -gt 0 ]; then
    echo "還有 $others 個執行在用容器 ${name}，不刪除"
  else
    if docker rm -f -v "$name" >/dev/null 2>&1; then
      echo "已刪除容器 $name"
    else
      echo "刪除容器 $name 失敗。請手動移除：docker rm -f -v $name" >&2
    fi
  fi
  _pgc_unlock "$base.lock"
}
