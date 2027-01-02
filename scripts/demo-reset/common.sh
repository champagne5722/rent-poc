#!/usr/bin/env bash
# reset-demo.sh 與 restore-backup.sh 共用的函式（#860）。只能被 source，不能直接執行。
# 呼叫端必須先設定 ROOT、TOOLS（本目錄）；用到資料庫與還原的函式另需要 RESET_MODE、PG_TOOLS、BACKUP_DIR、DB_NAME、MAINT_URL。

die() { echo "錯誤：$*" >&2; exit 64; }

# 把路徑轉成絕對路徑。腳本的階段會 cd 到 repo 根目錄，相對路徑會指到別處
abspath() {
  local p="$1"
  case "$p" in
    "~") p="$HOME" ;;
    "~/"*) p="$HOME/${p#\~/}" ;;
    /*) ;;
    *) p="$PWD/$p" ;;
  esac
  [ "$p" = / ] || p="${p%/}"
  printf '%s' "$p"
}

# 路徑是否在 repo（含 worktree）之內。備份放在 repo 內，worktree 清掉時會一起不見
inside_repo() { # inside_repo <絕對路徑>
  case "$1" in "$ROOT"|"$ROOT"/*) return 0 ;; *) return 1 ;; esac
}

# 備份根目錄：指定了 BACKUP_ROOT 就用它；沒指定時預設在 repo 之外的固定目錄。
# 在 worktree 內執行（根目錄的 .git 是檔案）且沒指定時停下。明確指到 repo 內也停。
resolve_backup_root() {
  local root
  if [ -n "${BACKUP_ROOT:-}" ]; then
    root="$(abspath "$BACKUP_ROOT")"
    if inside_repo "$root"; then die "BACKUP_ROOT 指到 repo 之內（${root}）。worktree 清掉時備份會一起不見。請指向 repo 之外的目錄"; fi
    printf '%s' "$root"
    return 0
  fi
  if [ -f "$ROOT/.git" ]; then
    die "在 worktree 內執行，且沒有指定 BACKUP_ROOT。worktree 清掉時備份會一起不見。請設定 BACKUP_ROOT 指向 repo 之外的目錄（預設值是 \$HOME/rent-poc-backups/demo-reset）"
  fi
  printf '%s' "$HOME/rent-poc-backups/demo-reset"
}

# 本次的備份目錄必須是新的：已存在且不是空的就停，不得覆蓋舊備份；指到 repo 內也停
assert_fresh_backup_dir() { # assert_fresh_backup_dir <絕對路徑>
  if inside_repo "$1"; then die "備份目錄在 repo 之內（$1）。worktree 清掉時備份會一起不見。請指向 repo 之外的目錄"; fi
  if [ -e "$1" ] && { [ ! -d "$1" ] || [ -n "$(ls -A "$1")" ]; }; then
    die "備份目錄 $1 已存在而且不是空的。不得覆蓋舊備份；請換一個目錄，或等使用者同意後再處理舊備份"
  fi
}

urlf() { URL_IN="$1" node "$TOOLS/url-tool.mjs" "${@:2}"; }
# 帶密碼換帳號：密碼走環境變數 URL_PASSWORD，不放在命令列
url_with_creds() { URL_IN="$1" URL_PASSWORD="$3" node "$TOOLS/url-tool.mjs" with-creds "$2"; }

pg_tool() { # pg_tool <tool> <url> [參數...]：stdin 與 stdout 直通。密碼走 PGPASSWORD，不進命令列。LC_ALL=C 讓訊息與排序不受本機語系影響
  local tool="$1" url="$2"; shift 2
  local host port user pass db
  host="$(urlf "$url" host)"; port="$(urlf "$url" port)"; user="$(urlf "$url" user)"; pass="$(urlf "$url" password)"; db="$(urlf "$url" db)"
  if [ "$USE_DOCKER_TOOLS" = 1 ]; then
    case "$host" in 127.0.0.1|localhost) host="host.docker.internal" ;; esac
    PGPASSWORD="$pass" docker run --rm -i -e PGPASSWORD -e LC_ALL=C postgres:18 "$tool" -h "$host" -p "$port" -U "$user" -d "$db" "$@"
  else
    LC_ALL=C PGPASSWORD="$pass" "$tool" -h "$host" -p "$port" -U "$user" -d "$db" "$@"
  fi
}

detect_pg_tools() {
  USE_DOCKER_TOOLS=0
  case "$PG_TOOLS" in
    local) return ;;
    docker) USE_DOCKER_TOOLS=1 ;;
    auto)
      local major=""
      if command -v pg_dump >/dev/null 2>&1; then major="$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')"; fi
      if [ -z "$major" ] || [ "$major" -lt 18 ]; then USE_DOCKER_TOOLS=1; fi ;;
    *) die "PG_TOOLS 只能是 local、docker 或 auto" ;;
  esac
  if [ "$USE_DOCKER_TOOLS" = 1 ]; then docker info >/dev/null 2>&1 || die "本機沒有 PostgreSQL 18 的 pg_dump，而且 Docker 沒有開。安裝 postgresql@18 或啟動 Docker"; fi
}

dbcheck() { # dbcheck <url> <子命令> [參數...]
  DB_URL="$1" node "$TOOLS/db-check.mjs" "${@:2}"
}

scheduler() { # scheduler pause|resume
  [ "$RESET_MODE" = cloudsql ] || { echo "（sql 模式沒有排程，略過）"; return 0; }
  local job
  for job in $SCHEDULER_JOBS; do
    # 排程還沒建立時略過（新增的 job 在建立排程之前，例如 reconcile-signing，#1126）；其他錯誤照常停下
    if ! gcloud scheduler jobs describe "rent-poc-$job" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 && [ "$job" = reconcile-signing ]; then
      echo "（rent-poc-$job 還沒建立，略過）"; continue
    fi
    gcloud scheduler jobs "$1" "rent-poc-$job" --location "$REGION" --project "$PROJECT" --quiet
  done
}

# 還原到已存在的空資料庫。驗證與回復共用這一個函式，所以驗證通過就代表回復用的是同一條路。
# --exit-on-error：第一個錯誤就停；只看結束碼，不用 grep 猜。
# --role：明確指定還原用的角色（連線的管理者）。不加 --no-owner：資料庫有 app_owner、audit_owner、vault_owner 三種擁有者，
# --no-owner 會讓全部物件變成同一個擁有者，後面的擁有者比對會失敗
restore_dump() { # restore_dump <備份檔> <目標資料庫的管理者連線> <記錄檔>
  local dump="$1" url="$2" log="$3" role rc=0
  role="$(urlf "$url" user)"
  pg_tool pg_restore "$url" --exit-on-error --role="$role" < "$dump" > "$log" 2>&1 || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "pg_restore 結束碼 ${rc}（完整訊息在 ${log}）：" >&2
    head -n 10 "$log" >&2
    return 1
  fi
}

# 備份檔（或對資料庫重新 dump 的檔）的 pg_restore -l 項目數，寫進 <輸出檔>
write_toc_count() { # write_toc_count <備份檔> <連線> <輸出檔>
  local listing="$3.list"
  pg_tool pg_restore "$2" -l < "$1" > "$listing" || return 1
  dbcheck "$2" toc-count "$listing" > "$3" || return 1
  rm -f "$listing"
}

# 還原並驗證：筆數與物件數、擁有者與權限與 sequence 值、pg_restore -l 項目數，三項都要和備份時的原庫相同
restore_and_verify() { # restore_and_verify <備份檔> <目標資料庫的管理者連線> <標籤>
  local dump="$1" url="$2" tag="$3" rc=0
  restore_dump "$dump" "$url" "$BACKUP_DIR/restore-$tag.log" || return 1
  # 這個函式常被 || 呼叫，set -e 在裡面不生效，所以每個命令都明確檢查
  dbcheck "$url" row-counts "$BACKUP_DIR/row-counts-$tag.tsv" || return 1
  dbcheck "$url" fingerprint "$BACKUP_DIR/fingerprint-$tag.tsv" || return 1
  pg_tool pg_dump "$url" -Fc > "$BACKUP_DIR/redump-$tag.dump" || return 1
  write_toc_count "$BACKUP_DIR/redump-$tag.dump" "$url" "$BACKUP_DIR/toc-count-$tag.txt" || return 1
  rm -f "$BACKUP_DIR/redump-$tag.dump"
  dbcheck "$url" compare "$BACKUP_DIR/row-counts-source.tsv" "$BACKUP_DIR/row-counts-$tag.tsv" || rc=1
  dbcheck "$url" compare-text "$BACKUP_DIR/fingerprint-source.tsv" "$BACKUP_DIR/fingerprint-$tag.tsv" || rc=1
  if [ "$(cat "$BACKUP_DIR/toc-count-source.txt")" != "$(cat "$BACKUP_DIR/toc-count-$tag.txt")" ]; then
    echo "pg_restore -l 項目數不符：備份檔 $(cat "$BACKUP_DIR/toc-count-source.txt")，還原後重新備份 $(cat "$BACKUP_DIR/toc-count-$tag.txt")" >&2
    rc=1
  else
    echo "pg_restore -l 項目數相符：$(cat "$BACKUP_DIR/toc-count-source.txt")"
  fi
  return "$rc"
}

# 停止網站寫入：app_rw 改 NOLOGIN 並結束既有連線。角色屬於整個伺服器，所以連 postgres 資料庫做，資料庫被刪掉重建時也能用
quiesce_site() { QUIESCED=1; dbcheck "$MAINT_URL" quiesce "$BACKUP_DIR/app_rw-login-before.txt" "$DB_NAME"; }
unquiesce_site() { dbcheck "$MAINT_URL" unquiesce "$BACKUP_DIR/app_rw-login-before.txt"; }

# Cloud SQL 整台備份：建立後用唯一的描述取回編號，describe 確認 SUCCESSFUL，記進 cloudsql-backup.txt。任何一步不對就停。
# 這份備份保留作為退路，腳本不刪它；刪除要等使用者說「刪」
FULL_BACKUP_OK=0   # 這一輪新建的整台備份確認 SUCCESSFUL 後設 1。受限身分清空前的閘門看它
cloudsql_full_backup() {
  local desc="demo-reset-860-$(date -u +%Y%m%dT%H%M%SZ)-$$" id status
  echo "建立 Cloud SQL 整台備份（還原方法三的來源），描述 $desc"
  gcloud sql backups create --instance "$SQL_INSTANCE" --project "$PROJECT" --description "$desc"
  id="$(gcloud sql backups list --instance "$SQL_INSTANCE" --project "$PROJECT" --filter "description=$desc" --format 'value(id)' | node "$TOOLS/url-tool.mjs" parse-backup-id)"
  status="$(gcloud sql backups describe "$id" --instance "$SQL_INSTANCE" --project "$PROJECT" --format 'value(status)')"
  node "$TOOLS/url-tool.mjs" check-backup-status "$status" || return 1
  printf 'backup_id=%s\nstatus=%s\ndescription=%s\nproject=%s\ninstance=%s\n' "$id" "$status" "$desc" "$PROJECT" "$SQL_INSTANCE" > "$BACKUP_DIR/cloudsql-backup.txt"
  FULL_BACKUP_OK=1
  echo "Cloud SQL 整台備份 ${id}：$status → $BACKUP_DIR/cloudsql-backup.txt"
}

# cloudsql 模式：核對連線端就是 PROJECT 與 SQL_INSTANCE 指定的執行個體。
# 做法：用 gcloud 在指定的執行個體建一個隨機名稱的標記資料庫，從連線端看得到才算同一個，然後刪掉標記。
# 連線端可以連 postgres 維護庫，不要求示範站的資料庫存在（還原時它可能已被刪掉）
MARKER_DB=""
check_cloudsql_target() { # check_cloudsql_target <連線字串>
  node "$TOOLS/url-tool.mjs" check-loopback "$(urlf "$1" host)" || return 64
  local marker seen=0
  marker="demo_reset_marker_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
  MARKER_DB="$marker"
  gcloud sql databases create "$marker" --instance "$SQL_INSTANCE" --project "$PROJECT" || return 64
  if [ "$(dbcheck "$1" db-exists "$marker" || true)" = yes ]; then seen=1; fi
  gcloud sql databases delete "$marker" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet || echo "標記資料庫 $marker 沒刪掉，請手動刪除" >&2
  MARKER_DB=""
  [ "$seen" = 1 ] || { echo "連線端看不到 gcloud 在 $PROJECT/$SQL_INSTANCE 建立的標記資料庫。連線端不是指定的執行個體，停下" >&2; return 64; }
  echo "連線端確認是 $PROJECT/${SQL_INSTANCE}（標記資料庫看得到，已刪除）"
}

# 建立（先刪除同名的）與刪除資料庫。清空、回復、驗證的暫存庫都走這兩個函式：cloudsql 模式用 gcloud，sql 模式用 SQL
recreate_db() { # recreate_db <資料庫名稱>
  if [ "$RESET_MODE" = cloudsql ]; then
    gcloud sql databases delete "$1" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet || true
    gcloud sql databases create "$1" --instance "$SQL_INSTANCE" --project "$PROJECT"
  else
    dbcheck "$MAINT_URL" recreate-db "$1"
  fi
}
drop_db() { # drop_db <資料庫名稱>
  if [ "$RESET_MODE" = cloudsql ]; then
    gcloud sql databases delete "$1" --instance "$SQL_INSTANCE" --project "$PROJECT" --quiet
  else
    dbcheck "$MAINT_URL" drop-db "$1" >/dev/null
  fi
}

# ---------------------------------------------------------------------------
# 點點簽金鑰（#973）。示範站是點點簽沙盒模式（live）時，種子要向沙盒建簽署中的文件的真任務，所以要帶金鑰。
# SEED_DOTTEDSIGN 決定種子帶不帶金鑰：
#   secret-manager  從 Secret Manager 讀 dottedsign-client-id 與 dottedsign-client-secret（部署用的同一組 secret）。cloudsql 模式的預設
#   off             一律不帶，連外面繼承來的金鑰也清掉，種子走 mock 簽署。sql 模式（本機演練）的預設，演練不得碰沙盒；
#                   示範站的 DOTTEDSIGN_ENABLED 是 false 時，cloudsql 模式也要設 off，否則種子建的任務網站沒有啟用的服務商
# 金鑰只存在 shell 變數與子行程的環境變數：不印出、不寫檔、不進命令列參數（ps 看不到）。
# 讀不到金鑰就在 preflight 停下，此時資料庫還沒動；不得等到清空之後才發現。
DS_ENABLED=0
DS_ID=""
DS_SECRET=""
seed_dottedsign_mode() { printf '%s' "${SEED_DOTTEDSIGN:-$([ "$RESET_MODE" = cloudsql ] && echo secret-manager || echo off)}"; }

load_dottedsign_keys() {
  local mode
  mode="$(seed_dottedsign_mode)"
  DS_ENABLED=0; DS_ID=""; DS_SECRET=""
  case "$mode" in
    off) return 0 ;;
    secret-manager) ;;
    *) die "SEED_DOTTEDSIGN 只能是 secret-manager 或 off，目前是「${mode}」" ;;
  esac
  [ "$RESET_MODE" = cloudsql ] || die "SEED_DOTTEDSIGN=secret-manager 只能用在 cloudsql 模式（本機演練不得碰點點簽沙盒）"
  DS_ID="$(gcloud secrets versions access latest --secret dottedsign-client-id --project "$PROJECT" 2>/dev/null)" \
    || die "讀不到 Secret Manager 的 dottedsign-client-id（專案 ${PROJECT}）。資料庫沒動。示範站用 mock 簽署（DOTTEDSIGN_ENABLED 是 false）時，設 SEED_DOTTEDSIGN=off 重跑"
  DS_SECRET="$(gcloud secrets versions access latest --secret dottedsign-client-secret --project "$PROJECT" 2>/dev/null)" \
    || die "讀不到 Secret Manager 的 dottedsign-client-secret（專案 ${PROJECT}）。資料庫沒動。示範站用 mock 簽署（DOTTEDSIGN_ENABLED 是 false）時，設 SEED_DOTTEDSIGN=off 重跑"
  [ -n "$DS_ID" ] && [ -n "$DS_SECRET" ] || die "Secret Manager 的點點簽金鑰是空的（專案 ${PROJECT}）。資料庫沒動"
  DS_ENABLED=1
}

# cloudsql 模式：種子的簽署模式要和示範站的 Cloud Run 服務一致。服務有掛載點點簽金鑰（部署時 DOTTEDSIGN_ENABLED 是 true）
# 就必須帶金鑰，沒有掛載就必須設 off，否則種子建的任務屬於網站沒有啟用的服務商。服務名稱預設 rent-poc-demo（CI 部署的 SERVICE），可用 CLOUD_RUN_SERVICE 覆寫。
# 在 preflight 呼叫：不一致或讀不到服務就停，資料庫沒動。
check_seed_matches_service() {
  [ "$RESET_MODE" = cloudsql ] || return 0
  local service="${CLOUD_RUN_SERVICE:-rent-poc-demo}" json
  json="$(gcloud run services describe "$service" --region "$REGION" --project "$PROJECT" --format json 2>/dev/null)" \
    || die "讀不到 Cloud Run 服務 ${service}（專案 ${PROJECT}，區域 ${REGION}），無法確認示範站有沒有掛載點點簽金鑰。資料庫沒動。服務名稱不同時設 CLOUD_RUN_SERVICE"
  printf '%s' "$json" | node "$TOOLS/url-tool.mjs" check-seed-service "$(seed_dottedsign_mode)" /dev/stdin || exit 64
}

# 在子 shell 帶著（或清掉）點點簽金鑰執行命令。export 是內建命令，金鑰不會出現在任何行程的參數裡
run_with_dottedsign() { # run_with_dottedsign <命令...>
  (
    if [ "$DS_ENABLED" = 1 ]; then
      export DOTTEDSIGN_CLIENT_ID="$DS_ID" DOTTEDSIGN_CLIENT_SECRET="$DS_SECRET"
    else
      unset DOTTEDSIGN_CLIENT_ID DOTTEDSIGN_CLIENT_SECRET
    fi
    "$@"
  )
}

# ---------------------------------------------------------------------------
# 受限身分的備份路徑（#860）。管理者（Cloud SQL 的 postgres）沒有 superuser 與 BYPASSRLS，所有組織表又設了 FORCE RLS，
# pg_dump 與逐表計數都會被擋下。這條路改用 Cloud SQL 自己的匯出（gcloud sql export sql，純文字 SQL，不經 RLS），
# 不調整資料庫的任何權限、角色或 RLS。匯出要寫進 Cloud Storage，所以暫時授權這台執行個體的服務帳戶寫入 EXPORT_BUCKET，
# 結束時（成功、失敗、中斷）都撤掉，並核對撤掉了。

EXPORT_ROLES="roles/storage.objectCreator roles/storage.legacyBucketReader"
EXPORT_ROLES_ADDED=""
EXPORT_MEMBER=""

# 暫時授權。原本就有的角色不加也不撤。每一步記進 export-iam.txt
export_iam_grant() {
  local sa role before="$BACKUP_DIR/bucket-iam-before.json"
  sa="$(gcloud sql instances describe "$SQL_INSTANCE" --project "$PROJECT" --format 'value(serviceAccountEmailAddress)')" || return 1
  [ -n "$sa" ] || { echo "查不到執行個體的服務帳戶" >&2; return 1; }
  EXPORT_MEMBER="serviceAccount:$sa"
  gcloud storage buckets get-iam-policy "gs://$EXPORT_BUCKET" --project "$PROJECT" --format json > "$before" || return 1
  for role in $EXPORT_ROLES; do
    if node "$TOOLS/url-tool.mjs" policy-has "$before" "$EXPORT_MEMBER" "$role" 2>/dev/null; then
      echo "儲存區 $EXPORT_BUCKET 原本就有 ${role}，不加也不撤"
      continue
    fi
    EXPORT_ROLES_ADDED="$EXPORT_ROLES_ADDED $role"
    printf '%s 授權 %s %s 在 gs://%s\n' "$(date -u +%FT%TZ)" "$EXPORT_MEMBER" "$role" "$EXPORT_BUCKET" >> "$BACKUP_DIR/export-iam.txt"
    gcloud storage buckets add-iam-policy-binding "gs://$EXPORT_BUCKET" --member "$EXPORT_MEMBER" --role "$role" --project "$PROJECT" >/dev/null || return 1
  done
}

# 撤掉暫時授權並核對。可重複呼叫（沒有加過就什麼都不做）
export_iam_revoke() {
  [ -n "$EXPORT_ROLES_ADDED" ] || return 0
  local role pc after="$BACKUP_DIR/bucket-iam-after.json" rc=0
  for role in $EXPORT_ROLES_ADDED; do
    gcloud storage buckets remove-iam-policy-binding "gs://$EXPORT_BUCKET" --member "$EXPORT_MEMBER" --role "$role" --project "$PROJECT" >/dev/null || rc=1
  done
  gcloud storage buckets get-iam-policy "gs://$EXPORT_BUCKET" --project "$PROJECT" --format json > "$after" || rc=1
  for role in $EXPORT_ROLES_ADDED; do
    # 結束碼 0 = 還在（殘留），1 = 不在（已撤掉），其他（例如 64 = 讀不到政策檔）= 核對失敗。只有 1 才算已撤掉
    pc=0; node "$TOOLS/url-tool.mjs" policy-has "$after" "$EXPORT_MEMBER" "$role" 2>/dev/null || pc=$?
    [ "$pc" -eq 1 ] || rc=1
  done
  if [ "$rc" -ne 0 ]; then
    echo "儲存區權限沒有確認撤掉。請手動執行：gcloud storage buckets remove-iam-policy-binding gs://$EXPORT_BUCKET --member $EXPORT_MEMBER --role <角色> --project ${PROJECT}（角色：${EXPORT_ROLES_ADDED}）" >&2
    return 1
  fi
  printf '%s 撤掉 %s 的%s，已用 get-iam-policy 核對沒有殘留\n' "$(date -u +%FT%TZ)" "$EXPORT_MEMBER" "$EXPORT_ROLES_ADDED" >> "$BACKUP_DIR/export-iam.txt"
  echo "儲存區權限已恢復：已撤掉${EXPORT_ROLES_ADDED}，核對沒有殘留"
  EXPORT_ROLES_ADDED=""
}

# 匯出。剛授權完，服務帳戶的權限可能還沒傳到（IAM 的變更要幾秒到幾分鐘；2026-12-19 真站第四次執行在授權後約 8 秒收到 412）。
# 只對「412 沒有 bucket 權限」重試（這個錯誤在建立匯出作業之前，不會留下半個匯出），間隔 5、10、20、30 秒，總共最多 EXPORT_IAM_WAIT_SECONDS（預設 300）；其他錯誤立刻失敗
export_with_retry() { # export_with_retry <gs 位置>
  local uri="$1" log="$BACKUP_DIR/export-attempt.log" waited=0 delay="${EXPORT_RETRY_DELAY:-5}" max="${EXPORT_IAM_WAIT_SECONDS:-300}"
  while :; do
    if gcloud sql export sql "$SQL_INSTANCE" "$uri" --database "$DB_NAME" --project "$PROJECT" --quiet > "$log" 2>&1; then cat "$log"; return 0; fi
    cat "$log" >&2
    node "$TOOLS/url-tool.mjs" bucket-permission-pending "$log" || return 1
    if [ "$waited" -ge "$max" ]; then echo "授權等了 ${waited} 秒仍然沒有生效，停下" >&2; return 1; fi
    echo "授權還沒傳到，$delay 秒後重試（已等 $waited 秒，上限 $max 秒）" >&2
    sleep "$delay"; waited=$((waited + delay))
    delay=$((delay * 2)); [ "$delay" -le 30 ] || delay=30
  done
}

# Cloud SQL 匯出：存到 EXPORT_BUCKET 的 reset-860/<備份目錄名稱>.sql，再下載到備份目錄。bucket 裡的檔案不刪（備份的第二份）
cloudsql_export() {
  local object="reset-860/$(basename "$BACKUP_DIR").sql" out="$BACKUP_DIR/$DB_NAME.export.sql"
  echo "暫時授權執行個體的服務帳戶寫入 gs://${EXPORT_BUCKET}（結束時撤掉）"
  export_iam_grant || return 1
  echo "gcloud sql export sql → gs://$EXPORT_BUCKET/$object"
  export_with_retry "gs://$EXPORT_BUCKET/$object" || return 1
  gcloud storage cp "gs://$EXPORT_BUCKET/$object" "$out" --project "$PROJECT" || return 1
  export_iam_revoke || return 1
  [ -s "$out" ] || { echo "匯出檔是空的" >&2; return 1; }
  (cd "$BACKUP_DIR" && shasum -a 256 "$DB_NAME.export.sql" > "$DB_NAME.export.sql.sha256")
  echo "匯出檔：$(du -h "$out" | cut -f1)（$(wc -c < "$out" | tr -d ' ') bytes）；SHA-256：$(cut -d' ' -f1 "$out.sha256")"
}

# 把匯出檔還原到本機驗證庫，比對：資料表清單、每張表的列數（匯出檔 vs 還原後）、物件數（原庫目錄 vs 還原後）、非擁有者權限。
# 匯出檔沒有擁有者，所以還原後的擁有者不比對；原庫的擁有者與權限另存 owners-source.tsv，是回復時重設擁有者的依據。
# 原庫的每表列數讀不到（FORCE RLS），所以列數比對證明的是「匯出檔的資料完整還原」，不是「匯出檔等於原庫」。
restore_export_and_verify() { # restore_export_and_verify <匯出檔> <驗證庫的管理者連線>
  local sql="$1" url="$2" rc=0
  # 匯出檔結尾有 GRANT ... TO cloudsqlsuperuser（Cloud SQL 內建角色，本機沒有）。只略過這一種行，其他缺角色照樣讓還原失敗
  grep -v '^GRANT ALL ON SCHEMA public TO cloudsqlsuperuser;$' "$sql" \
    | pg_tool psql "$url" -v ON_ERROR_STOP=1 -q --single-transaction -f - > "$BACKUP_DIR/restore-export.log" 2>&1 || {
      echo "psql 還原匯出檔失敗（完整訊息在 $BACKUP_DIR/restore-export.log）：" >&2
      head -n 10 "$BACKUP_DIR/restore-export.log" >&2
      return 1
    }
  dbcheck "$url" row-counts "$BACKUP_DIR/row-counts-export.tsv" || return 1
  dbcheck "$url" fingerprint-portable "$BACKUP_DIR/fingerprint-portable-export.tsv" || return 1
  dbcheck "$url" compare "$BACKUP_DIR/row-counts-source.tsv" "$BACKUP_DIR/row-counts-export.tsv" || rc=1
  dbcheck "$url" compare-text "$BACKUP_DIR/fingerprint-portable-source.tsv" "$BACKUP_DIR/fingerprint-portable-export.tsv" || rc=1
  return "$rc"
}
