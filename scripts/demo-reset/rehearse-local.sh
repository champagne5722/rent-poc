#!/usr/bin/env bash
# 示範站清空換新版的本機演練（#860）。全部在本機：兩個一次性的 PostgreSQL 18 容器，
# 一個當「示範站」（資料用本機種子產生），一個當「本機驗證庫」。絕不連線真正的示範站。
#
# 演練內容：
#   A. 舊結構的資料庫被新的 migration 執行器拒絕，資料不變（ADR-0111）
#   B. 建一個有示範資料的「假示範站」
#   C. 沒有 --confirm-wipe：做完備份與還原驗證就停，資料庫沒動
#   D. 確認名稱打錯：拒絕，資料庫沒動
#   E. 完整清空換新版：備份、驗證、清空、migrate、seeder、種子、冒煙
#   F. 故意讓種子失敗：腳本停下並印出還原方法，再用 restore-backup.sh 還原，筆數與失敗前相同；
#      失敗後 app_rw 維持不能登入，還原成功後恢復
#   G. 忘了設 RESET_MODE：停下，資料庫沒動
#   H. 連線指向與目標不符：模式 cloudsql 卻連到一般 PostgreSQL、模式 sql 卻連到 Cloud SQL（用 cloudsqlsuperuser 角色假扮）、
#      舊的確認字串（只有資料庫名稱）：全部停下，資料庫沒動
#   I. seeder 階段中斷：種子失敗與 Ctrl-C（SIGINT）兩種，demo_seeder 都必須被收回登入，再用備份還原
#   J. cloudsql 模式（gcloud 用替身，指令記在 gcloud.log）：整台備份取回編號並確認 SUCCESSFUL、同一執行個體的暫存資料庫還原比對、
#      清空換新版；另測 gcloud 看到的資料庫清單與連線端不同時停下
#   P. 受限身分（Cloud SQL 的 postgres：非 superuser、沒有 BYPASSRLS、擁有者角色只有 SET 沒有 INHERIT、所有組織表 FORCE RLS）：
#      preflight 讀不到資料表時，備份改走 Cloud SQL 匯出（gcloud 替身），不調整資料庫的任何權限；
#      沒設 EXPORT_BUCKET、清空時沒設 APP_OWNER_URL 都在動資料之前停下；匯出失敗、匯出被截斷、匯出少了資料表、
#      整台備份不是 SUCCESSFUL 時，連帶 --confirm-wipe 也在 wipe 之前停下，資料不動，bucket 的暫時授權、app_rw 與排程都自動恢復；
#      只備份成功時印「備份已驗證能還原，筆數與物件數相符」。
#      受限身分帶 --confirm-wipe：整台備份 SUCCESSFUL 加匯出驗證通過才清空，之後 migrate、seeder、seed、smoke 全部走得通
#      （主控定案：退路是整台備份）；清空後失敗時，提示只指向整台備份，restore-backup.sh 拒絕並印出整台備份的還原方法
#
# 前提：Docker 已啟動、postgres:18 映像已存在、node_modules 已安裝。
# 容器名稱 rentpoc-860-src、rentpoc-860-verify 已存在時直接停止，不碰它們。結束時只刪自己建立的兩個容器。
# 用法：scripts/demo-reset/rehearse-local.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOOLS="$ROOT/scripts/demo-reset"
SRC=rentpoc-860-src
VER=rentpoc-860-verify
SRC_PORT="${SRC_PORT:-54860}"
VER_PORT="${VER_PORT:-54861}"
ADMIN_PW="rehearsal-admin"
OWNER_PW="rehearsal-owner"
RW_PW="rehearsal-rw"
SEEDER_PW="rehearsal-seeder"
# 演練目錄必須在 repo 之外：reset-demo.sh 不接受 repo 內的備份目錄
WORK="${REHEARSAL_DIR:-$HOME/rent-poc-backups/demo-reset-rehearsal}"
case "$WORK" in "$ROOT"|"$ROOT"/*) echo "REHEARSAL_DIR 不得在 repo 之內" >&2; exit 65 ;; esac
case "$WORK" in *rehearsal*) rm -rf "$WORK" ;; *) echo "REHEARSAL_DIR 的名稱必須含 rehearsal，避免誤刪" >&2; exit 65 ;; esac
mkdir -p "$WORK/files/signed" "$WORK/files/general"

CREATED=""
cleanup() {
  for c in $CREATED; do docker rm -f -v "$c" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

for c in $SRC $VER; do
  if grep -qx "$c" <<<"$(docker ps -a --format '{{.Names}}')"; then echo "容器 $c 已存在，停止（不碰別人的容器）" >&2; exit 65; fi
done
start_pg() { # start_pg <名稱> <port>
  # 先 docker create，成功才記名稱，再 docker start（#1308）：
  #   撞名（檢查同名之後、建立之前，別的執行建了同名容器）時 create 失敗，名稱不在清單裡，清理不會動對方的容器；
  #   create 成功後名稱一定是自己的，start 失敗（例如 port 被占用）時結束清理也會清掉它。
  docker create --name "$1" -p "127.0.0.1:$2:5432" -e POSTGRES_PASSWORD="$ADMIN_PW" postgres:18 >/dev/null
  CREATED="$CREATED $1"
  docker start "$1" >/dev/null
  for _ in $(seq 1 90); do
    docker exec "$1" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
    sleep 1
  done
  sleep 2
}
start_pg "$SRC" "$SRC_PORT"
start_pg "$VER" "$VER_PORT"

BASE="postgres://postgres:$ADMIN_PW@127.0.0.1:$SRC_PORT"
export DEMO_ADMIN_URL="$BASE/rentpoc"
export APP_RW_URL="postgres://app_rw:$RW_PW@127.0.0.1:$SRC_PORT/rentpoc"
export APP_OWNER_URL="postgres://app_owner:$OWNER_PW@127.0.0.1:$SRC_PORT/rentpoc"
export VERIFY_ADMIN_URL="postgres://postgres:$ADMIN_PW@127.0.0.1:$VER_PORT/postgres"
export DEMO_SEEDER_PASSWORD="$SEEDER_PW"
export RESET_MODE=sql
TOKEN="127.0.0.1/rentpoc"
# 演練當下的 dev 種子還沒有轉租案件（#856 後續批次與 PR 907 之前），所以演練縮小範圍。真示範站不設這個變數，五種都要有
export SMOKE_REQUIRED_KINDS="${SMOKE_REQUIRED_KINDS:-lease,management,master_lease,letting_mandate}"
export FILES_LOCAL_DIR="$WORK/files"
export BACKUP_ROOT="$WORK/backups"
export PG_TOOLS="${PG_TOOLS:-auto}"
export PATH="/opt/homebrew/bin:$PATH"
db() { DB_URL="$1" node "$TOOLS/db-check.mjs" "${@:2}"; }

banner() { echo; echo "################ $* ################"; }
cd "$ROOT"

banner "A. 舊結構的資料庫被新的 migration 執行器拒絕"
OLD_PARENT="$(git rev-list -n 1 3396a6b4a^ 2>/dev/null || true)"
OLD_DIR="$WORK/old-migrations"
rm -rf "$OLD_DIR"; mkdir -p "$OLD_DIR"
if [ -n "$OLD_PARENT" ] && git ls-tree --name-only "$OLD_PARENT" db/migrations/ | grep -q 0002_control_orgs.sql; then
  git archive "$OLD_PARENT" db/migrations | tar -x -C "$OLD_DIR"
  db "$BASE/postgres" recreate-db oldschema >/dev/null
  OLD_URL="$BASE/oldschema"
  OLD_DIR_ABS="$OLD_DIR/db/migrations"
  OLD_URL="$OLD_URL" OLD_DIR_ABS="$OLD_DIR_ABS" node --input-type=module -e "
    import { registerTsHooks } from './scripts/ts-hooks.mjs'; registerTsHooks();
    const pg = (await import('pg')).default;
    const { fromPgClient } = await import('./src/lib/pg/executor.ts');
    const { migrate } = await import('./src/lib/pg/migrate.ts');
    const c = new pg.Client({ connectionString: process.env.OLD_URL }); await c.connect();
    const applied = await migrate(fromPgClient(c), { dir: process.env.OLD_DIR_ABS, runAs: 'app_owner' });
    console.log('舊結構已建好：' + applied.length + ' 個 migration（取自基準重整前的 commit）');
    await c.end();" 2>&1 | tail -2 || true
  if DATABASE_URL="$OLD_URL" npm run --silent db:migrate >"$WORK/old-reject.txt" 2>&1; then echo "失敗：新執行器沒有拒絕舊結構" >&2; exit 1; fi
  grep -m1 '基準重整前的舊結構' "$WORK/old-reject.txt" | cut -c1-120
  echo "通過：新執行器停下，沒有改動舊結構的資料庫"
  db "$BASE/postgres" drop-db oldschema >/dev/null
else
  echo "略過：找不到基準重整前的 commit"
fi

banner "B. 建立假示範站（新結構 + 示範資料）"
t0=$(date +%s)
db "$BASE/postgres" recreate-db rentpoc
DATABASE_URL="$DEMO_ADMIN_URL" npm run --silent db:migrate | tail -n 2
docker exec "$SRC" psql -U postgres -v ON_ERROR_STOP=1 -q \
  -c "ALTER ROLE app_owner PASSWORD '$OWNER_PW'" -c "ALTER ROLE app_rw PASSWORD '$RW_PW'"
# 種子要寫過去的時間，資料庫只對 demo_seeder 放行（ADR-0115），所以用 dev 上真的 create-demo-seeder.mjs 建角色再登入
ADMIN_DATABASE_URL="$DEMO_ADMIN_URL" DEMO_SEEDER_PASSWORD="$SEEDER_PW" node scripts/db/create-demo-seeder.mjs
DATABASE_URL="postgres://demo_seeder:$SEEDER_PW@127.0.0.1:$SRC_PORT/rentpoc" npm run --silent db:seed | tail -n 4
echo "示範站的檔案儲存區放假檔案"
for i in 1 2 3; do head -c 2048 /dev/urandom > "$WORK/files/signed/contract-$i.pdf"; done
for i in 1 2; do head -c 1024 /dev/urandom > "$WORK/files/general/upload-$i.bin"; done
echo "假示範站建好，耗時 $(( $(date +%s) - t0 )) 秒"
db "$DEMO_ADMIN_URL" row-counts "$WORK/before.tsv"

banner "C. 沒有 --confirm-wipe：只備份與驗證，不清空"
"$TOOLS/reset-demo.sh"
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-c.tsv" >/dev/null
db "$DEMO_ADMIN_URL" compare "$WORK/before.tsv" "$WORK/after-c.tsv"

banner "D. 確認名稱打錯：拒絕，資料庫沒動"
if "$TOOLS/reset-demo.sh" --confirm-wipe "127.0.0.1/wrongname" >"$WORK/d.txt" 2>&1; then echo "失敗：打錯名稱仍然執行" >&2; exit 1; fi
tail -n 3 "$WORK/d.txt"
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-d.tsv" >/dev/null
db "$DEMO_ADMIN_URL" compare "$WORK/before.tsv" "$WORK/after-d.tsv"

banner "E. 完整清空換新版"
"$TOOLS/reset-demo.sh" --confirm-wipe "$TOKEN"
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-e.tsv"
echo "清空前後的檔案儲存區：$(find "$WORK/files" -type f | wc -l | tr -d ' ') 個檔案（沒有被刪）"

psql_src() { docker exec -e PGPASSWORD="$ADMIN_PW" "$SRC" psql -U postgres -h 127.0.0.1 -tAq "$@"; }
db_exists() { DB_URL="$BASE/postgres" node "$TOOLS/db-check.mjs" db-exists "$1" | tail -n 1 || true; }
can_login() { psql_src -c "SELECT rolcanlogin FROM pg_roles WHERE rolname = '$1'"; }
latest_backup() { local d; d="$(ls -1dt "$BACKUP_ROOT"/*/ | head -n 1)"; printf '%s' "${d%/}"; }
unchanged() { db "$DEMO_ADMIN_URL" row-counts "$WORK/chk.tsv" >/dev/null; db "$DEMO_ADMIN_URL" compare "$1" "$WORK/chk.tsv"; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：演練前 app_rw 應該能登入" >&2; exit 1; }

banner "F. 種子故意失敗，停下，用備份還原"
if SEED_SCRIPT=db:no-such-script "$TOOLS/reset-demo.sh" --confirm-wipe "$TOKEN" >"$WORK/f.txt" 2>&1; then echo "失敗：種子壞了卻沒有停" >&2; exit 1; fi
sed -n '/========== 失敗/,$p' "$WORK/f.txt" | head -24
[ "$(can_login app_rw)" = f ] || { echo "失敗：清空後失敗，app_rw 應該維持不能登入" >&2; exit 1; }
echo "通過：清空後失敗，網站寫入（app_rw）維持停止"
F_BACKUP="$(latest_backup)"
echo "還原 $F_BACKUP"
"$TOOLS/restore-backup.sh" --backup-dir "$F_BACKUP" --confirm-wipe "$TOKEN"
[ "$(can_login app_rw)" = t ] || { echo "失敗：還原後 app_rw 應該恢復登入" >&2; exit 1; }
unchanged "$WORK/after-e.tsv"
echo "通過：還原後筆數與失敗前相同，app_rw 已恢復登入"

banner "G. 忘了設 RESET_MODE：停下，資料庫沒動"
if env -u RESET_MODE "$TOOLS/reset-demo.sh" >"$WORK/g.txt" 2>&1; then echo "失敗：沒設 RESET_MODE 仍然執行" >&2; exit 1; fi
cat "$WORK/g.txt"
grep -q '必須設定 RESET_MODE' "$WORK/g.txt"
if env -u RESET_MODE "$TOOLS/restore-backup.sh" --backup-dir "$F_BACKUP" --confirm-wipe "$TOKEN" >"$WORK/g2.txt" 2>&1; then echo "失敗：restore-backup.sh 沒設 RESET_MODE 仍然執行" >&2; exit 1; fi
grep -q '必須設定 RESET_MODE' "$WORK/g2.txt"
if [ -f "$ROOT/.git" ]; then
  if env -u BACKUP_ROOT "$TOOLS/reset-demo.sh" >"$WORK/g3.txt" 2>&1; then echo "失敗：worktree 內沒指定 BACKUP_ROOT 仍然執行" >&2; exit 1; fi
  grep -m1 'worktree' "$WORK/g3.txt"
fi
unchanged "$WORK/after-e.tsv"
echo "通過：兩支腳本都在連線之前停下，資料庫沒動"

banner "H. 連線指向與目標不符：停下，資料庫沒動"
echo "H1. 模式 cloudsql，但連線端是一般 PostgreSQL"
if RESET_MODE=cloudsql PROJECT=fake-proj "$TOOLS/reset-demo.sh" >"$WORK/h1.txt" 2>&1; then echo "失敗：模式與連線端不符仍然執行" >&2; exit 1; fi
grep -m1 '不是 Cloud SQL' "$WORK/h1.txt"
echo "H2. 模式 sql，但連線端是 Cloud SQL（以 cloudsqlsuperuser 角色假扮）"
psql_src -c "CREATE ROLE cloudsqlsuperuser NOLOGIN"
if "$TOOLS/reset-demo.sh" >"$WORK/h2.txt" 2>&1; then echo "失敗：連線端是 Cloud SQL 卻用 sql 模式執行" >&2; exit 1; fi
grep -m1 '是 Cloud SQL' "$WORK/h2.txt"
psql_src -c "REASSIGN OWNED BY cloudsqlsuperuser TO postgres"
psql_src -c "DROP ROLE cloudsqlsuperuser"
echo "H3. 舊的確認字串（只有資料庫名稱）"
if "$TOOLS/reset-demo.sh" --confirm-wipe rentpoc >"$WORK/h3.txt" 2>&1; then echo "失敗：舊確認字串仍然被接受" >&2; exit 1; fi
tail -n 1 "$WORK/h3.txt"
[ "$(can_login app_rw)" = t ] || { echo "失敗：清空前就停下，app_rw 應該保持可登入" >&2; exit 1; }
unchanged "$WORK/after-e.tsv"
echo "通過：三種不符都在動資料之前停下"

# --- I：seeder 階段中斷。用 dev 上真的 scripts/db/create-demo-seeder.mjs，演練「收回登入」

banner "I1. seeder 之後種子失敗：demo_seeder 必須被收回登入"
if SEED_SCRIPT=db:no-such-script "$TOOLS/reset-demo.sh" --confirm-wipe "$TOKEN" >"$WORK/i1.txt" 2>&1; then echo "失敗：種子壞了卻沒有停" >&2; exit 1; fi
grep -m1 'demo_seeder 已建立' "$WORK/i1.txt"
[ "$(can_login demo_seeder)" = f ] || { echo "失敗：種子失敗後 demo_seeder 仍可登入" >&2; exit 1; }
echo "通過：失敗後 demo_seeder 不能登入"
"$TOOLS/restore-backup.sh" --backup-dir "$(latest_backup)" --confirm-wipe "$TOKEN"
unchanged "$WORK/after-e.tsv"

banner "I2. 種子執行中按 Ctrl-C（SIGINT 送給整個行程群組）"
set -m
"$TOOLS/reset-demo.sh" --confirm-wipe "$TOKEN" >"$WORK/i2.txt" 2>&1 &
I2_PID=$!
set +m
for _ in $(seq 1 120); do grep -q '== \[seed\]' "$WORK/i2.txt" 2>/dev/null && break; sleep 0.5; done
grep -q '== \[seed\]' "$WORK/i2.txt" || { echo "失敗：等不到 seed 階段" >&2; kill -TERM "$I2_PID" 2>/dev/null || true; exit 1; }
[ "$(can_login demo_seeder)" = t ] || { echo "失敗：seed 階段時 demo_seeder 應該可登入" >&2; exit 1; }
sleep 2
kill -INT -- "-$I2_PID"
I2_RC=0; wait "$I2_PID" || I2_RC=$?
echo "腳本結束碼：$I2_RC"
[ "$I2_RC" -ne 0 ] || { echo "失敗：被中斷卻回 0" >&2; exit 1; }
sed -n '/========== 失敗/,$p' "$WORK/i2.txt" | head -8
[ "$(can_login demo_seeder)" = f ] || { echo "失敗：Ctrl-C 後 demo_seeder 仍可登入" >&2; exit 1; }
[ "$(can_login app_rw)" = f ] || { echo "失敗：Ctrl-C 後 app_rw 應該維持不能登入" >&2; exit 1; }
echo "通過：Ctrl-C 後 demo_seeder 已收回登入，網站寫入維持停止"
"$TOOLS/restore-backup.sh" --backup-dir "$(latest_backup)" --confirm-wipe "$TOKEN"
unchanged "$WORK/after-e.tsv"

# --- J：cloudsql 模式。gcloud 用替身，動作落在本機容器
mkdir -p "$WORK/fakebin"
cat > "$WORK/fakebin/gcloud" <<'FAKE'
#!/usr/bin/env bash
echo "gcloud $*" >> "$FAKE_LOG"
sql() { docker exec -e PGPASSWORD="$ADMIN_PW" "$FAKE_PG_CONTAINER" psql -U postgres -h 127.0.0.1 -tAq "$@"; }
case "$1 $2 ${3:-}" in
  "scheduler jobs pause"|"scheduler jobs resume") ;;
  "sql backups create") ;;
  "sql backups list") echo 1765000000001 ;;
  "sql backups describe") echo "${FAKE_BACKUP_STATUS:-SUCCESSFUL}" ;;
  "sql databases delete")
    [ -z "${FAKE_OTHER_SERVER:-}" ] || exit 0   # 替身：這個指令落在「別的伺服器」，連線端看不到
    [ "$4" = rentpoc ] && [ -n "${FAKE_FAIL_DELETE:-}" ] && { echo "替身：刪庫失敗" >&2; exit 1; }
    sql -c "DROP DATABASE IF EXISTS \"$4\" WITH (FORCE)" ;;
  "sql databases create")
    [ -z "${FAKE_OTHER_SERVER:-}" ] || exit 0
    [ "$4" = rentpoc ] && [ -n "${FAKE_FAIL_CREATE:-}" ] && { echo "替身：建庫失敗" >&2; exit 1; }
    sql -c "CREATE DATABASE \"$4\" OWNER cloudsqlsuperuser" ;;   # Cloud SQL 的 gcloud 建庫，擁有者是 cloudsqlsuperuser，它的成員（postgres）才有建 schema 的權限
  "sql instances describe") echo fake-sa@fake.iam.gserviceaccount.com ;;
  "storage buckets get-iam-policy") cat "$FAKE_IAM" ;;
  "storage buckets add-iam-policy-binding"|"storage buckets remove-iam-policy-binding")
    op=add; [ "$3" != remove-iam-policy-binding ] || op=remove
    member=""; role=""; shift 4
    while [ $# -gt 0 ]; do case "$1" in --member) member="$2"; shift 2 ;; --role) role="$2"; shift 2 ;; *) shift ;; esac; done
    node "$FAKE_IAM_TOOL" "$op" "$FAKE_IAM" "$member" "$role" ;;
  "sql export sql")
    [ -z "${FAKE_FAIL_EXPORT:-}" ] || { echo "替身：匯出失敗" >&2; exit 1; }
    # 替身：授權後前 N 次呼叫回 412（模擬 IAM 還沒傳到），第 N+1 次起才通過
    if [ -n "${FAKE_EXPORT_412_TIMES:-}" ]; then
      n=$(cat "$FAKE_412_COUNT" 2>/dev/null || echo 0); echo $((n + 1)) > "$FAKE_412_COUNT"
      [ "$n" -ge "$FAKE_EXPORT_412_TIMES" ] || { echo "ERROR: (gcloud.sql.export.sql) HTTPError 412: The service account does not have the required permissions for the bucket." >&2; exit 1; }
    fi
    uri="$5"; shift 5; db=""
    while [ $# -gt 0 ]; do case "$1" in --database) db="$2"; shift 2 ;; *) shift ;; esac; done
    node "$FAKE_IAM_TOOL" has "$FAKE_IAM" "serviceAccount:fake-sa@fake.iam.gserviceaccount.com" roles/storage.objectCreator \
      || { echo "替身：HTTPError 412: The service account does not have the required permissions for the bucket." >&2; exit 1; }
    dest="$FAKE_GCS/${uri#gs://}"; mkdir -p "$(dirname "$dest")"
    docker exec -e PGPASSWORD="$ADMIN_PW" "$FAKE_PG_CONTAINER" pg_dump -U postgres -h 127.0.0.1 --no-owner -d "$db" > "$dest"
    if [ -n "${FAKE_CORRUPT_EXPORT:-}" ]; then head -c $(( $(wc -c < "$dest") / 2 )) "$dest" > "$dest.cut"; mv "$dest.cut" "$dest"; fi
    if [ -n "${FAKE_DROP_TABLE:-}" ]; then awk -v t="COPY $FAKE_DROP_TABLE " 'index($0, t) == 1 {skip=1} !skip {print} skip && $0 == "\\." {skip=0}' "$dest" > "$dest.cut"; mv "$dest.cut" "$dest"; fi ;;
  "storage cp "*) src="$3"; cp "$FAKE_GCS/${src#gs://}" "$4" ;;
  "auth application-default print-access-token") echo fake-token ;;
  "run services describe") # 替身：FAKE_SERVICE_MOUNTS=1 時服務有掛載點點簽金鑰
    if [ -n "${FAKE_SERVICE_MOUNTS:-}" ]; then
      echo '{"spec":{"template":{"spec":{"containers":[{"env":[{"name":"DOTTEDSIGN_CLIENT_ID","valueFrom":{"secretKeyRef":{"name":"dottedsign-client-id","key":"latest"}}},{"name":"DOTTEDSIGN_CLIENT_SECRET","valueFrom":{"secretKeyRef":{"name":"dottedsign-client-secret","key":"latest"}}}]}]}}}}'
    else
      echo '{"spec":{"template":{"spec":{"containers":[{"env":[{"name":"AUTH_SECRET","valueFrom":{"secretKeyRef":{"name":"auth-secret","key":"latest"}}}]}]}}}}'
    fi ;;
  "secrets versions access") echo "fake-$6-value" ;;   # 點點簽金鑰（#973）：假值，演練不連點點簽沙盒
  "storage ls -l") echo "      2048  2026-12-18T00:00:00Z  gs://fake/contract-1.pdf" ;;
  *) echo "替身 gcloud 不認得：$*" >&2; exit 2 ;;
