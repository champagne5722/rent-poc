#!/usr/bin/env bash
# 從 reset-demo.sh 做的備份還原示範站資料庫（#860 的回復步驟）。會先永久刪除目前的資料庫，所以必須帶 --confirm-wipe。
# 用的是 common.sh 的 restore_and_verify，和 reset-demo.sh 的還原驗證同一個函式：pg_restore 看結束碼（--exit-on-error），
# 還原後比對筆數與物件數、擁有者與權限、sequence 值、pg_restore -l 項目數，全部相符才恢復網站寫入。
# 角色（app_owner、app_rw 等）屬於整個伺服器，清空資料庫時不會被刪，這裡不重建。
# 環境變數：RESET_MODE（必填，sql 或 cloudsql）、DEMO_ADMIN_URL（必填）、PROJECT、SQL_INSTANCE、PG_TOOLS，意義同 reset-demo.sh。
# 備份目錄的 target.txt 必須等於這次的確認字串：不能把 A 的備份還原到 B。目標庫不存在也能還原（會先建立）。
# 受限身分做的備份（沒有 .dump，退路是 Cloud SQL 整台備份）不能用這支腳本，它會印出整台備份的還原方法並停下。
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
# 備份屬於哪個目標由 reset-demo.sh 寫在 target.txt。目標不同就停，在連線之前
node "$TOOLS/url-tool.mjs" check-backup-target "$BACKUP_DIR/target.txt" "$CONFIRM_TOKEN" || exit 64
DUMP="$BACKUP_DIR/$DB_NAME.dump"
# 受限身分（Cloud SQL 的 postgres）做的備份沒有 pg_dump 檔，只有匯出檔與整台備份。這支腳本不能用：退路是整台備份，會覆蓋整個執行個體，由使用者同意後手動執行
if [ ! -e "$DUMP" ] && [ -s "$BACKUP_DIR/cloudsql-backup.txt" ] && [ -s "$BACKUP_DIR/$DB_NAME.export.sql" ]; then
  echo "這份備份是受限身分做的，沒有 pg_dump 檔，restore-backup.sh 不能還原它。照下面的方法用 Cloud SQL 整台備份還原：" >&2
  URL_IN="" node "$TOOLS/url-tool.mjs" hints migrate "$BACKUP_DIR" "$DB_NAME" "$CONFIRM_TOKEN" "$RESET_MODE" "$PROJECT" "$SQL_INSTANCE" 1 >&2
  exit 64
fi
[ -s "$DUMP" ] || die "找不到備份檔 $DUMP"
for f in row-counts-source.tsv fingerprint-source.tsv toc-count-source.txt; do [ -s "$BACKUP_DIR/$f" ] || die "備份目錄缺少 ${f}，無法比對還原結果"; done
(cd "$BACKUP_DIR" && shasum -a 256 -c "$DB_NAME.dump.sha256") || die "備份檔的 SHA-256 與記錄不符，不還原"
detect_pg_tools

# 連線端必須和模式相符；cloudsql 模式再核對連線端就是 PROJECT 與 SQL_INSTANCE 指定的執行個體。
# 目標庫可能已被刪掉（刪庫之後、建庫之前失敗），所以一律連 postgres 維護庫，不要求目標庫存在
kind="$(dbcheck "$MAINT_URL" server-kind)"
node "$TOOLS/url-tool.mjs" check-mode "$RESET_MODE" "$kind" || exit 64
if [ "$RESET_MODE" = cloudsql ]; then command -v gcloud >/dev/null 2>&1 || die "找不到 gcloud"; check_cloudsql_target "$MAINT_URL" || exit 64; fi

started=$(date +%s)
quiesce_site   # 還原期間網站不能寫入。這個步驟可重複執行
recreate_db "$DB_NAME"   # 目標庫存在就先刪，不存在就直接建
if ! restore_and_verify "$DUMP" "$DEMO_ADMIN_URL" back; then
  echo "還原或比對失敗。網站寫入（app_rw 登入）維持停止。處理前先看 $BACKUP_DIR/restore-back.log。" >&2
  exit 1
fi
unquiesce_site
# 清空到一半的標記：它記的就是這個備份目錄時，還原成功後撤掉，之後才能重跑
MARKER_FILE="$(dirname "$BACKUP_DIR")/WIPE-IN-PROGRESS.txt"
if [ -f "$MARKER_FILE" ] && [ "$(head -n 1 "$MARKER_FILE")" = "$BACKUP_DIR" ]; then rm -f "$MARKER_FILE"; echo "已撤掉 $MARKER_FILE"; fi
echo "已還原 ${DB_NAME}，耗時 $(( $(date +%s) - started )) 秒，全部比對相符，網站寫入已恢復。接著恢復排程並部署回原本的版本（見 docs/demo-reset-runbook.md）。"
