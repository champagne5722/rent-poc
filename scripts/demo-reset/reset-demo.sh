#!/usr/bin/env bash
# 示範站清空並換成新版的總指揮腳本（#860，ADR-0111 決議 6）。
#
# 階段（每步失敗就停，並印出還原方法）：
#   preflight  確認模式與連線端相符（RESET_MODE=cloudsql 時用 gcloud 在指定的執行個體建隨機名稱的標記資料庫，連線端看得到才算同一個，再刪掉標記）、連線身分讀得到全部資料、工具與依賴都在
#   pause      暫停 Cloud Scheduler 的 6 個 job（只在 cloudsql 模式），並停止網站寫入：app_rw 改 NOLOGIN、結束它的連線
#   backup     pg_dump 自訂格式、每表筆數、擁有者與權限、檔案儲存區的清單（不刪任何舊檔）；cloudsql 另建一份整台備份並確認 SUCCESSFUL
#   verify     把備份還原到另一個伺服器上的資料庫，比對筆數、物件數、擁有者與權限、sequence 值、pg_restore -l 項目數。不符就停，不清空
#   verify-instance  只在 cloudsql 模式：在同一個執行個體建暫存資料庫（用 gcloud sql databases create，與回復相同）再還原比對一次（驗證非超級使用者能還原），用完刪掉
#   wipe       刪除並重建資料庫。只有帶 --confirm-wipe <確認字串> 才會做
#   migrate    套用新的基準 migration
#   seeder     建 demo_seeder 角色（scripts/db/create-demo-seeder.mjs，已在 dev）
#   seed       跑示範資料（預設 npm run db:seed）；任何簽署文件保存失敗就停下，跑完恢復 app_rw 登入
#   smoke      資料庫層冒煙；有 SMOKE_BASE_URL 時加打 /api/health
#   resume     恢復 Cloud Scheduler（只在 cloudsql 模式）
#
# 沒有 --confirm-wipe 時，做完 verify 就停（備份已驗證，沒有清空），恢復網站寫入與排程後 exit 0。
# 確認字串：cloudsql 模式是 <專案>/<執行個體>/<資料庫>，sql 模式是 <主機>/<資料庫>。只打資料庫名稱會被拒絕。
#
# 連線字串只從環境變數讀，不寫進 repo、不印出：
#   RESET_MODE        必填，沒有預設值。sql（本機演練）或 cloudsql（真示範站，用 gcloud 刪建資料庫、暫停排程）。
#                     連線端是不是 Cloud SQL 由腳本偵測（有 cloudsqlsuperuser 角色），與這個值不符就停
#   DEMO_ADMIN_URL    必填。示範站資料庫的管理者連線，資料庫名稱是要清空的那一個（Cloud SQL 經 Auth Proxy，主機必須是本機）
#   APP_RW_URL        必填。同一個資料庫的 app_rw 連線，冒煙用，沒有 demo_seeder 時也用它跑種子
#   VERIFY_ADMIN_URL  必填。用來驗證還原的本機伺服器的管理者連線（建議本機 PostgreSQL 18），不得和示範站是同一個伺服器
#   APP_OWNER_URL     選填。有就用 app_owner 重跑 migration，確認沒有待執行的項目
#   DEMO_SEEDER_PASSWORD  cloudsql 模式必填（種子要寫過去的時間，app_rw 會被資料庫擋下，見 scripts/seed.mjs）；sql 模式選填。有且 create-demo-seeder.mjs 存在時，種子用 demo_seeder 登入跑；階段結束或中斷（含 Ctrl-C）都會收回登入
#   PROJECT、SQL_INSTANCE（預設 rent-poc-demo-pg）、REGION（預設 asia-east1）  cloudsql 才用，PROJECT 必填
#   FILES_LOCAL_DIR   選填。本機演練的檔案儲存目錄，只列清單
#   SEED_SCRIPT       預設 db:seed
#   SEED_FILE_STORE   種子寫檔的位置：cloudsql 模式預設 gcs，sql 模式預設 local。已簽 PDF、謄本與照片必須寫進示範站讀的 Cloud Storage（#934），寫在這台電腦時示範站讀不到。
#                     gcs 時 bucket 預設 <PROJECT>-files-signed 與 <PROJECT>-files-general（可用 GCS_BUCKET_SIGNED、GCS_BUCKET_GENERAL 覆寫），寫入用這台電腦的應用程式預設憑證
#   SEED_DOTTEDSIGN   種子帶不帶點點簽金鑰（#973）。secret-manager（cloudsql 模式預設）：從 Secret Manager 讀 dottedsign-client-id 與 dottedsign-client-secret，
#                     只經環境變數傳給種子，不印出、不寫檔，種子向點點簽沙盒建簽署中的文件。off（sql 模式預設）：不帶，種子用模擬簽署。
#                     示範站的 DOTTEDSIGN_ENABLED 是 false 時，cloudsql 模式要設 off。preflight 用 gcloud run services describe 讀 Cloud Run 服務（名稱預設 rent-poc-demo，可用 CLOUD_RUN_SERVICE 覆寫）
#                     有沒有掛載金鑰，與這個設定不一致就停。讀不到金鑰或服務也在 preflight 停下，資料庫沒動
#   SEEDER_SCRIPT     預設 <repo>/scripts/db/create-demo-seeder.mjs（測試時可換成別的腳本）
#   SMOKE_REQUIRED_KINDS  冒煙要求有案件的業務，逗號分隔，預設五種全要（lease、management、master_lease、sublease、letting_mandate）
#   SMOKE_BASE_URL、SMOKE_BASIC_AUTH（user:password）  選填。對已部署的服務打 /api/health
#   BACKUP_ROOT       預設 ~/rent-poc-backups/demo-reset（在 repo 之外）。在 worktree 內執行時必須明確指定，否則停下；指到 repo 之內也停。
#                     本次目錄已存在且不是空的也停，不覆蓋舊備份。清空到一半失敗時，備份根目錄會留 WIPE-IN-PROGRESS.txt，擋下重跑
#   PG_TOOLS          local、docker 或 auto（預設）。auto：本機 pg_dump 版本 >= 18 用本機，否則用 docker 的 postgres:18
#   SCHEDULER_WAIT_SECONDS  暫停排程後等待秒數，預設 cloudsql 120、sql 0
#   KEEP_VERIFY_DB=1  驗證完保留還原用的暫存資料庫
#   EXPORT_BUCKET     受限身分（Cloud SQL 的 postgres 沒有 superuser 與 BYPASSRLS，讀不到 FORCE RLS 的表）的備份路徑必填：Cloud SQL 匯出寫進這個 bucket 的 reset-860/ 底下。
#                     preflight 偵測到受限身分時，備份改走 gcloud sql export sql，不調整資料庫的任何權限；暫時授權執行個體的服務帳戶寫入這個 bucket，
#                     結束時（成功、失敗、中斷）撤掉並核對。受限身分得清空，退路是這一輪新建的 Cloud SQL 整台備份（匯出檔只用來抽查）：
#                     wipe 之前必須確認這一輪的整台備份是 SUCCESSFUL，而且這一輪的匯出已驗證能還原，缺任一項就停，資料不動。
#                     受限身分清空時 APP_OWNER_URL 必填（清空後管理者讀不到 control，migration 筆數改由 app_owner 讀）。見 runbook「Cloud SQL 的管理者身分」
#
# 用法：scripts/demo-reset/reset-demo.sh [--confirm-wipe <確認字串>] [--backup-dir <目錄>]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOOLS="$ROOT/scripts/demo-reset"
# shellcheck source=common.sh
source "$TOOLS/common.sh"
CONFIRM_WIPE=""
BACKUP_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --confirm-wipe) [ $# -ge 2 ] || { echo "--confirm-wipe 需要確認字串" >&2; exit 64; }; CONFIRM_WIPE="$2"; shift 2 ;;
    --backup-dir) [ $# -ge 2 ] || { echo "--backup-dir 需要目錄" >&2; exit 64; }; BACKUP_DIR="$(abspath "$2")"; shift 2 ;;
    -h|--help) sed -n '2,40p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知的參數：$1" >&2; exit 64 ;;
  esac
