#!/usr/bin/env bash
# Playwright E2E 的外殼：啟動 PGlite socket 與 next dev，跑 Playwright，結束後關掉兩者並清理。
# 整段包成一個腳本，dev server 與瀏覽器都不會留在背景。寫法參考 scripts/smoke/run-smoke.sh。
#
# 用法（在 worktree 根目錄，必須經排程；日常請用 npm run e2e 與 npm run e2e:visual）：
#   scripts/heavy.sh e2e scripts/e2e/run-e2e.sh <flows|visual|baseline|walkthrough|map-shots|acceptance> [Playwright 參數...]
#
# 環境變數：
#   E2E_PORT      dev server port，預設 3410。
#   E2E_PG_PORT   PGlite port，預設 54000 加上 dev port 的後三位數（3410 對應 54410）。
#   E2E_TMP       dev server 與 PGlite 的 log 目錄，預設 ${TMPDIR}。
#   E2E_SERVER    start（預設）或 dev。start 先跑正式建置（next build），再用 next start 起伺服器；dev 用 next dev。
#
# 預設用正式建置（#940）。next dev 邊跑邊編譯，記憶體一路成長，已用堆積超過上限的 80% 就自己重啟，
# 重啟中的請求斷線（ECONNRESET、ERR_CONNECTION_REFUSED）；第一次打到的路由還要等編譯，換頁與登入後的跳轉會逾時。
# 這兩件事讓長流程（例如五種業務）每次隨機失敗一題。next start 不編譯，也沒有記憶體重啟。
# 要測 next dev 專有的行為（熱更新，e2e/flows/dev-server-reload.e2e.ts）時用 E2E_SERVER=dev。
#
# 正式建置的伺服器是 NODE_ENV=production，所以外殼另外設定三個值，都只在這次執行有效：
#   AUTH_SECRET     正式環境沒有它就停用登入。每次執行隨機產生，不寫進任何檔案。
#   MAILER_ADAPTER  正式環境必須明寫。設成 log，測試才能從 /demo/otp 取驗證碼（開發環境本來就是 log）。
#   E2E_DEMO_DATA   設成 1。正式建置預設不列示範帳號，登入頁的測試會用到（src/lib/demo-seed/login-accounts.ts 的 demoAccountsEnabled，#1131）。
#
# 失敗時印出的伺服器 log 先經 filter-server-log.mjs：log mailer 會把信件內文（含登入驗證碼）印進 log，CI 輸出是公開的。
#
# 簽署走 mock 模式：外殼清掉 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET，不呼叫點點簽。
# 登入走 email 驗證碼：Mailer 用 log adapter，測試從 /demo/otp 取碼。應用程式碼沒有為測試開後門。
# 資料庫是這次啟動的記憶體 PGlite，每次執行都是全新的，不依賴既有資料。
#
# baseline（MIL-170）專用：平台營運者沒有自助註冊，由環境變數建立，所以外殼替 dev server 設
# PLATFORM_OPERATOR_EMAILS（BASELINE_OPERATOR_EMAIL，預設 e2e-operator@example.com）。
# flows、visual 與 walkthrough（五種業務走查與屋主自租走查，#1278）也會設：MIL-201 的出租權源核對流程要平台營運者登入，MIL-205 起建立合約前要先核對物件，
# 資料準備由營運者判定通過（e2e/helpers/api.ts 的 seedVerifiedProperty）。baseline 要開 CDP port 給 impeccable detect，
# port 由 BASELINE_CDP_PORT 指定（預設 9333），瀏覽器由測試自己啟動，結束時跟著測試關閉。
set -u
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
if [ $# -lt 1 ]; then echo "用法：run-e2e.sh <flows|visual|baseline|walkthrough|map-shots|acceptance> [Playwright 參數...]" >&2; exit 64; fi
PROJECT=$1; shift
case "$PROJECT" in flows|visual|baseline|walkthrough|map-shots|acceptance) ;; *) echo "第一個參數必須是 flows、visual、baseline、walkthrough、map-shots 或 acceptance，收到「${PROJECT}」" >&2; exit 64 ;; esac
SERVER=${E2E_SERVER:-start}
case "$SERVER" in start|dev) ;; *) echo "E2E_SERVER 必須是 start 或 dev，收到「${SERVER}」" >&2; exit 64 ;; esac

PORT=${E2E_PORT:-3410}
PG_PORT=${E2E_PG_PORT:-$((54000 + PORT % 1000))}
TMP=${E2E_TMP:-${TMPDIR:-/tmp}}
PG_LOG=$TMP/e2e-pg-$PORT.log
NEXT_LOG=$TMP/e2e-next-$PORT.log
BUILD_LOG=$TMP/e2e-build-$PORT.log
DIST=.next-e2e-$PORT
: > "$PG_LOG"; : > "$NEXT_LOG"