esac
FAKE
chmod +x "$WORK/fakebin/gcloud"
export FAKE_LOG="$WORK/gcloud.log" ADMIN_PW FAKE_PG_CONTAINER="$SRC"
: > "$FAKE_LOG"
CTOKEN="fake-proj/fake-inst/rentpoc"
# 演練不得寫真的 Cloud Storage：種子寫本機
# 演練的種子不帶點點簽金鑰（SEED_DOTTEDSIGN=off）：帶了就會向真的沙盒建任務。金鑰的讀取路徑由 J2b 單獨驗證，那一步停在種子之前
cloudsql() { RESET_MODE=cloudsql PROJECT=fake-proj SQL_INSTANCE=fake-inst SCHEDULER_WAIT_SECONDS=0 SEED_FILE_STORE=local SEED_DOTTEDSIGN="${SEED_DOTTEDSIGN:-off}" PATH="$WORK/fakebin:$PATH" "$@"; }
psql_src -c "CREATE ROLE cloudsqlsuperuser NOLOGIN"

banner "J1. cloudsql 模式：gcloud 建的標記資料庫在連線端看不到（連線端不是指定的執行個體），停下"
if FAKE_OTHER_SERVER=1 cloudsql "$TOOLS/reset-demo.sh" >"$WORK/j1.txt" 2>&1; then echo "失敗：連線端看不到標記資料庫仍然執行" >&2; exit 1; fi
grep -m1 '看不到' "$WORK/j1.txt"
unchanged "$WORK/after-e.tsv"

