#!/usr/bin/env bash
# 補示範資料的本機演練（#1091、#1214）。全部在本機：一個一次性的 PostgreSQL 18 容器、一個假的點點簽沙盒（127.0.0.1）。
# 絕不連線真正的示範站，也不碰真的點點簽沙盒。
#
# 舊版示範站由舊版 commit 的程式建：用 git archive 取出 OLD_SEED_REF（預設 2851274b1，2026-12-20 清空重建時的版本），
# 用它的 migration 與種子建資料，建置日是 OLD_SEED_DAYS_AGO 天前（預設 1，補資料因此是隔日執行），再套用現在的 migration。
#
# 演練內容，兩種舊版示範站各跑一次：
#   mock：簽署中的文件掛在模擬服務商，沒有驗收專用組織
#   sandbox：簽署中的文件已是點點簽任務，有驗收專用組織（現在的示範站）
# 每一次：
#   A. 建舊版示範站，另建使用者自己的帳號與組織，再由使用者（app_rw）改動一件示範案件與一筆示範刊登的照片（#1327）
#   B. 跑補資料程式：簽署中的文件都是點點簽任務、取得得到沙盒連結、驗收專用組織存在、稽核鏈驗證通過、
#      沒有任何筆數減少、使用者自己的組織完全不變；示範案件的資料補上，件數和預期相同，日期和租期一致，每份已完成的文件都有已簽 PDF；
#      sandbox 另外逐列比對內容：既有的列沒有被改或刪（走到生效的仲介成交租約與自動下架的刊登除外）
#   C. 跑第二次：輸出「沒有要補的項目」，每個組織每張表與稽核鏈的筆數、每一列的內容完全相同，不再向沙盒建任務
#
# 前提：Docker 已啟動、git 有 OLD_SEED_REF 這個 commit、postgres:18 映像已存在、node_modules 已安裝。
# 容器 rentpoc-1091-rehearsal 已存在時直接停止，不碰它。結束時只刪自己建立的容器與暫存目錄。
# 用法：scripts/demo-backfill/rehearse-local.sh（經 scripts/heavy.sh 排程，成本 3 GB）
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
export PATH="/opt/homebrew/bin:$PATH"
if [ -z "${HEAVY_HELD:-}" ] && [ "${CI:-}" != "true" ]; then
  HEAVY_COST="${HEAVY_COST:-3}" exec "$ROOT/scripts/heavy.sh" demo-backfill-rehearsal "$0" "$@"
fi

