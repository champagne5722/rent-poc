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
  for c in $CREATED; do docker rm -f "$c" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

for c in $SRC $VER; do
  if grep -qx "$c" <<<"$(docker ps -a --format '{{.Names}}')"; then echo "容器 $c 已存在，停止（不碰別人的容器）" >&2; exit 65; fi
done
start_pg() { # start_pg <名稱> <port>
  docker run -d --name "$1" -p "127.0.0.1:$2:5432" -e POSTGRES_PASSWORD="$ADMIN_PW" postgres:18 >/dev/null
  CREATED="$CREATED $1"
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
DATABASE_URL="$APP_RW_URL" npm run --silent db:seed-mock | tail -n 4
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
psql_src -c "DROP ROLE cloudsqlsuperuser"
echo "H3. 舊的確認字串（只有資料庫名稱）"
if "$TOOLS/reset-demo.sh" --confirm-wipe rentpoc >"$WORK/h3.txt" 2>&1; then echo "失敗：舊確認字串仍然被接受" >&2; exit 1; fi
tail -n 1 "$WORK/h3.txt"
[ "$(can_login app_rw)" = t ] || { echo "失敗：清空前就停下，app_rw 應該保持可登入" >&2; exit 1; }
unchanged "$WORK/after-e.tsv"
echo "通過：三種不符都在動資料之前停下"

# --- I：seeder 階段中斷。PR 907 的 create-demo-seeder.mjs 不在這個分支，用替身腳本演練「收回登入」這件事
cat > "$WORK/stub-seeder.mjs" <<'STUB'
import { createRequire } from 'node:module';
// 替身放在 repo 之外，從 repo（腳本的工作目錄）解析 pg
const { Client } = createRequire(`${process.cwd()}/package.json`)('pg');
const c = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
await c.connect();
const { rowCount } = await c.query("SELECT 1 FROM pg_roles WHERE rolname = 'demo_seeder'");
if (rowCount === 0) await c.query('CREATE ROLE demo_seeder NOLOGIN');
await c.query('GRANT app_rw TO demo_seeder');
await c.query(`ALTER ROLE demo_seeder LOGIN PASSWORD ${c.escapeLiteral(process.env.DEMO_SEEDER_PASSWORD)}`);
console.log('替身：demo_seeder 已可登入');
await c.end();
STUB
export SEEDER_SCRIPT="$WORK/stub-seeder.mjs"

banner "I1. seeder 之後種子失敗：demo_seeder 必須被收回登入"
if SEED_SCRIPT=db:no-such-script "$TOOLS/reset-demo.sh" --confirm-wipe "$TOKEN" >"$WORK/i1.txt" 2>&1; then echo "失敗：種子壞了卻沒有停" >&2; exit 1; fi
grep -m1 '替身' "$WORK/i1.txt"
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
unset SEEDER_SCRIPT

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
  "sql backups describe") echo SUCCESSFUL ;;
  "sql databases delete")
    [ -z "${FAKE_OTHER_SERVER:-}" ] || exit 0   # 替身：這個指令落在「別的伺服器」，連線端看不到
    [ "$4" = rentpoc ] && [ -n "${FAKE_FAIL_DELETE:-}" ] && { echo "替身：刪庫失敗" >&2; exit 1; }
    sql -c "DROP DATABASE IF EXISTS \"$4\" WITH (FORCE)" ;;
  "sql databases create")
    [ -z "${FAKE_OTHER_SERVER:-}" ] || exit 0
    [ "$4" = rentpoc ] && [ -n "${FAKE_FAIL_CREATE:-}" ] && { echo "替身：建庫失敗" >&2; exit 1; }
    sql -c "CREATE DATABASE \"$4\"" ;;
  "storage ls -l") echo "      2048  2026-12-18T00:00:00Z  gs://fake/contract-1.pdf" ;;
  *) echo "替身 gcloud 不認得：$*" >&2; exit 2 ;;
esac
FAKE
chmod +x "$WORK/fakebin/gcloud"
export FAKE_LOG="$WORK/gcloud.log" ADMIN_PW FAKE_PG_CONTAINER="$SRC"
: > "$FAKE_LOG"
CTOKEN="fake-proj/fake-inst/rentpoc"
cloudsql() { RESET_MODE=cloudsql PROJECT=fake-proj SQL_INSTANCE=fake-inst SCHEDULER_WAIT_SECONDS=0 PATH="$WORK/fakebin:$PATH" "$@"; }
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
psql_src -c "DROP ROLE cloudsqlsuperuser"

banner "N. sql 模式：手動刪庫後（目標庫不存在）一鍵還原"
psql_src -c "DROP DATABASE rentpoc WITH (FORCE)"
"$TOOLS/restore-backup.sh" --backup-dir "$(backup_for_token "$TOKEN")" --confirm-wipe "$TOKEN"
[ "$(can_login app_rw)" = t ] || { echo "失敗：還原後 app_rw 應該恢復登入" >&2; exit 1; }
echo "通過：sql 模式目標庫不存在時一鍵還原成功（筆數、擁有者與權限、sequence、項目數都已比對）"

banner "O. 備份目錄的目標與還原目標不同：被擋下"
S_DIR="$(backup_for_token "$TOKEN")"
C_DIR="$(backup_for_token "$CTOKEN")"
echo "sql 備份 $S_DIR；cloudsql 備份 $C_DIR"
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
echo
echo "演練全部完成。演練用的備份與紀錄在 $WORK（repo 之外，不進版本控管）。"