done

RESET_MODE="${RESET_MODE:-}"
node "$TOOLS/url-tool.mjs" check-reset-mode "$RESET_MODE" || exit 64
SQL_INSTANCE="${SQL_INSTANCE:-rent-poc-demo-pg}"
REGION="${REGION:-asia-east1}"
SEED_SCRIPT="${SEED_SCRIPT:-db:seed}"
SEED_FILE_STORE="${SEED_FILE_STORE:-$([ "$RESET_MODE" = cloudsql ] && echo gcs || echo local)}"
case "$SEED_FILE_STORE" in local|gcs) ;; *) die "SEED_FILE_STORE 只能是 local 或 gcs，目前是「${SEED_FILE_STORE}」" ;; esac
SEEDER_SCRIPT="$(abspath "${SEEDER_SCRIPT:-$ROOT/scripts/db/create-demo-seeder.mjs}")"
PG_TOOLS="${PG_TOOLS:-auto}"
SCHEDULER_JOBS="drain-inbox drain-outbox reconcile-signing scan-timers anchor-audit verify-audit"
[ -z "${FILES_LOCAL_DIR:-}" ] || FILES_LOCAL_DIR="$(abspath "$FILES_LOCAL_DIR")"

: "${DEMO_ADMIN_URL:?缺少環境變數 DEMO_ADMIN_URL}"
: "${APP_RW_URL:?缺少環境變數 APP_RW_URL}"
: "${VERIFY_ADMIN_URL:?缺少環境變數 VERIFY_ADMIN_URL}"
if [ "$RESET_MODE" = cloudsql ]; then : "${PROJECT:?RESET_MODE=cloudsql 必須設定 PROJECT}"; else PROJECT="${PROJECT:-}"; fi
if [ "$SEED_FILE_STORE" = gcs ]; then
  [ -n "$PROJECT" ] || [ -n "${GCS_BUCKET_SIGNED:-}" ] || die "SEED_FILE_STORE=gcs 必須設定 PROJECT 或 GCS_BUCKET_SIGNED、GCS_BUCKET_GENERAL"
  GCS_BUCKET_SIGNED="${GCS_BUCKET_SIGNED:-$PROJECT-files-signed}"
  GCS_BUCKET_GENERAL="${GCS_BUCKET_GENERAL:-$PROJECT-files-general}"
