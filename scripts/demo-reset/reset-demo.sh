#!/usr/bin/env bash
# 示範站清空並換成新版的總指揮腳本（#860，ADR-0111 決議 6）。
#
# 階段（每步失敗就停，並印出還原方法）：
#   preflight  確認連線身分讀得到全部資料、工具與依賴都在
#   pause      暫停 Cloud Scheduler 的 5 個 job（只在 RESET_MODE=cloudsql）
#   backup     pg_dump 自訂格式、每表筆數、檔案儲存區的清單（不刪任何舊檔）；cloudsql 另建一份整台備份
#   verify     把備份還原到另一個資料庫，逐表比對筆數與物件數。不符就停，不清空
#   wipe       刪除並重建資料庫。只有帶 --confirm-wipe <資料庫名稱> 才會做
#   migrate    套用新的基準 migration
#   seeder     建 demo_seeder 角色（scripts/db/create-demo-seeder.mjs，PR 907；沒有時略過並提醒）
#   seed       跑示範資料（預設 npm run db:seed-mock）
#   smoke      資料庫層冒煙；有 SMOKE_BASE_URL 時加打 /api/health
#   resume     恢復 Cloud Scheduler（只在 RESET_MODE=cloudsql）
#
# 沒有 --confirm-wipe 時，做完 verify 就停（備份已驗證，沒有清空），exit 0。
#
# 連線字串只從環境變數讀，不寫進 repo、不印出：
#   DEMO_ADMIN_URL    必填。示範站資料庫的管理者連線，資料庫名稱是要清空的那一個（Cloud SQL 經 Auth Proxy）
#   APP_RW_URL        必填。同一個資料庫的 app_rw 連線，冒煙用，沒有 demo_seeder 時也用它跑種子
#   VERIFY_ADMIN_URL  必填。用來驗證還原的本機伺服器的管理者連線（建議本機 PostgreSQL 18）
#   APP_OWNER_URL     選填。有就用 app_owner 重跑 migration，確認沒有待執行的項目
#   DEMO_SEEDER_PASSWORD  選填。有且 create-demo-seeder.mjs 存在時，種子用 demo_seeder 登入跑；跑完立刻收回登入能力
#   RESET_MODE        sql（預設，本機演練）或 cloudsql（真示範站，用 gcloud 刪建資料庫、暫停排程）
#   PROJECT、SQL_INSTANCE（預設 rent-poc-demo-pg）、REGION（預設 asia-east1）  cloudsql 才用
#   FILES_LOCAL_DIR   選填。本機演練的檔案儲存目錄，只列清單
#   SEED_SCRIPT       預設 db:seed-mock
#   SMOKE_REQUIRED_KINDS  冒煙要求有案件的業務，逗號分隔，預設五種全要（lease、management、master_lease、sublease、letting_mandate）
#   SMOKE_BASE_URL、SMOKE_BASIC_AUTH（user:password）  選填。對已部署的服務打 /api/health
#   BACKUP_ROOT       預設 <repo>/.scratch/demo-reset（.scratch 不進版本控管）
#   PG_TOOLS          local、docker 或 auto（預設）。auto：本機 pg_dump 版本 >= 18 用本機，否則用 docker 的 postgres:18
#   SCHEDULER_WAIT_SECONDS  暫停排程後等待秒數，預設 cloudsql 120、sql 0
#   KEEP_VERIFY_DB=1  驗證完保留還原用的暫存資料庫
#
# 用法：scripts/demo-reset/reset-demo.sh [--confirm-wipe <資料庫名稱>] [--backup-dir <目錄>]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOOLS="$ROOT/scripts/demo-reset"
# shellcheck source=common.sh
source "$TOOLS/common.sh"
CONFIRM_WIPE=""
BACKUP_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --confirm-wipe) CONFIRM_WIPE="${2:-}"; shift 2 ;;
    --backup-dir) BACKUP_DIR="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,38p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知的參數：$1" >&2; exit 64 ;;
  esac
done

RESET_MODE="${RESET_MODE:-sql}"
SQL_INSTANCE="${SQL_INSTANCE:-rent-poc-demo-pg}"
REGION="${REGION:-asia-east1}"
SEED_SCRIPT="${SEED_SCRIPT:-db:seed-mock}"
PG_TOOLS="${PG_TOOLS:-auto}"
SCHEDULER_JOBS="drain-inbox drain-outbox scan-timers anchor-audit verify-audit"
BACKUP_ROOT="${BACKUP_ROOT:-$ROOT/.scratch/demo-reset}"