banner "J2. cloudsql 模式：沒有 --confirm-wipe，只備份與驗證（含同一執行個體的暫存資料庫還原）"
cloudsql "$TOOLS/reset-demo.sh"
cat "$(latest_backup)/cloudsql-backup.txt"
unchanged "$WORK/after-e.tsv"
[ "$(can_login app_rw)" = t ] || { echo "失敗：只備份的執行結束後 app_rw 應該恢復登入" >&2; exit 1; }

banner "J2b. cloudsql 模式：點點簽金鑰從 Secret Manager 讀，不印出、不寫檔（沒有 --confirm-wipe，停在種子之前，不連沙盒）"
FAKE_SERVICE_MOUNTS=1 SEED_DOTTEDSIGN=secret-manager cloudsql "$TOOLS/reset-demo.sh" >"$WORK/j2b.txt" 2>&1
grep -q 'secrets versions access latest --secret dottedsign-client-id' "$FAKE_LOG" || { echo "失敗：沒有從 Secret Manager 讀 dottedsign-client-id" >&2; exit 1; }
grep -q 'secrets versions access latest --secret dottedsign-client-secret' "$FAKE_LOG" || { echo "失敗：沒有從 Secret Manager 讀 dottedsign-client-secret" >&2; exit 1; }
grep -m1 '點點簽金鑰：已從 Secret Manager 讀到' "$WORK/j2b.txt"
if grep -rq 'fake-dottedsign-client-' "$WORK/j2b.txt" "$(latest_backup)"; then echo "失敗：金鑰出現在輸出或備份目錄" >&2; exit 1; fi
echo "通過：金鑰只從 Secret Manager 讀，輸出與備份目錄都沒有金鑰"
unchanged "$WORK/after-e.tsv"