fi

DB_NAME="$(urlf "$DEMO_ADMIN_URL" db)"
[ -n "$DB_NAME" ] || die "DEMO_ADMIN_URL 沒有資料庫名稱。必須指向示範站的資料庫，例如 .../rentpoc"
[ "$DB_NAME" != "postgres" ] || die "DEMO_ADMIN_URL 必須指向示範站的資料庫，不能是 postgres"
VERIFY_DB="${DB_NAME}_restore_check"
MAINT_URL="$(urlf "$DEMO_ADMIN_URL" with-db postgres)"
VERIFY_MAINT_URL="$(urlf "$VERIFY_ADMIN_URL" with-db postgres)"
VERIFY_DB_URL="$(urlf "$VERIFY_ADMIN_URL" with-db "$VERIFY_DB")"
CONFIRM_TOKEN="$(node "$TOOLS/url-tool.mjs" token "$RESET_MODE" "$PROJECT" "$SQL_INSTANCE" "$(urlf "$DEMO_ADMIN_URL" host)" "$DB_NAME")"

# 確認字串不對時，在動任何東西之前就停
if [ -n "$CONFIRM_WIPE" ]; then
  node "$TOOLS/url-tool.mjs" confirm-wipe "$CONFIRM_TOKEN" "$CONFIRM_WIPE" || exit 64
fi

if [ -z "$BACKUP_DIR" ]; then BACKUP_DIR="$(resolve_backup_root)/$(date -u +%Y%m%dT%H%M%SZ)-$$"; fi
assert_fresh_backup_dir "$BACKUP_DIR"
# 上一次清空到一半就失敗時，這個檔案還在。重跑會備份到清空後的半成品，所以擋下，要先用清空前那一次的備份還原
WIPE_MARKER="$(dirname "$BACKUP_DIR")/WIPE-IN-PROGRESS.txt"
if [ -f "$WIPE_MARKER" ]; then
  die "上一次清空沒有做完（${WIPE_MARKER}）。清空前那一次的備份目錄：$(head -n 1 "$WIPE_MARKER")。請先用它執行 restore-backup.sh 還原；還原成功後這個檔案會自動刪除。不得重跑，重跑的備份是清空後的資料"
fi
umask 077
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
printf '%s\n' "$CONFIRM_TOKEN" > "$BACKUP_DIR/target.txt"   # 備份屬於哪個目標。restore-backup.sh 核對，不符就停

EXPORT_BUCKET="${EXPORT_BUCKET:-}"
EXPORT_VERIFIED=0   # 1：這一輪的匯出已還原到本機並比對相符
RESTRICTED=0   # 1：管理者身分讀不到全部資料（受 RLS 管轄），備份走 Cloud SQL 匯出
STAGE="preflight"
PAUSED=0
QUIESCED=0
WIPE_STARTED=0
VERIFY_DB_UP=0
INSTANCE_TMP_UP=0
SUMMARY=""
note_time() { SUMMARY="${SUMMARY}$(printf '%-16s %6s 秒  %s' "$1" "$2" "$3")"$'\n'; }

stage_index() { # 印出階段在清單中的位置，用來判斷清空前或清空後
  local i=0 s
  for s in preflight pause backup verify verify-instance wipe migrate seeder seed smoke resume; do
    [ "$s" = "$1" ] && { echo "$i"; return; }
    i=$((i + 1))
  done
  echo 99
}