: "${DEMO_ADMIN_URL:?缺少環境變數 DEMO_ADMIN_URL}"
: "${APP_RW_URL:?缺少環境變數 APP_RW_URL}"
: "${VERIFY_ADMIN_URL:?缺少環境變數 VERIFY_ADMIN_URL}"
case "$RESET_MODE" in sql) ;; cloudsql) : "${PROJECT:?RESET_MODE=cloudsql 必須設定 PROJECT}" ;; *) die "RESET_MODE 只能是 sql 或 cloudsql" ;; esac


DB_NAME="$(urlf "$DEMO_ADMIN_URL" db)"
VERIFY_DB="${DB_NAME}_restore_check"
MAINT_URL="$(urlf "$DEMO_ADMIN_URL" with-db postgres)"
VERIFY_MAINT_URL="$(urlf "$VERIFY_ADMIN_URL" with-db postgres)"
VERIFY_DB_URL="$(urlf "$VERIFY_ADMIN_URL" with-db "$VERIFY_DB")"
[ "$DB_NAME" != "postgres" ] || die "DEMO_ADMIN_URL 必須指向示範站的資料庫，不能是 postgres"

# 確認的名稱不對時，在動任何東西之前就停
if [ -n "$CONFIRM_WIPE" ]; then
  node "$TOOLS/url-tool.mjs" confirm-wipe "$DB_NAME" "$CONFIRM_WIPE" || exit 64
fi

if [ -z "$BACKUP_DIR" ]; then BACKUP_DIR="$BACKUP_ROOT/$(date -u +%Y%m%dT%H%M%SZ)"; fi
umask 077
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

STAGE="preflight"
PAUSED=0
SUMMARY=""
note_time() { SUMMARY="${SUMMARY}$(printf '%-10s %6s 秒  %s' "$1" "$2" "$3")"$'\n'; }

on_exit() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    echo >&2
    echo "========== 失敗（結束碼 $code）==========" >&2
    URL_IN="" node "$TOOLS/url-tool.mjs" hints "$STAGE" "$BACKUP_DIR" "$DB_NAME" >&2 || true
    case "$STAGE" in preflight|pause|backup|verify)
      if [ "$PAUSED" = 1 ]; then echo "資料庫沒有清空，自動恢復排程。" >&2; scheduler resume >&2 || echo "恢復排程失敗，請手動執行 runbook 的「恢復排程」" >&2; fi ;;
    esac
    [ -z "$SUMMARY" ] || { echo "已完成的階段：" >&2; printf '%s' "$SUMMARY" >&2; }
  fi
}
trap on_exit EXIT

run_stage() { # run_stage <階段> <說明> <函式>
  STAGE="$1"
  local started ended
  echo
  echo "== [$1] $2"
  started=$(date +%s)
  "$3"
  ended=$(date +%s)
  note_time "$1" "$((ended - started))" "$2"
}

# ---------------------------------------------------------------------------

stage_preflight() {
  detect_pg_tools
  echo "PostgreSQL 工具：$([ "$USE_DOCKER_TOOLS" = 1 ] && echo 'docker 的 postgres:18' || echo '本機')"
  [ "$RESET_MODE" = sql ] || command -v gcloud >/dev/null 2>&1 || die "找不到 gcloud"
  echo "示範站資料庫：$DB_NAME（模式 $RESET_MODE）；備份目錄：$BACKUP_DIR"
  dbcheck "$DEMO_ADMIN_URL" preflight
  dbcheck "$VERIFY_ADMIN_URL" preflight >/dev/null || die "驗證用的伺服器連不上或權限不足（VERIFY_ADMIN_URL）"
  if [ -f "$ROOT/scripts/db/create-demo-seeder.mjs" ]; then echo "demo_seeder 建立腳本：有"; else echo "注意：沒有 scripts/db/create-demo-seeder.mjs（依賴 PR 907）。seeder 階段會略過，種子改用 app_rw 跑"; fi
  [ -d "$ROOT/node_modules/pg" ] || die "缺少 node_modules，先執行 npm install --prefer-offline --ignore-scripts --no-audit --no-fund"
}

stage_pause() {
  scheduler pause
  [ "$RESET_MODE" != cloudsql ] || PAUSED=1
  local wait="${SCHEDULER_WAIT_SECONDS:-$([ "$RESET_MODE" = cloudsql ] && echo 120 || echo 0)}"
  if [ "$wait" -gt 0 ]; then echo "等 $wait 秒讓連線池的閒置連線關閉"; sleep "$wait"; fi
}

