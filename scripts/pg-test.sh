#!/usr/bin/env bash
# 用法：npm run test:pg（在 worktree 根目錄執行）
# 在真實 PostgreSQL 18 上跑所有 `*.pg.test.ts`，並確認它們真的執行了、沒有被跳過（MIL-89，驗收條件 14）。
# 需要 Docker。CI 的 check 工作跑的是同一組測試與同一個檢查（scripts/ci/check-pg-tests-ran.mjs）。
#
# 做法：
# 1. 已設定 TEST_DATABASE_URL 時，直接用它，不啟動容器。
# 2. 沒有設定時，啟動容器（預設名稱 rentpoc-pg-test，port 54399），沒有別的執行在用它時，跑完刪除（#1191）。
#    容器已存在時重用，結束時一樣依「還有沒有別的執行在用」決定，不論是誰啟動的（包含舊版留下的）。
#    兩個 worktree 同時執行會共用同一個容器：先跑完的不刪，最後跑完的刪。登記方式見 scripts/lib/pg-test-container.sh。
#    容器名稱不同於 rentpoc-pg-verify（54329，驗證者共用），不會碰到別人的容器；用這個名稱會被拒絕（結束碼 2）。
# 3. 容器、命令的成本都經過 scripts/heavy.sh 排程（4 GB）。
#
# 環境變數：
#   TEST_DATABASE_URL  指向已存在的 PostgreSQL 管理者連線。設了就不啟動容器。
#   PG_TEST_CONTAINER  容器名稱，預設 rentpoc-pg-test
#   PG_TEST_PORT       容器對外 port，預設 54399
#   PG_TEST_KEEP=1     跑完保留容器，並印出移除指令。下一次沒設它的執行結束時會移除。
#                      派工不得使用，除非派工指令寫明由誰在什麼時候移除（docs/agents/implementing.md）。
#   PG_TEST_MIN        通過數量下限，預設 100
#   PG_TEST_STATE_DIR  「誰在用容器」的登記目錄，預設 ~/.local/state/rent-poc/pg-test，所有 worktree 共用
#   PG_TEST_PATH_PREFIX 測試用：放在 PATH 最前面的目錄（替身 docker）
#   PG_TEST_RUN_CMD    測試用：取代 vitest 與數量檢查的命令（scripts/pg-test.test.sh 用）
# 之後新增 `*.pg.test.ts` 的人不用改這個檔：它用檔名 `.pg.test.ts` 當 vitest 的篩選字串。
set -u
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
[ -n "${PG_TEST_PATH_PREFIX:-}" ] && export PATH=$PG_TEST_PATH_PREFIX:$PATH   # 測試用：放替身 docker
here=$(cd "$(dirname "$0")" && pwd)
if [ -z "${HEAVY_HELD:-}" ] && [ "${CI:-}" != "true" ]; then
  HEAVY_COST=${HEAVY_COST:-4} exec "$here/heavy.sh" test-pg "$here/pg-test.sh" "$@"
fi
cd "$here/.." || exit 2

name=${PG_TEST_CONTAINER:-rentpoc-pg-test}
port=${PG_TEST_PORT:-54399}
# shellcheck source=lib/pg-test-container.sh
. "$here/lib/pg-test-container.sh"
registered=0
cleanup() {
  [ "$registered" = 1 ] && pgc_release "$name" "${PG_TEST_KEEP:-0}"
  registered=0
}
# Ctrl-C 與 kill 也要跑清理：EXIT 的 trap 會在 exit 時執行。
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

if [ -z "${TEST_DATABASE_URL:-}" ]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "找不到可用的 Docker。請啟動 Docker，或設定 TEST_DATABASE_URL 指向一個 PostgreSQL 18。" >&2
    exit 69
  fi
  registered=1
  pgc_acquire "$name" "$port"; rc=$?
  if [ "$rc" != 0 ]; then
    # 被拒絕（2）時沒有登記，不得清理
    [ "$rc" = 2 ] && registered=0
    exit "$rc"
  fi
  for _ in $(seq 1 60); do
    docker exec "$name" pg_isready -U postgres >/dev/null 2>&1 && break
    sleep 1
  done
  docker exec "$name" pg_isready -U postgres >/dev/null 2>&1 || { echo "容器 $name 60 秒內沒有就緒" >&2; exit 71; }
  export TEST_DATABASE_URL="postgres://postgres:pw@localhost:$port/postgres"
fi

if [ -n "${PG_TEST_RUN_CMD:-}" ]; then
  echo "警告：PG_TEST_RUN_CMD 已設定，略過 vitest 與數量檢查（只有 scripts/pg-test.test.sh 該設它）" >&2
  bash -c "$PG_TEST_RUN_CMD"
  rc=$?
  [ "$rc" = 0 ] || echo "RESULT pg-test=$rc (測試用命令)"
  exit "$rc"
fi

report=$(mktemp -t vitest-pg-report.XXXXXX)
npx vitest run .pg.test.ts --testTimeout=60000 --hookTimeout=60000 \
  --reporter=default --reporter=json --outputFile.json="$report"
test_rc=$?
node scripts/ci/check-pg-tests-ran.mjs "$report" --min "${PG_TEST_MIN:-100}"
check_rc=$?
rm -f "$report"
echo "RESULT pg-test=$test_rc ran-check=$check_rc"
[ "$test_rc" = 0 ] && [ "$check_rc" = 0 ]