banner "J2c. cloudsql 模式：種子的簽署模式與示範站不一致，在動資料之前停下"
if FAKE_SERVICE_MOUNTS=1 SEED_DOTTEDSIGN=off cloudsql "$TOOLS/reset-demo.sh" >"$WORK/j2c1.txt" 2>&1; then echo "失敗：示範站有金鑰、種子卻設 off，仍然執行" >&2; exit 1; fi
grep -m1 '已掛載點點簽金鑰' "$WORK/j2c1.txt"
if SEED_DOTTEDSIGN=secret-manager cloudsql "$TOOLS/reset-demo.sh" >"$WORK/j2c2.txt" 2>&1; then echo "失敗：示範站沒有金鑰、種子卻帶金鑰，仍然執行" >&2; exit 1; fi
grep -m1 '沒有掛載點點簽金鑰' "$WORK/j2c2.txt"
[ "$(can_login app_rw)" = t ] || { echo "失敗：不一致停下後 app_rw 應該維持可登入（preflight 沒動資料庫）" >&2; exit 1; }
unchanged "$WORK/after-e.tsv"
echo "通過：不一致時在 preflight 停下，資料庫沒動"

banner "J3. cloudsql 模式：完整清空換新版"
cloudsql "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN"
cat "$FAKE_LOG" | cut -c1-110
[ "$(can_login app_rw)" = t ] || { echo "失敗：完成後 app_rw 應該可登入" >&2; exit 1; }