# 檔案儲存與 mock 簽署的 PDF 寫到這次執行專用的暫存目錄，結束時刪掉（#1007）。log 只在失敗時留下。
. "$(dirname "$0")/../lib/scratch-data.sh"
scratch_data_init "e2e-$PORT" || exit 1

cleanup() {
  local rc=$?
  # 只殺自己 port 的 LISTEN 行程與自己啟動的行程
  for p in "$PORT" "$PG_PORT"; do
    pids=$(lsof -nP -iTCP:"$p" -sTCP:LISTEN -t 2>/dev/null)
    [ -n "$pids" ] && kill $pids 2>/dev/null
  done
  [ -n "${NEXT_PID:-}" ] && kill "$NEXT_PID" 2>/dev/null
  [ -n "${PG_PID:-}" ] && kill "$PG_PID" 2>/dev/null
  # 收掉子行程，bash 才不會在輸出裡印「Terminated」
  { wait; } 2>/dev/null
  sleep 1
  rm -rf "$DIST"
  scratch_data_clean
  [ "$rc" -eq 0 ] && rm -f "$PG_LOG" "$NEXT_LOG" "$BUILD_LOG"
  echo "LISTEN $PORT: $(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | wc -l | tr -d ' ')"
}
trap cleanup EXIT

wait_for() { # 檔案 關鍵字 秒數 [行程編號：行程已結束就不再等] [grep 旗標：-x 只認整行]
  local n=0
  until grep -q ${5:-} -- "$2" "$1" 2>/dev/null; do
    if [ -n "${4:-}" ] && ! kill -0 "$4" 2>/dev/null; then echo "行程已結束，不再等「$2」（$1）" >&2; tail -20 "$1" | node "$(dirname "$0")/filter-server-log.mjs" >&2; return 1; fi
    sleep 2; n=$((n + 2))
    if [ "$n" -ge "$3" ]; then echo "等不到「$2」（$1）" >&2; tail -20 "$1" | node "$(dirname "$0")/filter-server-log.mjs" >&2; return 1; fi
  done
}

# 前一次異常結束留下的同 port 行程會讓這次連到舊的資料庫，所以先確認 port 是空的
for p in "$PORT" "$PG_PORT"; do
  if lsof -nP -iTCP:"$p" -sTCP:LISTEN -t >/dev/null 2>&1; then echo "port $p 已被占用，停止" >&2; trap - EXIT; scratch_data_clean; exit 65; fi
done

# 正式建置在 PGlite 啟動前跑完：建置不連資料庫，也不需要登入的金鑰。兩者錯開，記憶體尖峰才不會疊加
if [ "$SERVER" = start ]; then
  echo "正式建置中（log：${BUILD_LOG}）"
  if ! env NEXT_DIST_DIR=$DIST NEXT_TELEMETRY_DISABLED=1 E2E_DEMO_DATA=1 npx next build > "$BUILD_LOG" 2>&1; then
    echo "正式建置失敗" >&2; tail -40 "$BUILD_LOG" >&2; exit 1
  fi
fi

# map-shots（#1324，前台找租屋地圖的截圖）：資料庫先灌示範種子，和示範站同一份（scripts/e2e/seed-demo-in-process.mjs）。其他專案的資料庫不灌，維持全新。
# 灌種子要幾分鐘，所以等 PGlite 準備好的時間放寬到 20 分鐘。這個上限要小於 workflow 的 timeout-minutes 扣掉安裝與建置（約 15 分鐘）與截圖（約 10 分鐘），
# 最壞情況才會先由這裡逾時報錯，不是整個工作被中斷（scripts/ci/workflows-map-shots.test.mjs 檢查）。
PG_SEED=""; PG_WAIT=120
[ "$PROJECT" = map-shots ] && { PG_SEED="E2E_SEED_DEMO=1"; PG_WAIT=1200; }
# acceptance（#1774）：部署後驗收裡「要先備起點」的幾項，在本機伺服器上跑。只灌起點資料，平台營運者同示範站的 admin@example.com。
[ "$PROJECT" = acceptance ] && { PG_SEED="E2E_SEED_DEMO=prepared PLATFORM_OPERATOR_EMAILS=admin@example.com"; PG_WAIT=600; BASELINE_OPERATOR_EMAIL=admin@example.com; }
env $PG_SEED PG_PORT=$PG_PORT node --max-old-space-size=6144 --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/smoke/pg-socket-server.mjs > "$PG_LOG" 2>&1 &
PG_PID=$!
# 只認整行 ready（pg-socket-server.mjs 啟動完成才印）：灌種子的輸出若含 already 之類的字，不會提早放行
wait_for "$PG_LOG" ready "$PG_WAIT" "$PG_PID" -x || exit 1