on_exit() {
  local code=$?
  trap - EXIT
  if [ "$code" -ne 0 ]; then
    echo >&2
    echo "========== 失敗（結束碼 ${code}）==========" >&2
    local hint_stage="$STAGE"
    # 清空階段在刪庫之前就失敗（資料庫還在）：不得說「已清空」，照清空前失敗處理
    if [ "$STAGE" = wipe ] && [ "$WIPE_STARTED" = 0 ]; then hint_stage="wipe-before"; fi
    URL_IN="" node "$TOOLS/url-tool.mjs" hints "$hint_stage" "$BACKUP_DIR" "$DB_NAME" "$CONFIRM_TOKEN" "$RESET_MODE" "$PROJECT" "$SQL_INSTANCE" "$RESTRICTED" >&2 || true
    local idx wipe_idx
    idx="$(stage_index "$STAGE")"; wipe_idx="$(stage_index wipe)"
    if [ "$hint_stage" = wipe-before ]; then idx=-1; fi
    # 暫時授權的 bucket 權限，任何情況都要撤掉
    if [ -n "$EXPORT_ROLES_ADDED" ]; then export_iam_revoke >&2 || true; fi
    if [ -n "$MARKER_DB" ]; then gcloud sql databases delete "$MARKER_DB" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet >&2 || echo "標記資料庫 $MARKER_DB 沒刪掉，請手動刪除" >&2; fi
    # 暫存的還原資料庫（Ctrl-C 時也要清）
    if [ "$VERIFY_DB_UP" = 1 ] && [ "${KEEP_VERIFY_DB:-0}" != 1 ]; then dbcheck "$VERIFY_MAINT_URL" drop-db "$VERIFY_DB" >/dev/null 2>&1 || echo "暫存資料庫 $VERIFY_DB 沒刪掉，請手動刪除" >&2; fi
    if [ "$INSTANCE_TMP_UP" = 1 ]; then drop_db "$VERIFY_DB" >/dev/null 2>&1 || echo "示範站執行個體上的暫存資料庫 $VERIFY_DB 沒刪掉，請手動刪除" >&2; fi
    # 種子階段中斷（含 Ctrl-C）：demo_seeder 可能還能登入，一律收回
    case "$STAGE" in seeder|seed)
      if [ "$SEEDER_TOUCHED" = 1 ]; then
        dbcheck "$DEMO_ADMIN_URL" lock-seeder >&2 || echo "收回 demo_seeder 登入失敗，請用管理者身分手動執行：ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL" >&2
      fi ;;
    esac
    if [ "$idx" -lt "$wipe_idx" ]; then
      # 清空之前失敗：資料庫原樣，恢復網站寫入與排程
      if [ "$QUIESCED" = 1 ]; then unquiesce_site >&2 || echo "恢復 app_rw 登入失敗，請照 runbook 的「恢復網站寫入與排程」手動恢復" >&2; fi
      if [ "$PAUSED" = 1 ]; then scheduler resume >&2 || echo "恢復排程失敗，請照 runbook 的「恢復網站寫入與排程」手動恢復" >&2; fi
    elif [ "$idx" -le "$(stage_index seed)" ] && [ "$QUIESCED" = 1 ]; then
      # 清空之後、種子完成之前失敗：資料庫是半成品。確保網站寫入維持停止
      dbcheck "$MAINT_URL" quiesce "$BACKUP_DIR/app_rw-login-before.txt" "$DB_NAME" >&2 || echo "無法確認 app_rw 已停止登入，請手動執行 ALTER ROLE app_rw NOLOGIN" >&2
    fi
    [ -z "$SUMMARY" ] || { echo "已完成的階段：" >&2; printf '%s' "$SUMMARY" >&2; }
  fi
}
SEEDER_TOUCHED=0
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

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
  echo "示範站資料庫：${DB_NAME}（模式 ${RESET_MODE}）；備份目錄：$BACKUP_DIR"
  echo "要清空時的確認字串：$CONFIRM_TOKEN"
  local pf=0
  dbcheck "$DEMO_ADMIN_URL" preflight || pf=$?
  if [ "$pf" -eq 2 ] && [ "$RESET_MODE" = cloudsql ]; then
    RESTRICTED=1
    [ -z "$CONFIRM_WIPE" ] || [ -n "${APP_OWNER_URL:-}" ] || die "受限身分清空時必須設 APP_OWNER_URL：清空後管理者讀不到 control.schema_migrations，筆數改由 app_owner 讀。資料庫沒動"
    [ -n "$EXPORT_BUCKET" ] || die "這個身分讀不到全部資料，備份改走 Cloud SQL 匯出，必須設定環境變數 EXPORT_BUCKET（寫入匯出檔的 bucket，名稱不含 gs://）。資料庫沒動"
    echo "改走 Cloud SQL 匯出：匯出寫進 gs://$EXPORT_BUCKET/reset-860/。清空的退路是這一輪新建的 Cloud SQL 整台備份"
  elif [ "$pf" -ne 0 ]; then
    exit "$pf"
  fi
  local kind
  kind="$(dbcheck "$DEMO_ADMIN_URL" server-kind)"
  echo "連線端：$([ "$kind" = cloudsql ] && echo 'Cloud SQL' || echo '一般 PostgreSQL')"
  node "$TOOLS/url-tool.mjs" check-mode "$RESET_MODE" "$kind" || exit 64
  if [ "$RESET_MODE" = cloudsql ]; then
    command -v gcloud >/dev/null 2>&1 || die "找不到 gcloud"
    check_cloudsql_target "$DEMO_ADMIN_URL" || exit 64
  fi
  dbcheck "$VERIFY_ADMIN_URL" preflight >/dev/null || die "驗證用的伺服器連不上或權限不足（VERIFY_ADMIN_URL）"
  [ "$(urlf "$VERIFY_ADMIN_URL" host):$(urlf "$VERIFY_ADMIN_URL" port)" != "$(urlf "$DEMO_ADMIN_URL" host):$(urlf "$DEMO_ADMIN_URL" port)" ] || die "VERIFY_ADMIN_URL 與 DEMO_ADMIN_URL 是同一個伺服器。驗證必須在另一個伺服器上做"
  [ "$(dbcheck "$VERIFY_ADMIN_URL" server-kind)" = plain ] || die "VERIFY_ADMIN_URL 連到 Cloud SQL。驗證用的伺服器必須是本機的 PostgreSQL"
  if [ -f "$SEEDER_SCRIPT" ]; then echo "demo_seeder 建立腳本：有"; else echo "注意：沒有 ${SEEDER_SCRIPT}。seeder 階段會略過，種子改用 app_rw 跑"; fi
  if [ "$RESET_MODE" = cloudsql ]; then
    [ -n "${DEMO_SEEDER_PASSWORD:-}" ] || die "cloudsql 模式必須設 DEMO_SEEDER_PASSWORD：種子要寫過去的時間，用 app_rw 跑會被資料庫擋下，清空後會停在半成品"
    [ -f "$SEEDER_SCRIPT" ] || die "cloudsql 模式必須有 $SEEDER_SCRIPT"
  fi
  check_seed_matches_service
  load_dottedsign_keys
  if [ "$DS_ENABLED" = 1 ]; then echo "點點簽金鑰：已從 Secret Manager 讀到（不顯示內容），種子向點點簽沙盒建簽署中的文件"; else echo "點點簽金鑰：不帶，種子用模擬簽署（SEED_DOTTEDSIGN=off 或 sql 模式）"; fi
  echo "種子寫檔的位置：$SEED_FILE_STORE$([ "$SEED_FILE_STORE" = gcs ] && echo "（${GCS_BUCKET_SIGNED}、${GCS_BUCKET_GENERAL}）")"
  if [ "$SEED_FILE_STORE" = gcs ]; then
    command -v gcloud >/dev/null 2>&1 || die "找不到 gcloud"
    gcloud auth application-default print-access-token >/dev/null 2>&1 \
      || die "種子要寫 Cloud Storage，但這台電腦沒有應用程式預設憑證。先執行 gcloud auth application-default login，再重跑"
  fi
  [ -d "$ROOT/node_modules/pg" ] || die "缺少 node_modules，先執行 npm install --prefer-offline --ignore-scripts --no-audit --no-fund"
}