stage_backup() {
  local dump="$BACKUP_DIR/$DB_NAME.dump"
  if [ "$RESET_MODE" = cloudsql ]; then
    echo "建立 Cloud SQL 整台備份（還原方法二的來源）"
    gcloud sql backups create --instance "$SQL_INSTANCE" --project "$PROJECT" --description "demo-reset-860 $(date -u +%Y%m%dT%H%M%SZ)"
    gcloud sql backups list --instance "$SQL_INSTANCE" --project "$PROJECT" --limit 1 > "$BACKUP_DIR/cloudsql-backup.txt"
    cat "$BACKUP_DIR/cloudsql-backup.txt"
  fi
  echo "pg_dump 自訂格式 → $dump"
  pg_tool pg_dump "$DEMO_ADMIN_URL" -Fc > "$dump"
  [ -s "$dump" ] || { echo "備份檔是空的" >&2; return 1; }
  (cd "$BACKUP_DIR" && shasum -a 256 "$DB_NAME.dump" > "$DB_NAME.dump.sha256")
  echo "大小：$(du -h "$dump" | cut -f1)（$(wc -c < "$dump" | tr -d ' ') bytes）；SHA-256：$(cut -d' ' -f1 "$dump.sha256")"
  dbcheck "$DEMO_ADMIN_URL" row-counts "$BACKUP_DIR/row-counts-source.tsv"
  write_file_manifest
}

write_file_manifest() {
  local manifest="$BACKUP_DIR/files-manifest.txt"
  if [ "$RESET_MODE" = cloudsql ]; then
    gcloud storage ls -l -r "gs://$PROJECT-files-signed" "gs://$PROJECT-files-general" > "$manifest"
    echo "檔案儲存區清單（只列清單，舊檔一個都沒有刪）→ $manifest"
    tail -n 3 "$manifest"
  elif [ -n "${FILES_LOCAL_DIR:-}" ] && [ -d "$FILES_LOCAL_DIR" ]; then
    (cd "$FILES_LOCAL_DIR" && find . -type f -exec wc -c {} + | sed '$d' | sort -k2) > "$manifest"
    echo "檔案儲存區清單（本機目錄，只列清單）：$(wc -l < "$manifest" | tr -d ' ') 個檔案，$(awk '{s+=$1} END {print s+0}' "$manifest") bytes → $manifest"
  else
    echo "沒有指定檔案儲存區（FILES_LOCAL_DIR），清單為空" | tee "$manifest"
  fi
}

stage_verify() {
  local dump="$BACKUP_DIR/$DB_NAME.dump"
  (cd "$BACKUP_DIR" && shasum -a 256 -c "$DB_NAME.dump.sha256" >/dev/null) || { echo "備份檔的 SHA-256 與記錄不符" >&2; return 1; }
  dbcheck "$VERIFY_ADMIN_URL" ensure-roles
  dbcheck "$VERIFY_MAINT_URL" recreate-db "$VERIFY_DB"
  echo "還原到 $VERIFY_DB（另一個資料庫）"
  local log="$BACKUP_DIR/restore.log"
  pg_tool pg_restore "$VERIFY_DB_URL" < "$dump" > "$log" 2>&1 || true
  local errors
  errors="$(grep -ci 'error' "$log" || true)"
  if [ "$errors" -gt 0 ] && [ "${ALLOW_RESTORE_ERRORS:-0}" != 1 ]; then
    echo "還原出現 $errors 行錯誤（$log）：" >&2
    grep -i 'error' "$log" | head -10 >&2
    [ "${KEEP_VERIFY_DB:-0}" = 1 ] || dbcheck "$VERIFY_MAINT_URL" drop-db "$VERIFY_DB" >/dev/null
    return 1
  fi
  dbcheck "$VERIFY_DB_URL" row-counts "$BACKUP_DIR/row-counts-restored.tsv"
  local rc=0
  dbcheck "$VERIFY_DB_URL" compare "$BACKUP_DIR/row-counts-source.tsv" "$BACKUP_DIR/row-counts-restored.tsv" || rc=$?
  [ "${KEEP_VERIFY_DB:-0}" = 1 ] || dbcheck "$VERIFY_MAINT_URL" drop-db "$VERIFY_DB" >/dev/null
  [ "$rc" -eq 0 ] || return "$rc"
  echo "備份已驗證能還原，筆數與物件數相符。"
}

stage_wipe() {
  node "$TOOLS/url-tool.mjs" confirm-wipe "$DB_NAME" "$CONFIRM_WIPE" \
    || { echo "備份已驗證，但沒有清空資料庫。確認要清空時加上 --confirm-wipe $DB_NAME 重跑。" >&2; return 1; }
  echo "即將永久刪除 $DB_NAME 的全部資料（含稽核紀錄）。備份：$BACKUP_DIR"
  if [ "$RESET_MODE" = cloudsql ]; then
    gcloud sql databases delete "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet
    gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT"
  else
    dbcheck "$MAINT_URL" recreate-db "$DB_NAME"
  fi
}

