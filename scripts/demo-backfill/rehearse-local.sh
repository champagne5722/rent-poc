#!/usr/bin/env bash
# 補示範資料的本機演練（#1091）。全部在本機：一個一次性的 PostgreSQL 18 容器、一個假的點點簽沙盒（127.0.0.1）。
# 絕不連線真正的示範站，也不碰真的點點簽沙盒。
#
# 演練內容：
#   A. 建「舊版示範站」：模擬簽署服務商、前一天建的、沒有驗收專用組織；另建使用者自己的帳號與組織
#   B. 跑補資料程式：簽署中的文件都改成點點簽任務、取得得到沙盒連結、驗收專用組織存在、稽核鏈驗證通過、
#      沒有任何筆數減少、使用者自己的組織完全不變
#   C. 跑第二次：輸出「沒有要補的項目」，每個組織每張表與稽核鏈的筆數完全相同，不再向沙盒建任務
#
# 前提：Docker 已啟動、postgres:18 映像已存在、node_modules 已安裝。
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
WORK="$(mktemp -d "${TMPDIR:-/tmp}/demo-backfill-rehearsal.XXXXXX")"
case "$WORK" in "$ROOT"|"$ROOT"/*) echo "暫存目錄不得在 repo 之內" >&2; exit 65 ;; esac
mkdir -p "$WORK/files/signed" "$WORK/files/general"
if grep -qx "$NAME" <<<"$(docker ps -a --format '{{.Names}}')"; then echo "容器 $NAME 已存在，停止（不碰別人的容器）" >&2; exit 65; fi

DS_PID=""
cleanup() {
  if [ -n "$DS_PID" ]; then kill "$DS_PID" 2>/dev/null || true; wait "$DS_PID" 2>/dev/null || true; fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  echo "已清掉容器與暫存目錄"
}
trap cleanup EXIT

docker run -d --name "$NAME" -p "127.0.0.1:$PG_PORT:5432" -e POSTGRES_PASSWORD="$ADMIN_PW" postgres:18 >/dev/null
for _ in $(seq 1 90); do docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2
docker exec "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE rentpoc"
ADMIN_URL="postgres://postgres:$ADMIN_PW@127.0.0.1:$PG_PORT/rentpoc"
SEEDER_URL="postgres://demo_seeder:$SEEDER_PW@127.0.0.1:$PG_PORT/rentpoc"
export FILE_STORE=local FILES_LOCAL_DIR="$WORK/files"

banner() { echo; echo "################ $* ################"; }
stats() { curl -s "http://127.0.0.1:$DS_PORT/__stats"; }

banner "準備：migration、種子角色、假的點點簽沙盒"
DATABASE_URL="$ADMIN_URL" npm run --silent db:migrate | tail -n 1
ADMIN_DATABASE_URL="$ADMIN_URL" DEMO_SEEDER_PASSWORD="$SEEDER_PW" node scripts/db/create-demo-seeder.mjs
node scripts/demo-backfill/fake-dottedsign.mjs "$DS_PORT" &
DS_PID=$!
for _ in $(seq 1 20); do curl -s "http://127.0.0.1:$DS_PORT/__stats" >/dev/null 2>&1 && break; sleep 0.5; done

banner "A. 建舊版示範站與使用者自己的帳號與組織"
DATABASE_URL="$SEEDER_URL" node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/demo-backfill/old-seed.mjs 2>&1 | grep -v 'mailer:log\|^平台已比對\|^$' | tail -n 5
ADMIN_URL="$ADMIN_URL" node scripts/demo-backfill/check.mjs snapshot "$WORK/before.json"
echo "沙盒收到的呼叫（補資料之前）：$(stats)"

banner "B. 第一次補資料"
DATABASE_URL="$SEEDER_URL" DOTTEDSIGN_CLIENT_ID=rehearsal DOTTEDSIGN_CLIENT_SECRET=rehearsal DOTTEDSIGN_API_BASE="http://127.0.0.1:$DS_PORT" \
  npm run --silent db:backfill 2>&1 | grep -v 'mailer:log\|^平台已比對\|^$' | tee "$WORK/first.txt"
ADMIN_URL="$ADMIN_URL" node scripts/demo-backfill/check.mjs snapshot "$WORK/after-first.json"
ADMIN_URL="$ADMIN_URL" node scripts/demo-backfill/check.mjs grow "$WORK/before.json" "$WORK/after-first.json"
DATABASE_URL="$SEEDER_URL" DOTTEDSIGN_API_BASE="http://127.0.0.1:$DS_PORT" node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/demo-backfill/check.mjs verify
# 檢查本身（取簽署連結、驗證稽核鏈）可能寫稽核事件，所以第二次的比對基準在檢查之後再記
ADMIN_URL="$ADMIN_URL" node scripts/demo-backfill/check.mjs snapshot "$WORK/after-first.json"
CALLS_FIRST="$(stats)"
echo "沙盒收到的呼叫（第一次補資料之後）：$CALLS_FIRST"

banner "C. 第二次補資料：沒有要補的項目，沒有任何寫入"
DATABASE_URL="$SEEDER_URL" DOTTEDSIGN_CLIENT_ID=rehearsal DOTTEDSIGN_CLIENT_SECRET=rehearsal DOTTEDSIGN_API_BASE="http://127.0.0.1:$DS_PORT" \
  npm run --silent db:backfill 2>&1 | grep -v 'mailer:log\|^平台已比對\|^$' | tee "$WORK/second.txt"
grep -qx '沒有要補的項目' "$WORK/second.txt" || { echo "失敗：第二次沒有回報「沒有要補的項目」" >&2; exit 1; }
ADMIN_URL="$ADMIN_URL" node scripts/demo-backfill/check.mjs snapshot "$WORK/after-second.json"
ADMIN_URL="$ADMIN_URL" node scripts/demo-backfill/check.mjs same "$WORK/after-first.json" "$WORK/after-second.json"
# 第二次之前的 verify 取過簽署連結（stats.links 會增加），建立與作廢的次數不得再增加
node -e "const a=JSON.parse(process.argv[1]); fetch('http://127.0.0.1:$DS_PORT/__stats').then(r=>r.json()).then(b=>{ if(a.created!==b.created||a.voided!==b.voided){console.error('失敗：第二次又向沙盒建立或作廢了任務');process.exit(1)} console.log('通過：第二次沒有向沙盒建立或作廢任務') })" "$CALLS_FIRST"

banner "輸出的檢查：只有筆數與類別"
if grep -qE '@|[0-9A-HJKMNP-TV-Z]{26}' "$WORK/first.txt" "$WORK/second.txt"; then echo "失敗：輸出含 email 或 ID" >&2; exit 1; fi
echo "通過：輸出沒有 email 或 ID"
echo
echo "演練全部完成"