stage_pause() {
  [ "$RESET_MODE" != cloudsql ] || PAUSED=1
  scheduler pause
  local wait="${SCHEDULER_WAIT_SECONDS:-$([ "$RESET_MODE" = cloudsql ] && echo 120 || echo 0)}"
  if [ "$wait" -gt 0 ]; then echo "等 $wait 秒讓連線池的閒置連線關閉"; sleep "$wait"; fi
  quiesce_site
}

stage_backup_export() {
  local sql="$BACKUP_DIR/$DB_NAME.export.sql"
  cloudsql_full_backup
  cloudsql_export
  # 原庫的資料表清單與物件數讀系統目錄，不受 RLS 影響。每表列數讀不到，只能數匯出檔
  dbcheck "$DEMO_ADMIN_URL" export-counts "$sql" "$BACKUP_DIR/row-counts-export-file.tsv"
  dbcheck "$DEMO_ADMIN_URL" list-tables "$BACKUP_DIR/tables-source.tsv"
  dbcheck "$DEMO_ADMIN_URL" compare-tables "$BACKUP_DIR/tables-source.tsv" "$sql"
  dbcheck "$DEMO_ADMIN_URL" object-counts "$BACKUP_DIR/objects-source.tsv"
  cat "$BACKUP_DIR/row-counts-export-file.tsv" "$BACKUP_DIR/objects-source.tsv" > "$BACKUP_DIR/row-counts-source.tsv"
  dbcheck "$DEMO_ADMIN_URL" fingerprint-portable "$BACKUP_DIR/fingerprint-portable-source.tsv"
  dbcheck "$DEMO_ADMIN_URL" fingerprint "$BACKUP_DIR/owners-source.tsv"   # 擁有者與權限的原貌，回復時重設擁有者的依據
  write_file_manifest
}

