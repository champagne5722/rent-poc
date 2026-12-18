#!/usr/bin/env bash
# 從 reset-demo.sh 做的備份還原示範站資料庫（#860 的回復步驟）。會先永久刪除目前的資料庫，所以必須帶 --confirm-wipe。
# 還原後逐表比對筆數與物件數。角色（app_owner、app_rw 等）屬於整個伺服器，清空資料庫時不會被刪，這裡不重建。
# 環境變數：DEMO_ADMIN_URL（必填）、RESET_MODE（sql 或 cloudsql）、PROJECT、SQL_INSTANCE、PG_TOOLS，意義同 reset-demo.sh。
# 用法：scripts/demo-reset/restore-backup.sh --backup-dir <目錄> --confirm-wipe <資料庫名稱>
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOOLS="$ROOT/scripts/demo-reset"
# shellcheck source=common.sh
source "$TOOLS/common.sh"

BACKUP_DIR=""
CONFIRM_WIPE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --backup-dir) BACKUP_DIR="${2:-}"; shift 2 ;;
    --confirm-wipe) CONFIRM_WIPE="${2:-}"; shift 2 ;;
    *) die "未知的參數：$1" ;;
  esac
done
RESET_MODE="${RESET_MODE:-sql}"
SQL_INSTANCE="${SQL_INSTANCE:-rent-poc-demo-pg}"
PG_TOOLS="${PG_TOOLS:-auto}"
: "${DEMO_ADMIN_URL:?缺少環境變數 DEMO_ADMIN_URL}"
[ -n "$BACKUP_DIR" ] || die "缺少 --backup-dir"
DB_NAME="$(urlf "$DEMO_ADMIN_URL" db)"
node "$TOOLS/url-tool.mjs" confirm-wipe "$DB_NAME" "$CONFIRM_WIPE" || exit 64
DUMP="$BACKUP_DIR/$DB_NAME.dump"
[ -s "$DUMP" ] || die "找不到備份檔 $DUMP"
(cd "$BACKUP_DIR" && shasum -a 256 -c "$DB_NAME.dump.sha256") || die "備份檔的 SHA-256 與記錄不符，不還原"
detect_pg_tools

started=$(date +%s)
if [ "$RESET_MODE" = cloudsql ]; then
  : "${PROJECT:?RESET_MODE=cloudsql 必須設定 PROJECT}"
  gcloud sql databases delete "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet || true
  gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT"
else
  dbcheck "$(urlf "$DEMO_ADMIN_URL" with-db postgres)" recreate-db "$DB_NAME"
fi
LOG="$BACKUP_DIR/restore-back.log"
pg_tool pg_restore "$DEMO_ADMIN_URL" < "$DUMP" > "$LOG" 2>&1 || true
if grep -qi 'error' "$LOG"; then echo "還原出現錯誤（$LOG）：" >&2; grep -i 'error' "$LOG" | head -10 >&2; exit 1; fi
dbcheck "$DEMO_ADMIN_URL" row-counts "$BACKUP_DIR/row-counts-after-restore.tsv"
dbcheck "$DEMO_ADMIN_URL" compare "$BACKUP_DIR/row-counts-source.tsv" "$BACKUP_DIR/row-counts-after-restore.tsv"
echo "已還原 $DB_NAME，耗時 $(( $(date +%s) - started )) 秒。接著恢復排程並部署回原本的版本（見 docs/demo-reset-runbook.md）。"