OPERATOR_ENV=""
[ "$PROJECT" = baseline ] || [ "$PROJECT" = flows ] || [ "$PROJECT" = visual ] || [ "$PROJECT" = walkthrough ] || [ "$PROJECT" = acceptance ] && OPERATOR_ENV="PLATFORM_OPERATOR_EMAILS=${BASELINE_OPERATOR_EMAIL:-e2e-operator@example.com}"

# CI 提高 next dev 的堆積上限（#834）。next dev 的預設上限是實體記憶體的一半（next/dist/cli/next-dev.js），
# 已用堆積超過上限的 80% 就自行重啟（next/dist/server/lib/start-server.js），重啟中的請求會失敗。
# GitHub 對公開 repo 的 ubuntu-latest 給 16 GB：預設上限約 8 GB，約 6.4 GB 就重啟。改成 10 GB 之後，門檻是 8 GB。
# 其餘約 6 GB 留給 PGlite（實測每個 1.1 到 1.5 GB，見 scripts/heavy.sh）、chromium、Playwright 與系統。
# 實體記憶體不到 15 GB 時不改（runner 換小就回到預設）。開發機的記憶體與別的工作共用，所以也不改。
DEV_NODE_OPTIONS=${NODE_OPTIONS:-}
MEM_KB=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo 2>/dev/null)
if [ "${CI:-}" = true ] && [ "${MEM_KB:-0}" -ge $((15 * 1024 * 1024)) ]; then
  DEV_NODE_OPTIONS="$DEV_NODE_OPTIONS --max-old-space-size=10240"
fi

# E2E_DEMO_DATA=1：正式建置的 NODE_ENV 是 production，登入頁的示範帳號清單預設關閉。所有畫面一律讀資料庫（#986），示範資料只剩這份帳號清單。
# E2E 是測試環境，登入頁要列示範帳號，所以宣告開啟（src/lib/demo-seed/login-accounts.ts 的 demoAccountsEnabled，#1131）。
# 建置也帶它：預先產生的靜態頁面在建置時就決定有沒有示範帳號清單。
SERVER_ENV=(env -u DOTTEDSIGN_CLIENT_ID -u DOTTEDSIGN_CLIENT_SECRET $OPERATOR_ENV
  NEXT_DIST_DIR=$DIST DATABASE_URL="postgres://app_rw:x@127.0.0.1:$PG_PORT/postgres" PG_POOL_MAX=1
  MAILER_ADAPTER=log NEXT_TELEMETRY_DISABLED=1 E2E_DEMO_DATA=1)

if [ "$SERVER" = start ]; then
  # next start 會印「does not work with output: standalone」的警告：部署用 standalone 的 server.js，
  # 這裡用 next start 省掉複製靜態檔的步驟。兩者跑的是同一份建置產物，實測五種業務全部通過
  AUTH_SECRET_VALUE=$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))")
  "${SERVER_ENV[@]}" AUTH_SECRET="$AUTH_SECRET_VALUE" npx next start -p "$PORT" > "$NEXT_LOG" 2>&1 &
else
  "${SERVER_ENV[@]}" NODE_OPTIONS="$DEV_NODE_OPTIONS" npx next dev --webpack -p "$PORT" > "$NEXT_LOG" 2>&1 &
fi
NEXT_PID=$!
wait_for "$NEXT_LOG" "Ready in" 180 || exit 1

# 用 localhost：Next 預設只放行 localhost 的 dev 資源，127.0.0.1 會被擋
[ "$PROJECT" = walkthrough ] && export WALK_REAL_TIME=1
if [ "$PROJECT" = acceptance ]; then
  BASE_URL="http://localhost:$PORT" node scripts/ci/demo-acceptance-prepared-local.mjs
else
  BASE_URL="http://localhost:$PORT" E2E_SERVER=$SERVER npx playwright test --project="$PROJECT" "$@"
fi
STATUS=$?
# 通過時也印：下次要不要再調上限，看這個數字
[ "$SERVER" = dev ] && echo "next dev 因記憶體重啟 $(grep -c 'used memory threshold, restarting' "$NEXT_LOG") 次"
# 失敗時印出 dev server 的最後幾行，CI 才看得到伺服器是否當掉（例如記憶體不足）
if [ "$STATUS" -ne 0 ]; then echo "---- next $SERVER 最後 40 行 ----" >&2; tail -40 "$NEXT_LOG" | node "$(dirname "$0")/filter-server-log.mjs" >&2; fi
exit $STATUS