stage_backup() {
  if [ "$RESTRICTED" = 1 ]; then stage_backup_export; return; fi
  local dump="$BACKUP_DIR/$DB_NAME.dump"
  [ "$RESET_MODE" != cloudsql ] || cloudsql_full_backup
  echo "pg_dump 自訂格式 → $dump"
  pg_tool pg_dump "$DEMO_ADMIN_URL" -Fc > "$dump"
  [ -s "$dump" ] || { echo "備份檔是空的" >&2; return 1; }
  (cd "$BACKUP_DIR" && shasum -a 256 "$DB_NAME.dump" > "$DB_NAME.dump.sha256")
  echo "大小：$(du -h "$dump" | cut -f1)（$(wc -c < "$dump" | tr -d ' ') bytes）；SHA-256：$(cut -d' ' -f1 "$dump.sha256")"
  dbcheck "$DEMO_ADMIN_URL" row-counts "$BACKUP_DIR/row-counts-source.tsv"
  dbcheck "$DEMO_ADMIN_URL" fingerprint "$BACKUP_DIR/fingerprint-source.tsv"
  write_toc_count "$dump" "$DEMO_ADMIN_URL" "$BACKUP_DIR/toc-count-source.txt"
  echo "備份檔的 pg_restore -l 項目數：$(cat "$BACKUP_DIR/toc-count-source.txt")"
  write_file_manifest
}

