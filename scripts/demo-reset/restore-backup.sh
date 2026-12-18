#!/usr/bin/env bash
# 從 reset-demo.sh 做的備份還原示範站資料庫（#860 的回復步驟）。會先永久刪除目前的資料庫，所以必須帶 --confirm-wipe。
# 用的是 common.sh 的 restore_and_verify，和 reset-demo.sh 的還原驗證同一個函式：pg_restore 看結束碼（--exit-on-error），
# 還原後比對筆數與物件數、擁有者與權限、sequence 值、pg_restore -l 項目數，全部相符才恢復網站寫入。
# 角色（app_owner、app_rw 等）屬於整個伺服器，清空資料庫時不會被刪，這裡不重建。
# 環境變數：RESET_MODE（必填，sql 或 cloudsql）、DEMO_ADMIN_URL（必填）、PROJECT、SQL_INSTANCE、PG_TOOLS，意義同 reset-demo.sh。
# 用法：scripts/demo-reset/restore-backup.sh --backup-dir <目錄> --confirm-wipe <確認字串>
#   確認字串：cloudsql 是 <專案>/<執行個體>/<資料庫>，sql 是 <主機>/<資料庫>（reset-demo.sh 失敗時會印出完整指令）
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOOLS="$ROOT/scripts/demo-reset"
# shellcheck source=common.sh
source "$TOOLS/common.sh"

BACKUP_DIR=""
CONFIRM_WIPE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --backup-dir) BACKUP_DIR="$(abspath "${2:-}")"; shift 2 ;;
    --confirm-wipe) CONFIRM_WIPE="${2:-}"; shift 2 ;;
    *) die "未知的參數：$1" ;;
  esac
done
RESET_MODE="${RESET_MODE:-}"
node "$TOOLS/url-tool.mjs" check-reset-mode "$RESET_MODE" || exit 64
SQL_INSTANCE="${SQL_INSTANCE:-rent-poc-demo-pg}"
PG_TOOLS="${PG_TOOLS:-auto}"
: "${DEMO_ADMIN_URL:?缺少環境變數 DEMO_ADMIN_URL}"
if [ "$RESET_MODE" = cloudsql ]; then : "${PROJECT:?RESET_MODE=cloudsql 必須設定 PROJECT}"; else PROJECT="${PROJECT:-}"; fi
[ -n "$BACKUP_DIR" ] || die "缺少 --backup-dir"
DB_NAME="$(urlf "$DEMO_ADMIN_URL" db)"
[ -n "$DB_NAME" ] || die "DEMO_ADMIN_URL 沒有資料庫名稱"
[ "$DB_NAME" != "postgres" ] || die "DEMO_ADMIN_URL 必須指向示範站的資料庫，不能是 postgres"
MAINT_URL="$(urlf "$DEMO_ADMIN_URL" with-db postgres)"
CONFIRM_TOKEN="$(node "$TOOLS/url-tool.mjs" token "$RESET_MODE" "$PROJECT" "$SQL_INSTANCE" "$(urlf "$DEMO_ADMIN_URL" host)" "$DB_NAME")"
node "$TOOLS/url-tool.mjs" confirm-wipe "$CONFIRM_TOKEN" "$CONFIRM_WIPE" || exit 64
DUMP="$BACKUP_DIR/$DB_NAME.dump"
[ -s "$DUMP" ] || die "找不到備份檔 $DUMP"
for f in row-counts-source.tsv fingerprint-source.tsv toc-count-source.txt; do [ -s "$BACKUP_DIR/$f" ] || die "備份目錄缺少 $f，無法比對還原結果"; done
(cd "$BACKUP_DIR" && shasum -a 256 -c "$DB_NAME.dump.sha256") || die "備份檔的 SHA-256 與記錄不符，不還原"
detect_pg_tools

# 連線端必須和模式相符；cloudsql 模式再核對連線端就是 PROJECT 與 SQL_INSTANCE 指定的執行個體
kind="$(dbcheck "$DEMO_ADMIN_URL" server-kind)"
node "$TOOLS/url-tool.mjs" check-mode "$RESET_MODE" "$kind" || exit 64
if [ "$RESET_MODE" = cloudsql ]; then command -v gcloud >/dev/null 2>&1 || die "找不到 gcloud"; check_cloudsql_target || exit 64; fi

started=$(date +%s)
quiesce_site   # 還原期間網站不能寫入。這個步驟可重複執行
if [ "$RESET_MODE" = cloudsql ]; then
  gcloud sql databases delete "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet || true
  gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE" --project "$PROJECT"
else
  dbcheck "$MAINT_URL" recreate-db "$DB_NAME"
fi
if ! restore_and_verify "$DUMP" "$DEMO_ADMIN_URL" back; then
  echo "還原或比對失敗。網站寫入（app_rw 登入）維持停止。處理前先看 $BACKUP_DIR/restore-back.log。" >&2
  exit 1
fi
unquiesce_site
echo "已還原 $DB_NAME，耗時 $(( $(date +%s) - started )) 秒，全部比對相符，網站寫入已恢復。接著恢復排程並部署回原本的版本（見 docs/demo-reset-runbook.md）。"
