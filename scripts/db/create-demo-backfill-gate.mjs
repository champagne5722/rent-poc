// 安裝補示範資料的登入閘門（#1252，db/demo-backfill-gate.sql）：開關種子登入的兩個資料庫函式，和流程檢查的閘門無關。
// 只對示範站執行，正式環境的部署不得呼叫它。
// 由 scripts/demo-backfill/setup-access.mjs 呼叫。可重複執行。
// 帶 --check 時只查不改：已安裝而且內容、權限都符合時結束碼 0，不符合時 3。
//   ADMIN_DATABASE_URL  建立種子角色的管理者，連到 postgres 資料庫（不是業務資料庫）
//   BACKFILL_DB_LOGIN   補資料專用身分的資料庫登入名稱。含專案 ID，不印出
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const { ADMIN_DATABASE_URL: url, BACKFILL_DB_LOGIN: login } = process.env;
if (!url || !login) {
  console.error('缺少環境變數 ADMIN_DATABASE_URL 或 BACKFILL_DB_LOGIN');
  process.exit(1);
}
const sql = readFileSync(new URL('../../db/demo-backfill-gate.sql', import.meta.url), 'utf8');
/** 安裝時記在 schema 的註解。檔案改過之後 --check 會回不符合，重跑設定腳本就會更新。 */
const version = `sha256:${createHash('sha256').update(sql).digest('hex')}`;

// 不符合的情況：沒安裝或版本不同、專用身分不能開關門、別的身分也能、專用身分有別的角色、種子的角色有不會失效的登入
const CHECK = `
  WITH f AS (SELECT p.oid, p.proowner, p.proacl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'demo_backfill' AND p.proname IN ('open_seeder_login', 'close_seeder_login') AND p.prosecdef)
  SELECT (SELECT obj_description(oid, 'pg_namespace') FROM pg_namespace WHERE nspname = 'demo_backfill') = $2
     AND (SELECT count(*) FROM f) = 2
     AND (SELECT bool_and(has_function_privilege(r.oid, f.oid, 'EXECUTE')) FROM f)
     AND NOT EXISTS (SELECT 1 FROM f, aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a WHERE a.grantee NOT IN (f.proowner, r.oid))
     AND NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid AND g.rolname <> 'cloudsqliamserviceaccount')
     AND NOT EXISTS (SELECT 1 FROM pg_roles s WHERE s.rolname = 'demo_seeder' AND s.rolcanlogin AND (s.rolvaliduntil IS NULL OR s.rolvaliduntil = 'infinity'))
     AS ok
    FROM pg_roles r WHERE r.rolname = $1`;

const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 });
try {
  await client.connect();
  if (process.argv[2] === '--check') {
    process.exitCode = (await client.query(CHECK, [login, version])).rows[0]?.ok === true ? 0 : 3;
  } else {
    await client.query(`SELECT set_config('demo_backfill.login_role', $1, false)`, [login]);
    await client.query(sql);
    await client.query(`COMMENT ON SCHEMA demo_backfill IS ${client.escapeLiteral(version)}`);
    console.log('種子登入的閘門已安裝，種子的角色目前不能登入');
  }
} catch (error) {
  console.error(`種子登入的閘門安裝失敗：${String(error?.message ?? error).replaceAll(login, '<專用使用者>')}（錯誤碼 ${error?.code ?? '無'}）`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