write_file_manifest() {
  local manifest="$BACKUP_DIR/files-manifest.txt" f
  if [ "$RESET_MODE" = cloudsql ]; then
    gcloud storage ls -l -r "gs://$PROJECT-files-signed" "gs://$PROJECT-files-general" > "$manifest"
    echo "檔案儲存區清單（只列清單，舊檔一個都沒有刪）→ $manifest"
    tail -n 3 "$manifest"
  elif [ -n "${FILES_LOCAL_DIR:-}" ] && [ -d "$FILES_LOCAL_DIR" ]; then
    # 每個檔案一行「大小 路徑」。不用 wc 的合計行：只有一個檔案時沒有合計行，檔案多時又可能有好幾行
    (cd "$FILES_LOCAL_DIR" && find . -type f -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' f; do printf '%s %s\n' "$(wc -c < "$f" | tr -d ' ')" "$f"; done) > "$manifest"
    echo "檔案儲存區清單（本機目錄，只列清單）：$(wc -l < "$manifest" | tr -d ' ') 個檔案，$(awk '{s+=$1} END {print s+0}' "$manifest") bytes → $manifest"
  else
    echo "沒有指定檔案儲存區（FILES_LOCAL_DIR），清單為空" | tee "$manifest"
  fi
}

stage_verify_export() {
  local sql="$BACKUP_DIR/$DB_NAME.export.sql" rc=0
  (cd "$BACKUP_DIR" && shasum -a 256 -c "$DB_NAME.export.sql.sha256" >/dev/null) || { echo "匯出檔的 SHA-256 與記錄不符" >&2; return 1; }
  dbcheck "$VERIFY_ADMIN_URL" ensure-roles
  VERIFY_DB_UP=1
  dbcheck "$VERIFY_MAINT_URL" recreate-db "$VERIFY_DB"
  echo "把匯出檔還原到 ${VERIFY_DB}（另一個伺服器上的資料庫）"
  restore_export_and_verify "$sql" "$VERIFY_DB_URL" || rc=$?
  if [ "${KEEP_VERIFY_DB:-0}" != 1 ]; then dbcheck "$VERIFY_MAINT_URL" drop-db "$VERIFY_DB" >/dev/null; fi
  VERIFY_DB_UP=0
  [ "$rc" -eq 0 ] || return "$rc"
  EXPORT_VERIFIED=1
  echo "備份已驗證能還原，筆數與物件數相符。"
  echo "限制：這個身分讀不到原庫的每表列數（FORCE RLS），列數比對的是匯出檔與還原後；匯出檔不含擁有者（原貌在 owners-source.tsv）。"
}

stage_verify() {
  if [ "$RESTRICTED" = 1 ]; then stage_verify_export; return; fi
  local dump="$BACKUP_DIR/$DB_NAME.dump" rc=0
  (cd "$BACKUP_DIR" && shasum -a 256 -c "$DB_NAME.dump.sha256" >/dev/null) || { echo "備份檔的 SHA-256 與記錄不符" >&2; return 1; }
  dbcheck "$VERIFY_ADMIN_URL" ensure-roles
  VERIFY_DB_UP=1
  dbcheck "$VERIFY_MAINT_URL" recreate-db "$VERIFY_DB"
  echo "還原到 ${VERIFY_DB}（另一個伺服器上的資料庫）"
  restore_and_verify "$dump" "$VERIFY_DB_URL" local || rc=$?
  if [ "${KEEP_VERIFY_DB:-0}" != 1 ]; then dbcheck "$VERIFY_MAINT_URL" drop-db "$VERIFY_DB" >/dev/null; fi
  VERIFY_DB_UP=0
  [ "$rc" -eq 0 ] || return "$rc"
  echo "備份已驗證能還原到本機超級使用者，全部比對相符。"
}

# cloudsql 模式：Cloud SQL 的管理者不是超級使用者，本機驗證代表不了它。清空前先在同一個執行個體上還原一次。
stage_verify_instance() {
  if [ "$RESTRICTED" = 1 ]; then echo "略過（受限身分只做備份驗證，不清空，不需要在同一個執行個體還原）"; return 0; fi
  if [ "$RESET_MODE" != cloudsql ]; then echo "略過（sql 模式沒有非超級使用者的問題）"; return 0; fi
  local dump="$BACKUP_DIR/$DB_NAME.dump" tmp_url rc=0
  tmp_url="$(urlf "$DEMO_ADMIN_URL" with-db "$VERIFY_DB")"
  INSTANCE_TMP_UP=1
  recreate_db "$VERIFY_DB"   # 和回復用同一個建庫方式（cloudsql 模式是 gcloud sql databases create）
  echo "在同一個執行個體還原到暫存資料庫 $VERIFY_DB"
  restore_and_verify "$dump" "$tmp_url" instance || rc=$?
  drop_db "$VERIFY_DB"
  INSTANCE_TMP_UP=0
  if [ "$rc" -ne 0 ]; then echo "同一個執行個體上的還原比對沒有通過。不清空；用 Cloud SQL 整台備份當退路，並與使用者重新討論" >&2; return "$rc"; fi
  echo "同一個執行個體上的還原比對通過，暫存資料庫已刪除。"
}

stage_wipe() {
  # 受限身分沒有 pg_dump 備份，退路是這一輪新建的整台備份。兩項缺任一項就停（資料沒動；階段名稱照 wipe-before 處理）
  if [ "$RESTRICTED" = 1 ]; then
    node "$TOOLS/url-tool.mjs" check-restricted-wipe "$FULL_BACKUP_OK" "$EXPORT_VERIFIED" || return 1
    echo "受限身分的清空閘門通過：這一輪的整台備份是 SUCCESSFUL，匯出已驗證能還原"
  fi
  node "$TOOLS/url-tool.mjs" confirm-wipe "$CONFIRM_TOKEN" "$CONFIRM_WIPE" \
    || { echo "備份已驗證，但沒有清空資料庫。確認要清空時加上 --confirm-wipe $CONFIRM_TOKEN 重跑。" >&2; return 1; }
  echo "即將永久刪除 $CONFIRM_TOKEN 的全部資料（含稽核紀錄）。清空前那一次的備份：$BACKUP_DIR"
  printf '%s\n%s\n' "$BACKUP_DIR" "$CONFIRM_TOKEN" > "$WIPE_MARKER"
  WIPE_STARTED=1
  local rc=0
  recreate_db "$DB_NAME" || rc=$?
  if [ "$rc" -ne 0 ]; then
    # 刪庫指令失敗但資料庫還在，就是沒有清空：撤回標記，讓失敗處理照「清空前」做。連不上維護庫時保守地當作已清空
    if [ "$(dbcheck "$MAINT_URL" db-exists "$DB_NAME" 2>/dev/null || true)" = yes ]; then
      WIPE_STARTED=0
      rm -f "$WIPE_MARKER"
    fi
    return "$rc"
  fi
}

stage_migrate() {
  cd "$ROOT"
  DATABASE_URL="$DEMO_ADMIN_URL" npm run --silent db:migrate | tail -n 3
  local recorded files
  local count_url="$DEMO_ADMIN_URL"
  [ "$RESTRICTED" != 1 ] || count_url="$APP_OWNER_URL"   # 管理者讀不到 control
  recorded="$(dbcheck "$count_url" migrations-count)"
  files="$(find "$ROOT/db/migrations" -name '[0-9][0-9][0-9][0-9]_*.sql' | wc -l | tr -d ' ')"
  [ "$recorded" = "$files" ] || { echo "migration 紀錄 $recorded 筆，檔案 $files 個，不相等" >&2; return 1; }
  echo "migration 紀錄 $recorded 筆，與檔案數相同"
  if [ -n "${APP_OWNER_URL:-}" ]; then
    local rerun
    rerun="$(DATABASE_URL="$APP_OWNER_URL" npm run --silent db:migrate)"
    grep -q '沒有待執行的 migration' <<<"$rerun" || { echo "app_owner 重跑 migration 時還有待執行的項目：$rerun" >&2; return 1; }
    echo "app_owner 重跑 migration：沒有待執行的項目"
  fi
}

SEEDER_READY=0
stage_seeder() {
  if [ ! -f "$SEEDER_SCRIPT" ]; then
    echo "略過：$SEEDER_SCRIPT 不存在。"
    return 0
  fi
  cd "$ROOT"
  # 密碼只經環境變數傳給子行程。腳本一動手就算「碰過」，失敗或中斷時 on_exit 會收回登入
  [ -z "${DEMO_SEEDER_PASSWORD:-}" ] || SEEDER_TOUCHED=1
  ADMIN_DATABASE_URL="$DEMO_ADMIN_URL" DEMO_SEEDER_PASSWORD="${DEMO_SEEDER_PASSWORD:-}" node "$SEEDER_SCRIPT"
  [ -z "${DEMO_SEEDER_PASSWORD:-}" ] || SEEDER_READY=1
}

stage_seed() {
  cd "$ROOT"
  local seed_url="$APP_RW_URL" rc=0
  if [ "$SEEDER_READY" = 1 ]; then
    seed_url="$(url_with_creds "$APP_RW_URL" demo_seeder "$DEMO_SEEDER_PASSWORD")"
    echo "種子身分：demo_seeder"
  else
    echo "種子身分：app_rw（先恢復它的登入）"
    unquiesce_site
  fi
  # 點點簽金鑰在 preflight 讀好（load_dottedsign_keys），只放進種子子行程的環境變數，不進輸出檔
  if [ "$SEED_FILE_STORE" = gcs ]; then
    FILE_STORE=gcs GCS_BUCKET_SIGNED="$GCS_BUCKET_SIGNED" GCS_BUCKET_GENERAL="$GCS_BUCKET_GENERAL" \
      DATABASE_URL="$seed_url" run_with_dottedsign npm run --silent "$SEED_SCRIPT" > "$BACKUP_DIR/seed-output.txt" 2>&1 || rc=$?
  else
    FILE_STORE=local DATABASE_URL="$seed_url" run_with_dottedsign npm run --silent "$SEED_SCRIPT" > "$BACKUP_DIR/seed-output.txt" 2>&1 || rc=$?
  fi
  if [ "$SEEDER_READY" = 1 ]; then dbcheck "$DEMO_ADMIN_URL" lock-seeder; fi
  tail -n 8 "$BACKUP_DIR/seed-output.txt"
  [ "$rc" -eq 0 ] || { echo "種子失敗（完整輸出在 $BACKUP_DIR/seed-output.txt）" >&2; return "$rc"; }
  # 簽署模組保存文件失敗時只印「保存失敗」，不中止種子（#934）。示範站上的已簽 PDF 會下載不到，所以這裡停下
  if grep -q '保存失敗' "$BACKUP_DIR/seed-output.txt"; then
    grep '保存失敗' "$BACKUP_DIR/seed-output.txt" | head -n 5 >&2
    echo "種子有簽署文件保存失敗（完整輸出在 $BACKUP_DIR/seed-output.txt）。示範站還沒恢復開放" >&2
    return 1
  fi
  unquiesce_site
  QUIESCED=0
}

stage_smoke() {
  cd "$ROOT"
  DATABASE_URL="$APP_RW_URL" node "$TOOLS/smoke-checks.mjs"
  if [ -n "${SMOKE_BASE_URL:-}" ]; then
    local code
    local auth_esc="${SMOKE_BASIC_AUTH:-}"; auth_esc="${auth_esc//\\/\\\\}"; auth_esc="${auth_esc//\"/\\\"}"
    code="$(printf 'user = "%s"\n' "$auth_esc" | curl -s -K - -o /dev/null -w '%{http_code}' "$SMOKE_BASE_URL/api/health" || true)"
    [ "$code" = 200 ] || { echo "/api/health 回 ${code}，預期 200" >&2; return 1; }
    echo "通過：/api/health 回 200"
  else
    echo "略過 HTTP 檢查（沒有 SMOKE_BASE_URL）。部署新版後，用 deploy 的 /api/health 與登入確認"
  fi
}

stage_resume() { scheduler resume; PAUSED=0; }

# ---------------------------------------------------------------------------

run_stage preflight "檢查模式、連線端、連線身分、工具與依賴" stage_preflight
run_stage pause "暫停排程並停止網站寫入" stage_pause
run_stage backup "備份資料庫、每表筆數與檔案清單" stage_backup
run_stage verify "還原到另一個伺服器並比對" stage_verify
run_stage verify-instance "在同一個執行個體還原並比對" stage_verify_instance

if [ -z "$CONFIRM_WIPE" ]; then
  echo
  echo "備份已驗證，沒有清空資料庫（沒有 --confirm-wipe）。要繼續請加上 --confirm-wipe $CONFIRM_TOKEN 重跑。"
  unquiesce_site; QUIESCED=0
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

rm -f "$WIPE_MARKER"   # 清空與重建都完成，不需要還原了
printf '\n全部完成。耗時：\n%s' "$SUMMARY" | tee "$BACKUP_DIR/summary.txt"
echo "備份與紀錄在 ${BACKUP_DIR}（不進版本控管，請保留到使用者同意刪除）"