NAME=rentpoc-1091-rehearsal
PG_PORT="${PG_PORT:-54391}"
DS_PORT="${DS_PORT:-54392}"
ADMIN_PW="rehearsal-admin"
SEEDER_PW="rehearsal-seeder"
RW_PW="rehearsal-rw"
OLD_SEED_REF="${OLD_SEED_REF:-2851274b1}"
export OLD_SEED_DAYS_AGO="${OLD_SEED_DAYS_AGO:-1}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/demo-backfill-rehearsal.XXXXXX")"
case "$WORK" in "$ROOT"|"$ROOT"/*) echo "暫存目錄不得在 repo 之內" >&2; exit 65 ;; esac
mkdir -p "$WORK/files/signed" "$WORK/files/general"
if grep -qx "$NAME" <<<"$(docker ps -a --format '{{.Names}}')"; then echo "容器 $NAME 已存在，停止（不碰別人的容器）" >&2; exit 65; fi

DS_PID=""
OWNED=0   # docker create 成功之後才是 1：撞名時 create 失敗，清理不得動對方的容器（#1308）
cleanup() {
  if [ -n "$DS_PID" ]; then kill "$DS_PID" 2>/dev/null || true; wait "$DS_PID" 2>/dev/null || true; fi
  if [ "$OWNED" = 1 ]; then docker rm -f -v "$NAME" >/dev/null 2>&1 || true; fi   # -v：匿名儲存區一起清（#1308）
  rm -rf "$WORK"
  echo "已清掉容器與暫存目錄"
}
trap cleanup EXIT

# 先 create，成功才記為自己的，再 start；start 失敗（例如 port 被占用）時結束清理仍會清掉它
docker create --name "$NAME" -p "127.0.0.1:$PG_PORT:5432" -e POSTGRES_PASSWORD="$ADMIN_PW" postgres:18 >/dev/null
OWNED=1
docker start "$NAME" >/dev/null
for _ in $(seq 1 90); do docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2
banner() { echo; echo "################ $* ################"; }
stats() { curl -s "http://127.0.0.1:$DS_PORT/__stats"; }
quiet() { grep -v 'mailer:log\|^平台已比對\|^$'; }

banner "準備：舊版程式（${OLD_SEED_REF}）、假的點點簽沙盒"
OLD_SEED_ROOT="$WORK/old"
export OLD_SEED_ROOT
mkdir -p "$OLD_SEED_ROOT"
git archive "$OLD_SEED_REF" package.json tsconfig.json src scripts db assets | tar -x -C "$OLD_SEED_ROOT"
ln -s "$ROOT/node_modules" "$OLD_SEED_ROOT/node_modules"
node scripts/demo-backfill/fake-dottedsign.mjs "$DS_PORT" &
DS_PID=$!
for _ in $(seq 1 20); do curl -s "http://127.0.0.1:$DS_PORT/__stats" >/dev/null 2>&1 && break; sleep 0.5; done
# 應用程式的本機檔案儲存在 $APP_DATA_DIR/files/<用途>（src/lib/db.ts）。舊版種子與補資料必須讀寫同一處，補資料才讀得到舊版種子存的照片（#1327）
export APP_DATA_DIR="$WORK/data"
mkdir -p "$APP_DATA_DIR/files/general" "$APP_DATA_DIR/files/signed-document"
export FILE_STORE=local FILES_LOCAL_DIR="$WORK/files"
DS_ENV=(DOTTEDSIGN_CLIENT_ID=rehearsal DOTTEDSIGN_CLIENT_SECRET=rehearsal DOTTEDSIGN_API_BASE="http://127.0.0.1:$DS_PORT")
NODE=(node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON)

rehearse() { # rehearse mock|sandbox
  local mode="$1" db="rentpoc_$1" out="$WORK/$1"
  local admin_url="postgres://postgres:$ADMIN_PW@127.0.0.1:$PG_PORT/$db" seeder_url="postgres://demo_seeder:$SEEDER_PW@127.0.0.1:$PG_PORT/$db"
  mkdir -p "$out"
  check() { ADMIN_URL="$admin_url" node scripts/demo-backfill/check.mjs "$@"; }

  banner "$mode A. 建舊版示範站（$OLD_SEED_DAYS_AGO 天前）、使用者自己的帳號與組織、使用者改動一件示範案件"
  docker exec "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE $db"
  (cd "$OLD_SEED_ROOT" && DATABASE_URL="$admin_url" "${NODE[@]}" scripts/migrate.mjs | tail -n 1)
  ADMIN_DATABASE_URL="$admin_url" DEMO_SEEDER_PASSWORD="$SEEDER_PW" node scripts/db/create-demo-seeder.mjs
  (cd "$OLD_SEED_ROOT" && env "${DS_ENV[@]}" OLD_SEED_SIGNING="$mode" DATABASE_URL="$seeder_url" "${NODE[@]}" "$ROOT/scripts/demo-backfill/old-seed.mjs" 2>&1 | quiet | tail -n 5)
  DATABASE_URL="$admin_url" npm run --silent db:migrate | tail -n 1
  docker exec "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -q -c "ALTER ROLE app_rw LOGIN PASSWORD '$RW_PW'"
  DATABASE_URL="postgres://app_rw:$RW_PW@127.0.0.1:$PG_PORT/$db" "${NODE[@]}" scripts/demo-backfill/user-edits.mjs
  check snapshot "$out/before.json"
  check rows "$out/rows-before.json"
  echo "沙盒收到的呼叫（補資料之前）：$(stats)"

  banner "$mode B. 第一次補資料"
  local started=$SECONDS
  env "${DS_ENV[@]}" DATABASE_URL="$seeder_url" npm run --silent db:backfill 2>&1 | quiet | tee "$out/first.txt"
  echo "第一次補資料執行了 $((SECONDS - started)) 秒"
  check snapshot "$out/after-first.json"
  check grow "$out/before.json" "$out/after-first.json"
  check history
  grep -q '使用者已改動案件' "$out/first.txt" || { echo "失敗：沒有回報略過使用者改動過的案件" >&2; exit 1; }
  grep -q '示範刊登的照片：使用者已改動：1' "$out/first.txt" || { echo "失敗：沒有回報略過使用者動過照片的示範刊登" >&2; exit 1; }
  grep -q '^示範刊登的狀態：公開 ' "$out/first.txt" || { echo "失敗：沒有輸出示範刊登的狀態" >&2; exit 1; }
  check listings
  check rows "$out/rows-first.json"
  if [ "$mode" = sandbox ]; then check kept "$out/rows-before.json" "$out/rows-first.json"; fi
  DATABASE_URL="$seeder_url" DOTTEDSIGN_API_BASE="http://127.0.0.1:$DS_PORT" "${NODE[@]}" scripts/demo-backfill/check.mjs verify
  # 檢查本身（取簽署連結、驗證稽核鏈）可能寫稽核事件，所以第二次的比對基準在檢查之後再記
  check snapshot "$out/after-first.json"
  local calls_first
  calls_first="$(stats)"
  echo "沙盒收到的呼叫（第一次補資料之後）：$calls_first"

  banner "$mode C. 第二次補資料：沒有要補的項目，沒有任何寫入"
  started=$SECONDS
  env "${DS_ENV[@]}" DATABASE_URL="$seeder_url" npm run --silent db:backfill 2>&1 | quiet | tee "$out/second.txt"
  echo "第二次補資料執行了 $((SECONDS - started)) 秒"
  grep -qx '沒有要補的項目' "$out/second.txt" || { echo "失敗：第二次沒有回報「沒有要補的項目」" >&2; exit 1; }
  check snapshot "$out/after-second.json"
  check same "$out/after-first.json" "$out/after-second.json"
  check rows "$out/rows-second.json"
  cmp -s "$out/rows-first.json" "$out/rows-second.json" || { echo "失敗：第二次改了既有列的內容" >&2; exit 1; }
  echo "通過：第二次之後每一列的內容都相同"
  # 第二次之前的 verify 取過簽署連結（stats.links 會增加），建立與作廢的次數不得再增加
  node -e "const a=JSON.parse(process.argv[1]); fetch('http://127.0.0.1:$DS_PORT/__stats').then(r=>r.json()).then(b=>{ if(a.created!==b.created||a.voided!==b.voided){console.error('失敗：第二次又向沙盒建立或作廢了任務');process.exit(1)} console.log('通過：第二次沒有向沙盒建立或作廢任務') })" "$calls_first"
}

rehearse mock
rehearse sandbox

banner "輸出的檢查：只有筆數與類別"
if grep -qE '@|[0-9A-HJKMNP-TV-Z]{26}' "$WORK"/*/first.txt "$WORK"/*/second.txt; then echo "失敗：輸出含 email 或 ID" >&2; exit 1; fi
echo "通過：輸出沒有 email 或 ID"
echo
echo "演練全部完成"
