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
#   F. 故意讓種子失敗：腳本停下並印出還原方法，再用 restore-backup.sh 還原，筆數與失敗前相同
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
WORK="${REHEARSAL_DIR:-$ROOT/.scratch/demo-reset-rehearsal}"
mkdir -p "$WORK/files/signed" "$WORK/files/general"

CREATED=""
cleanup() {
  for c in $CREATED; do docker rm -f "$c" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

for c in $SRC $VER; do
  if docker ps -a --format '{{.Names}}' | grep -qx "$c"; then echo "容器 $c 已存在，停止（不碰別人的容器）" >&2; exit 65; fi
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
if "$TOOLS/reset-demo.sh" --confirm-wipe wrongname >"$WORK/d.txt" 2>&1; then echo "失敗：打錯名稱仍然執行" >&2; exit 1; fi
tail -n 3 "$WORK/d.txt"
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-d.tsv" >/dev/null
db "$DEMO_ADMIN_URL" compare "$WORK/before.tsv" "$WORK/after-d.tsv"

banner "E. 完整清空換新版"
"$TOOLS/reset-demo.sh" --confirm-wipe rentpoc
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-e.tsv"
echo "清空前後的檔案儲存區：$(find "$WORK/files" -type f | wc -l | tr -d ' ') 個檔案（沒有被刪）"

banner "F. 種子故意失敗，停下，用備份還原"
if SEED_SCRIPT=db:no-such-script "$TOOLS/reset-demo.sh" --confirm-wipe rentpoc >"$WORK/f.txt" 2>&1; then echo "失敗：種子壞了卻沒有停" >&2; exit 1; fi
sed -n '/========== 失敗/,$p' "$WORK/f.txt" | head -20
F_BACKUP="$(ls -1d "$BACKUP_ROOT"/* | tail -1)"
echo "還原 $F_BACKUP"
"$TOOLS/restore-backup.sh" --backup-dir "$F_BACKUP" --confirm-wipe rentpoc
db "$DEMO_ADMIN_URL" row-counts "$WORK/after-f.tsv" >/dev/null
db "$DEMO_ADMIN_URL" compare "$WORK/after-e.tsv" "$WORK/after-f.tsv"
echo
echo "演練全部完成。演練用的備份與紀錄在 $WORK（不進版本控管）。"