# 目標字串相符、而且備份做完的最後一個目錄（失敗得早的目錄只有 target.txt，沒有備份檔）
backup_for_token() { local d; for d in "$BACKUP_ROOT"/*/; do [ "$(cat "${d}target.txt" 2>/dev/null)" = "$1" ] && [ -s "${d}rentpoc.dump" ] && [ -s "${d}toc-count-source.txt" ] && echo "${d%/}"; done | tail -n 1 || true; }
snapshot() { ( cd "$1" && find . -type f | LC_ALL=C sort | xargs shasum | shasum | cut -d' ' -f1 ); }
cur() { db "$DEMO_ADMIN_URL" row-counts "$WORK/cur.tsv" >/dev/null; cp "$WORK/cur.tsv" "$1"; }
pause_count() { grep -c 'scheduler jobs pause' "$FAKE_LOG" || true; }
resume_count() { grep -c 'scheduler jobs resume' "$FAKE_LOG" || true; }

banner "K. 本次備份目錄不得覆蓋舊備份，不得在 repo 內"
OLD_BK="$(latest_backup)"
SNAP="$(snapshot "$OLD_BK")"
if "$TOOLS/reset-demo.sh" --backup-dir "$OLD_BK" >"$WORK/k1.txt" 2>&1; then echo "失敗：非空的備份目錄被覆蓋" >&2; exit 1; fi
grep -m1 '不得覆蓋舊備份' "$WORK/k1.txt"
[ "$(snapshot "$OLD_BK")" = "$SNAP" ] || { echo "失敗：舊備份被改動" >&2; exit 1; }
if "$TOOLS/reset-demo.sh" --backup-dir "$ROOT/.scratch/k-backup" >"$WORK/k2.txt" 2>&1; then echo "失敗：repo 內的備份目錄被接受" >&2; exit 1; fi
grep -m1 'repo 之內' "$WORK/k2.txt"
if BACKUP_ROOT="$ROOT/.scratch/k-root" "$TOOLS/reset-demo.sh" >"$WORK/k3.txt" 2>&1; then echo "失敗：repo 內的 BACKUP_ROOT 被接受" >&2; exit 1; fi
grep -m1 'repo 之內' "$WORK/k3.txt"
[ ! -e "$ROOT/.scratch/k-backup" ] && [ ! -e "$ROOT/.scratch/k-root" ] || { echo "失敗：在 repo 內建了目錄" >&2; exit 1; }
echo "通過：舊備份沒被改動，repo 內的目錄都被擋下"

banner "L. 清空階段刪庫失敗（資料庫還在）：不得說已清空，自動恢復 app_rw 與排程"
cur "$WORK/before-l.tsv"
P0="$(pause_count)"; R0="$(resume_count)"
if FAKE_FAIL_DELETE=1 cloudsql "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/l.txt" 2>&1; then echo "失敗：刪庫失敗卻沒有停" >&2; exit 1; fi
sed -n '/========== 失敗/,$p' "$WORK/l.txt" | head -8
if grep -q '已清空或只做完一半' "$WORK/l.txt"; then echo "失敗：資料庫還在卻說已清空" >&2; exit 1; fi
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 沒有自動恢復登入" >&2; exit 1; }
[ ! -e "$BACKUP_ROOT/WIPE-IN-PROGRESS.txt" ] || { echo "失敗：資料庫還在卻留下清空標記" >&2; exit 1; }
[ $(( $(pause_count) - P0 )) -eq 5 ] && [ $(( $(resume_count) - R0 )) -eq 5 ] || { echo "失敗：排程沒有暫停後恢復" >&2; exit 1; }
unchanged "$WORK/before-l.tsv"
echo "通過：刪庫失敗 = 沒有清空；app_rw 與排程已自動恢復，資料庫沒動"

banner "M. 刪庫之後、建庫之前失敗：標記擋下重跑，一鍵還原在目標庫不存在時成功"
cur "$WORK/before-m.tsv"
if FAKE_FAIL_CREATE=1 cloudsql "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/m.txt" 2>&1; then echo "失敗：建庫失敗卻沒有停" >&2; exit 1; fi
sed -n '/========== 失敗/,$p' "$WORK/m.txt" | head -12
M_DIR="$(head -n 1 "$BACKUP_ROOT/WIPE-IN-PROGRESS.txt")"
echo "清空前那一次的備份目錄（取自標記）：$M_DIR"
grep -q "清空前那一次的備份目錄：$M_DIR" "$WORK/m.txt" || { echo "失敗：提示沒有印出清空前那一次的目錄" >&2; exit 1; }
[ "$(db_exists rentpoc)" = no ] || { echo "失敗：這個情境應該是目標庫不存在" >&2; exit 1; }
[ "$(can_login app_rw)" = f ] || { echo "失敗：清空後失敗，app_rw 應該維持不能登入" >&2; exit 1; }
if cloudsql "$TOOLS/reset-demo.sh" >"$WORK/m2.txt" 2>&1; then echo "失敗：清空到一半後重跑沒有被擋" >&2; exit 1; fi
grep -m1 '不得重跑' "$WORK/m2.txt"
cloudsql "$TOOLS/restore-backup.sh" --backup-dir "$M_DIR" --confirm-wipe "$CTOKEN"
[ ! -e "$BACKUP_ROOT/WIPE-IN-PROGRESS.txt" ] || { echo "失敗：還原成功後標記沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：還原後 app_rw 應該恢復登入" >&2; exit 1; }
unchanged "$WORK/before-m.tsv"
echo "通過：目標庫不存在時，restore-backup.sh（cloudsql 模式）一鍵還原成功，筆數與清空前相同"
psql_src -c "REASSIGN OWNED BY cloudsqlsuperuser TO postgres"
psql_src -c "DROP ROLE cloudsqlsuperuser"

banner "N. sql 模式：手動刪庫後（目標庫不存在）一鍵還原"
psql_src -c "DROP DATABASE rentpoc WITH (FORCE)"
"$TOOLS/restore-backup.sh" --backup-dir "$(backup_for_token "$TOKEN")" --confirm-wipe "$TOKEN"
[ "$(can_login app_rw)" = t ] || { echo "失敗：還原後 app_rw 應該恢復登入" >&2; exit 1; }
echo "通過：sql 模式目標庫不存在時一鍵還原成功（筆數、擁有者與權限、sequence、項目數都已比對）"

banner "O. 備份目錄的目標與還原目標不同：被擋下"
S_DIR="$(backup_for_token "$TOKEN")"
C_DIR="$(backup_for_token "$CTOKEN")"
echo "sql 備份 ${S_DIR}；cloudsql 備份 $C_DIR"
cur "$WORK/before-o.tsv"
if DEMO_ADMIN_URL="$BASE/otherdb" "$TOOLS/restore-backup.sh" --backup-dir "$S_DIR" --confirm-wipe "127.0.0.1/otherdb" >"$WORK/o1.txt" 2>&1; then echo "失敗：sql 備份被還原到另一個資料庫" >&2; exit 1; fi
grep -m1 '不是這個目標的備份' "$WORK/o1.txt"
if cloudsql "$TOOLS/restore-backup.sh" --backup-dir "$S_DIR" --confirm-wipe "$CTOKEN" >"$WORK/o2.txt" 2>&1; then echo "失敗：sql 備份被還原到 cloudsql 目標" >&2; exit 1; fi
grep -m1 '不是這個目標的備份' "$WORK/o2.txt"
if "$TOOLS/restore-backup.sh" --backup-dir "$C_DIR" --confirm-wipe "$TOKEN" >"$WORK/o3.txt" 2>&1; then echo "失敗：cloudsql 備份被還原到 sql 目標" >&2; exit 1; fi
grep -m1 '不是這個目標的備份' "$WORK/o3.txt"
[ "$(db_exists otherdb)" = no ] || { echo "失敗：被擋下的還原仍建了資料庫" >&2; exit 1; }
unchanged "$WORK/before-o.tsv"
echo "通過：三種跨目標的還原都被擋下，資料庫沒動"

# --- P：受限身分。Cloud SQL 的 postgres 不是 superuser，沒有 BYPASSRLS，三個擁有者角色只有 SET 沒有 INHERIT，
# 所有組織表與稽核表 FORCE RLS，所以逐表讀取與 pg_dump 都被擋下。這裡在本機容器造出同樣的身分
banner "P. 受限身分：讀不到 FORCE RLS 的資料表，備份改走 Cloud SQL 匯出"
FAKE_GCS="$WORK/fake-gcs"; mkdir -p "$FAKE_GCS"
FAKE_IAM="$WORK/fake-bucket-iam.json"
FAKE_IAM_TOOL="$WORK/fakebin/iam.mjs"
cat > "$FAKE_IAM_TOOL" <<'IAMJS'
import { readFileSync, writeFileSync } from 'node:fs';
const [op, file, member, role] = process.argv.slice(2);
const policy = JSON.parse(readFileSync(file, 'utf8'));
let b = policy.bindings.find((x) => x.role === role);
const has = !!b && b.members.includes(member);
if (op === 'has') process.exit(has ? 0 : 1);
if (op === 'add' && !has) { if (!b) policy.bindings.push((b = { role, members: [] })); b.members.push(member); }
if (op === 'remove' && has) { b.members = b.members.filter((m) => m !== member); if (b.members.length === 0) policy.bindings = policy.bindings.filter((x) => x !== b); }
policy.etag = String(Math.random());
writeFileSync(file, JSON.stringify(policy));
IAMJS
echo '{"bindings":[{"role":"roles/storage.admin","members":["serviceAccount:rent-poc-runtime@fake.iam.gserviceaccount.com"]}],"etag":"0"}' > "$FAKE_IAM"
iam_same() { node -e 'const f=(p)=>{const d=JSON.parse(require("fs").readFileSync(p,"utf8"));delete d.etag;return JSON.stringify(d)};process.exit(f(process.argv[1])===f(process.argv[2])?0:1)' "$FAKE_IAM" "$WORK/fake-bucket-iam.orig.json"; }
cp "$FAKE_IAM" "$WORK/fake-bucket-iam.orig.json"
FAKE_412_COUNT="$WORK/fake-412-count"
export FAKE_GCS FAKE_IAM FAKE_IAM_TOOL FAKE_412_COUNT
psql_src -c "CREATE ROLE cloudsqlsuperuser NOLOGIN"
psql_src -c "GRANT ALL ON SCHEMA public TO cloudsqlsuperuser"   # 真示範站的 public 結構描述有這條權限，匯出檔也有
psql_src -c "CREATE ROLE rehearsal_admin LOGIN CREATEROLE CREATEDB PASSWORD 'rehearsal-restricted' IN ROLE cloudsqlsuperuser"
# 真站的 postgres 對三個擁有者角色的成員表是 admin=false、inherit=false、set=true，但它能 GRANT app_owner、app_rw 給別的角色（主控 2026-12-19 在交易內實測，已 ROLLBACK）：
# Cloud SQL 讓 cloudsqlsuperuser 的成員管理非 superuser 的角色。本機用 ADMIN 選項近似，所以 dev 上原樣的 0001（重新授權擁有者角色）能重跑。
# 成員資格比對只看 inherit 與 set，不看 admin：重新授權可能改動 admin 旗標，不影響能不能 SET ROLE
psql_src -c "GRANT app_owner, audit_owner, vault_owner TO rehearsal_admin WITH ADMIN TRUE, INHERIT FALSE, SET TRUE"
psql_src -c "GRANT app_rw TO rehearsal_admin WITH ADMIN TRUE, INHERIT TRUE, SET FALSE"
# 真站的 postgres 能 ALTER ROLE app_rw（2026-12-19 實測），雖然成員表沒有它的 ADMIN：Cloud SQL 讓 cloudsqlsuperuser 的成員管理非 superuser 的角色。
# 本機用 ADMIN 選項近似。demo_seeder 在真站是 postgres 自己建的（建立者），本機是之前的步驟用 superuser 建的，所以補上
psql_src -c "GRANT demo_seeder TO rehearsal_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
RURL="postgres://rehearsal_admin:rehearsal-restricted@127.0.0.1:$SRC_PORT/rentpoc"
PRE_P="$WORK/before-p.tsv"; cur "$PRE_P"
FORCE_BEFORE="$(psql_src -c "SELECT count(*) FROM pg_class WHERE relforcerowsecurity")"
MEM_BEFORE="$(psql_src -c "SELECT string_agg(DISTINCT r.rolname || ':' || m.inherit_option || m.set_option, ',' ORDER BY r.rolname || ':' || m.inherit_option || m.set_option) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'rehearsal_admin'")"
echo "受限身分的屬性："
psql_src -c "SELECT 'superuser=' || rolsuper || ' bypassrls=' || rolbypassrls || ' createrole=' || rolcreaterole FROM pg_roles WHERE rolname = 'rehearsal_admin'"
restricted() { DEMO_ADMIN_URL="$RURL" EXPORT_BUCKET=fake-bucket cloudsql "$@"; }

echo "P0. 這個身分真的讀不到（演練的前提）"
if DB_URL="$RURL" node "$TOOLS/db-check.mjs" preflight >"$WORK/p0.txt" 2>&1; then echo "失敗：受限身分讀得到全部資料，演練沒有涵蓋這個情況" >&2; exit 1; fi
grep -m2 '讀不到\|RLS' "$WORK/p0.txt"

echo "P1. 沒設 EXPORT_BUCKET：停在動資料之前"
P0="$(pause_count)"
if DEMO_ADMIN_URL="$RURL" cloudsql "$TOOLS/reset-demo.sh" >"$WORK/p1.txt" 2>&1; then echo "失敗：沒設 EXPORT_BUCKET 仍然執行" >&2; exit 1; fi
grep -m1 'EXPORT_BUCKET' "$WORK/p1.txt"
[ "$(pause_count)" -eq "$P0" ] || { echo "失敗：停下之前就暫停了排程" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 被動到" >&2; exit 1; }
unchanged "$PRE_P"

echo "P2. 受限身分要清空但沒設 APP_OWNER_URL：停在動資料之前"
if APP_OWNER_URL="" restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p2.txt" 2>&1; then echo "失敗：受限身分清空沒設 APP_OWNER_URL 仍然執行" >&2; exit 1; fi
grep -m1 'APP_OWNER_URL' "$WORK/p2.txt"
[ "$(pause_count)" -eq "$P0" ] || { echo "失敗：停下之前就暫停了排程" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 被動到" >&2; exit 1; }
unchanged "$PRE_P"

echo "P3. 匯出失敗（暫時授權之後）：bucket 授權、app_rw、排程都自動恢復"
P0="$(pause_count)"; R0="$(resume_count)"
if FAKE_FAIL_EXPORT=1 restricted "$TOOLS/reset-demo.sh" >"$WORK/p3.txt" 2>&1; then echo "失敗：匯出失敗卻沒有停" >&2; exit 1; fi
sed -n '/========== 失敗/,$p' "$WORK/p3.txt" | head -6
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 沒有自動恢復登入" >&2; exit 1; }
[ $(( $(pause_count) - P0 )) -eq 5 ] && [ $(( $(resume_count) - R0 )) -eq 5 ] || { echo "失敗：排程沒有暫停後恢復" >&2; exit 1; }
grep -q '撤掉' "$(latest_backup)/export-iam.txt" || { echo "失敗：export-iam.txt 沒有撤掉的紀錄" >&2; exit 1; }
unchanged "$PRE_P"

echo "P3b. 授權還沒傳到（前 2 次匯出回 412）：重試後通過；一直 412：在上限內停下，授權撤掉，資料不動"
rm -f "$FAKE_412_COUNT"
EXPORT_RETRY_DELAY=1 FAKE_EXPORT_412_TIMES=2 restricted "$TOOLS/reset-demo.sh" >"$WORK/p3b.txt" 2>&1 || { tail -n 20 "$WORK/p3b.txt" >&2; echo "失敗：412 重試後應該通過" >&2; exit 1; }
[ "$(grep -c '授權還沒傳到' "$WORK/p3b.txt")" -eq 2 ] || { echo "失敗：應該重試 2 次" >&2; exit 1; }
grep -q '^備份已驗證能還原' "$WORK/p3b.txt" || { echo "失敗：重試後沒有驗證通過" >&2; exit 1; }
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
rm -f "$FAKE_412_COUNT"
if EXPORT_RETRY_DELAY=1 EXPORT_IAM_WAIT_SECONDS=3 FAKE_EXPORT_412_TIMES=999 restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p3c.txt" 2>&1; then echo "失敗：一直 412 卻通過" >&2; exit 1; fi
grep -q '仍然沒有生效' "$WORK/p3c.txt" || { echo "失敗：沒有說明授權一直沒生效" >&2; exit 1; }
! grep -q '== \[wipe\]' "$WORK/p3c.txt" || { echo "失敗：匯出沒成功卻進了 wipe 階段" >&2; exit 1; }
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 沒有自動恢復登入" >&2; exit 1; }
unchanged "$PRE_P"
rm -f "$FAKE_412_COUNT"

echo "P4. 匯出檔被截斷：驗證不通過，資料與授權恢復原狀"
if FAKE_CORRUPT_EXPORT=1 restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p4.txt" 2>&1; then echo "失敗：匯出檔被截斷卻通過" >&2; exit 1; fi
grep -m1 '結尾標記' "$WORK/p4.txt"
! grep -q '== \[wipe\]' "$WORK/p4.txt" || { echo "失敗：匯出沒驗證通過卻進了 wipe 階段" >&2; exit 1; }
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 沒有自動恢復登入" >&2; exit 1; }
unchanged "$PRE_P"

echo "P5. 匯出檔少了一張資料表：驗證不通過"
if FAKE_DROP_TABLE=org.properties restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p5.txt" 2>&1; then echo "失敗：匯出檔少了資料表卻通過" >&2; exit 1; fi
grep -m1 'org.properties' "$WORK/p5.txt"
! grep -q '== \[wipe\]' "$WORK/p5.txt" || { echo "失敗：匯出少了資料表卻進了 wipe 階段" >&2; exit 1; }
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 沒有自動恢復登入" >&2; exit 1; }
unchanged "$PRE_P"

echo "P5b. 整台備份不是 SUCCESSFUL：連帶 --confirm-wipe 也在 wipe 之前停下"
if FAKE_BACKUP_STATUS=FAILED restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p5b.txt" 2>&1; then echo "失敗：整台備份失敗卻通過" >&2; exit 1; fi
! grep -q '== \[wipe\]' "$WORK/p5b.txt" || { echo "失敗：整台備份失敗卻進了 wipe 階段" >&2; exit 1; }
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：app_rw 沒有自動恢復登入" >&2; exit 1; }
unchanged "$PRE_P"

echo "P6. 只備份：匯出、還原到本機、比對，全部相符"
restricted "$TOOLS/reset-demo.sh" | tee "$WORK/p6.txt" | tail -n 14
grep -q '^備份已驗證能還原，筆數與物件數相符。' "$WORK/p6.txt" || { echo "失敗：沒有看到驗證通過的訊息" >&2; exit 1; }
P6_DIR="$(latest_backup)"
for f in rentpoc.export.sql rentpoc.export.sql.sha256 owners-source.tsv fingerprint-portable-source.tsv row-counts-source.tsv export-iam.txt cloudsql-backup.txt; do
  [ -s "$P6_DIR/$f" ] || { echo "失敗：備份目錄缺 $f" >&2; exit 1; }
done
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：只備份結束後 app_rw 應該恢復登入" >&2; exit 1; }
unchanged "$PRE_P"
# 受限身分的系統目錄權限沒有被動過：它還是讀不到，還是非 superuser
if DB_URL="$RURL" node "$TOOLS/db-check.mjs" preflight >/dev/null 2>&1; then echo "失敗：跑完後受限身分變得讀得到" >&2; exit 1; fi
[ "$(psql_src -c "SELECT string_agg(DISTINCT r.rolname || ':' || m.inherit_option || m.set_option, ',' ORDER BY r.rolname || ':' || m.inherit_option || m.set_option) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'rehearsal_admin'")" = "$MEM_BEFORE" ] || { echo "失敗：受限身分的角色成員關係被改動" >&2; exit 1; }
[ "$(psql_src -c "SELECT count(*) FROM pg_class WHERE relforcerowsecurity")" = "$FORCE_BEFORE" ] || { echo "失敗：FORCE RLS 的資料表數量變了" >&2; exit 1; }
echo "通過：受限身分只備份成功；bucket 授權、app_rw、排程全部恢復；資料庫的角色與 RLS 設定沒有被動"
echo "P7. 受限身分清空換新版：整台備份 SUCCESSFUL 加匯出驗證通過，之後 migrate、seeder、seed、smoke 走得通"
restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p7.txt" 2>&1 || { tail -n 30 "$WORK/p7.txt" >&2; echo "失敗：受限身分清空沒有走完" >&2; exit 1; }
grep -m1 '受限身分的清空閘門通過' "$WORK/p7.txt"
for st in wipe migrate seeder seed smoke resume; do grep -q "== \[$st\]" "$WORK/p7.txt" || { echo "失敗：沒有走到 $st 階段" >&2; exit 1; }; done
grep -m1 'migration 紀錄' "$WORK/p7.txt"
grep -m1 '全部完成' "$WORK/p7.txt"
iam_same || { echo "失敗：bucket 的暫時授權沒有撤掉" >&2; exit 1; }
[ "$(can_login app_rw)" = t ] || { echo "失敗：清空換新版後 app_rw 應該可登入" >&2; exit 1; }
[ "$(can_login demo_seeder)" = f ] || { echo "失敗：種子跑完後 demo_seeder 仍可登入" >&2; exit 1; }
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-p7.tsv" >/dev/null
awk -F'\t' '$1 == "org.properties" && $2 > 0 {ok=1} END {exit ok ? 0 : 1}' "$WORK/after-p7.tsv" || { echo "失敗：新示範資料沒有進去" >&2; exit 1; }
[ "$(psql_src -d rentpoc -c "SELECT count(*) FROM pg_class WHERE relforcerowsecurity")" -gt 0 ] || { echo "失敗：新結構沒有 FORCE RLS" >&2; exit 1; }
[ "$(psql_src -c "SELECT string_agg(DISTINCT r.rolname || ':' || m.inherit_option || m.set_option, ',' ORDER BY r.rolname || ':' || m.inherit_option || m.set_option) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'rehearsal_admin'")" = "$MEM_BEFORE" ] || { echo "失敗：受限身分的角色成員關係被改動" >&2; exit 1; }
echo "通過：受限身分清空換新版走完，授權、app_rw、demo_seeder 都恢復，角色成員關係沒變"

echo "P8. 受限身分清空後失敗（建庫失敗）：提示只指向整台備份，restore-backup.sh 拒絕並印出整台備份的方法"
if FAKE_FAIL_CREATE=1 restricted "$TOOLS/reset-demo.sh" --confirm-wipe "$CTOKEN" >"$WORK/p8.txt" 2>&1; then echo "失敗：建庫失敗卻沒有停" >&2; exit 1; fi
sed -n '/========== 失敗/,$p' "$WORK/p8.txt" | head -14
grep -q 'gcloud sql backups restore' "$WORK/p8.txt" || { echo "失敗：提示沒有整台備份的還原指令" >&2; exit 1; }
! grep -q 'restore-backup.sh --backup-dir' "$WORK/p8.txt" || { echo "失敗：受限身分的提示不該指向 restore-backup.sh" >&2; exit 1; }
! grep -q 'rentpoc.dump' "$WORK/p8.txt" || { echo "失敗：受限身分的提示不該提到不存在的 .dump" >&2; exit 1; }
P8_DIR="$(head -n 1 "$BACKUP_ROOT/WIPE-IN-PROGRESS.txt")"
[ -s "$P8_DIR/cloudsql-backup.txt" ] && [ ! -e "$P8_DIR/rentpoc.dump" ] || { echo "失敗：備份目錄的內容不是受限身分的樣子" >&2; exit 1; }
[ "$(can_login app_rw)" = f ] || { echo "失敗：清空後失敗，app_rw 應該維持不能登入" >&2; exit 1; }
if restricted "$TOOLS/restore-backup.sh" --backup-dir "$P8_DIR" --confirm-wipe "$CTOKEN" >"$WORK/p8b.txt" 2>&1; then echo "失敗：restore-backup.sh 接受了沒有 .dump 的備份" >&2; exit 1; fi
grep -m1 'gcloud sql backups restore' "$WORK/p8b.txt"
grep -q '受限身分做的' "$WORK/p8b.txt" || { echo "失敗：restore-backup.sh 沒說明為什麼不能用" >&2; exit 1; }
rm -f "$BACKUP_ROOT/WIPE-IN-PROGRESS.txt"
psql_src -c "ALTER ROLE app_rw LOGIN"
echo "通過：清空後失敗時，提示與 restore-backup.sh 都只指向整台備份"
psql_src -c "DROP OWNED BY rehearsal_admin"
psql_src -c "DROP ROLE rehearsal_admin"
psql_src -c "REVOKE ALL ON SCHEMA public FROM cloudsqlsuperuser"
psql_src -c "REASSIGN OWNED BY cloudsqlsuperuser TO postgres"
psql_src -c "DROP ROLE cloudsqlsuperuser"
echo
echo "演練全部完成。演練用的備份與紀錄在 ${WORK}（repo 之外，不進版本控管）。"