stage_migrate() {
  cd "$ROOT"
  DATABASE_URL="$DEMO_ADMIN_URL" npm run --silent db:migrate | tail -n 3
  local recorded files
  recorded="$(dbcheck "$DEMO_ADMIN_URL" migrations-count)"
  files="$(find "$ROOT/db/migrations" -name '[0-9][0-9][0-9][0-9]_*.sql' | wc -l | tr -d ' ')"
  [ "$recorded" = "$files" ] || { echo "migration 紀錄 $recorded 筆，檔案 $files 個，不相等" >&2; return 1; }
  echo "migration 紀錄 $recorded 筆，與檔案數相同"
  if [ -n "${APP_OWNER_URL:-}" ]; then
    local rerun
    rerun="$(DATABASE_URL="$APP_OWNER_URL" npm run --silent db:migrate)"
    echo "$rerun" | grep -q '沒有待執行的 migration' || { echo "app_owner 重跑 migration 時還有待執行的項目：$rerun" >&2; return 1; }
    echo "app_owner 重跑 migration：沒有待執行的項目"
  fi
}

SEEDER_READY=0
stage_seeder() {
  if [ ! -f "$ROOT/scripts/db/create-demo-seeder.mjs" ]; then
    echo "略過：scripts/db/create-demo-seeder.mjs 不存在。依賴 PR 907，合併後這一步才會執行。"
    return 0
  fi
  cd "$ROOT"
  ADMIN_DATABASE_URL="$DEMO_ADMIN_URL" DEMO_SEEDER_PASSWORD="${DEMO_SEEDER_PASSWORD:-}" node scripts/db/create-demo-seeder.mjs
  [ -z "${DEMO_SEEDER_PASSWORD:-}" ] || SEEDER_READY=1
}

stage_seed() {
  cd "$ROOT"
  local seed_url="$APP_RW_URL"
  if [ "$SEEDER_READY" = 1 ]; then seed_url="$(urlf "$APP_RW_URL" with-creds demo_seeder "$DEMO_SEEDER_PASSWORD")"; echo "種子身分：demo_seeder"; else echo "種子身分：app_rw"; fi
  local rc=0
  DATABASE_URL="$seed_url" npm run --silent "$SEED_SCRIPT" > "$BACKUP_DIR/seed-output.txt" 2>&1 || rc=$?
  if [ "$SEEDER_READY" = 1 ]; then dbcheck "$DEMO_ADMIN_URL" lock-seeder; fi
  tail -n 8 "$BACKUP_DIR/seed-output.txt"
  [ "$rc" -eq 0 ] || { echo "種子失敗（完整輸出在 $BACKUP_DIR/seed-output.txt）" >&2; return "$rc"; }
}

stage_smoke() {
  cd "$ROOT"
  DATABASE_URL="$APP_RW_URL" node "$TOOLS/smoke-checks.mjs"
  if [ -n "${SMOKE_BASE_URL:-}" ]; then
    local code
    code="$(printf 'user = "%s"\n' "${SMOKE_BASIC_AUTH:-}" | curl -s -K - -o /dev/null -w '%{http_code}' "$SMOKE_BASE_URL/api/health" || true)"
    [ "$code" = 200 ] || { echo "/api/health 回 $code，預期 200" >&2; return 1; }
    echo "通過：/api/health 回 200"
  else
    echo "略過 HTTP 檢查（沒有 SMOKE_BASE_URL）。部署新版後，用 deploy 的 /api/health 與登入確認"
  fi
}

stage_resume() { scheduler resume; PAUSED=0; }

# ---------------------------------------------------------------------------

run_stage preflight "檢查連線身分、工具與依賴" stage_preflight
run_stage pause "暫停排程" stage_pause
run_stage backup "備份資料庫、每表筆數與檔案清單" stage_backup
run_stage verify "還原到另一個資料庫並比對筆數" stage_verify

if [ -z "$CONFIRM_WIPE" ]; then
  echo
  echo "備份已驗證，沒有清空資料庫（沒有 --confirm-wipe）。要繼續請加上 --confirm-wipe $DB_NAME 重跑。"
  scheduler resume; PAUSED=0
  printf '\n耗時：\n%s' "$SUMMARY"
  exit 0
fi

run_stage wipe "清空資料庫（永久刪除）" stage_wipe
run_stage migrate "套用新的基準 migration" stage_migrate
run_stage seeder "建立 demo_seeder 角色" stage_seeder
run_stage seed "建立示範資料" stage_seed
run_stage smoke "冒煙測試" stage_smoke
run_stage resume "恢復排程" stage_resume

printf '\n全部完成。耗時：\n%s' "$SUMMARY" | tee "$BACKUP_DIR/summary.txt"
echo "備份與紀錄在 $BACKUP_DIR（不進版本控管，請保留到使用者同意刪除）"
