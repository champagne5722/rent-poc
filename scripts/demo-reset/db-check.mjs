// 示範站清空換新版的資料庫小工具（#860）。由 reset-demo.sh 呼叫，連線字串只從環境變數 DB_URL 讀，不放在命令列（ps 看得到）。
// 子命令：
//   preflight                    確認這個身分讀得到全部資料（RLS 不會讓 pg_dump 與筆數比對少東西）。不行時以 2 結束
//   migrations-count             印出 control.schema_migrations 的筆數
//   row-counts <輸出檔>           每張資料表的精確筆數，寫成「表名 TAB 筆數」
//   compare <原庫檔> <還原檔>      比對兩份筆數。有差異以 1 結束
//   lock-seeder                  種子跑完後讓 demo_seeder 不能登入、清掉密碼
//   ensure-roles                 補建 NOLOGIN 的角色，讓備份能還原到沒有這些角色的本機資料庫
//   recreate-db <資料庫名稱>       刪除並重建資料庫（DB_URL 必須連到別的資料庫，例如 postgres）
//   drop-db <資料庫名稱>           刪除資料庫（驗證用的暫存庫）
import { readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import { diffCounts, formatCounts, parseCounts, redactSecrets } from './lib.mjs';

const [command, ...args] = process.argv.slice(2);
const url = process.env.DB_URL;
const quote = (name) => `"${name.replace(/"/g, '""')}"`;

async function withClient(fn) {
  if (!url) throw new Error('缺少環境變數 DB_URL');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** 使用者資料表：排除系統 schema 與分割表的子表（父表的筆數已含子表）。 */
async function listTables(client) {
  const { rows } = await client.query(`
    SELECT n.nspname AS schema, c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%'
     ORDER BY 1, 2`);
  return rows;
}

async function rowCounts(client) {
  await client.query('SET row_security = off');
  const counts = new Map();
  for (const { schema, name } of await listTables(client)) {
    const { rows } = await client.query(`SELECT count(*)::bigint AS n FROM ${quote(schema)}.${quote(name)}`);
    counts.set(`${schema}.${name}`, Number(rows[0].n));
  }
  // 資料之外的物件數。還原漏了政策、索引、函式或觸發器時，資料筆數仍然相符，所以另外比對
  const objects = {
    '#政策(pg_policy)': 'SELECT count(*) FROM pg_policy',
    '#索引(pg_index,非系統)': `SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_toast%'`,
    '#函式(非擴充套件)': `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`,
    '#觸發器(非內部)': 'SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal',
    '#檢視表': `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'v' AND n.nspname NOT IN ('pg_catalog','information_schema')`,
  };
  for (const [label, sql] of Object.entries(objects)) counts.set(label, Number((await client.query(sql)).rows[0].count));
  return counts;
}

async function preflight() {
  await withClient(async (client) => {
    const { rows } = await client.query(
      `SELECT current_user AS who, version() AS v, r.rolsuper, r.rolbypassrls
         FROM pg_roles r WHERE r.rolname = current_user`,
    );
    const me = rows[0];
    console.log(`伺服器：${me.v.split(' ').slice(0, 2).join(' ')}；身分 ${me.who}（superuser=${me.rolsuper}，bypassrls=${me.rolbypassrls}）`);
    // pg_dump 一律設 row_security=off。身分受 RLS 管轄時，讀有 RLS 的表會丟錯，備份會失敗或少資料
    await client.query('SET row_security = off');
    const rls = await client.query(`
      SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r','p') AND c.relrowsecurity AND n.nspname NOT IN ('pg_catalog','information_schema')
       ORDER BY 1, 2`);
    console.log(`有 RLS 的資料表：${rls.rows.length} 張`);
    for (const { schema, name } of rls.rows) {
      try {
        await client.query(`SELECT 1 FROM ${quote(schema)}.${quote(name)} LIMIT 1`);
      } catch (e) {
        console.error(`這個身分讀不到 ${schema}.${name}：${redactSecrets(e.message)}`);
        console.error('備份與筆數比對會漏資料或失敗。請改用有 superuser 或 BYPASSRLS 的身分，或見 docs/demo-reset-runbook.md 的「Cloud SQL 的管理者身分」。');
        process.exit(2);
      }
    }
    console.log('這個身分讀得到全部有 RLS 的資料表');
  });
}

async function ensureRoles() {
  await withClient(async (client) => {
    for (const role of ['app_owner', 'app_rw', 'audit_owner', 'vault_owner', 'break_glass']) {
      const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (rowCount === 0) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN`);
        console.log(`已補建角色 ${role}（NOLOGIN）`);
      }
    }
  });
}

try {
  if (command === 'preflight') await preflight();
  else if (command === 'migrations-count') {
    // control.schema_migrations 只有管理者與 app_owner 讀得到，app_rw 不行
    await withClient(async (client) => console.log((await client.query('SELECT count(*) AS n FROM control.schema_migrations')).rows[0].n));
  } else if (command === 'row-counts') {
    const out = args[0];
    if (!out) throw new Error('用法：row-counts <輸出檔>');
    const counts = await withClient(rowCounts);
    writeFileSync(out, formatCounts(counts));
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    console.log(`${counts.size} 張資料表，共 ${total} 列 → ${out}`);
  } else if (command === 'compare') {
    const [a, b] = args;
    if (!a || !b) throw new Error('用法：compare <原庫檔> <還原檔>');
    const source = parseCounts(readFileSync(a, 'utf8'));
    const restored = parseCounts(readFileSync(b, 'utf8'));
    const diffs = diffCounts(source, restored);
    if (diffs.length > 0) {
      console.error(`筆數不符，${diffs.length} 張資料表有差異：`);
      for (const d of diffs) console.error(`  ${d.table}：原庫 ${d.source ?? '沒有'}，還原後 ${d.restored ?? '沒有'}`);
      process.exit(1);
    }
    const total = [...source.values()].reduce((x, y) => x + y, 0);
    console.log(`筆數相符：${source.size} 張資料表，共 ${total} 列`);
  } else if (command === 'ensure-roles') await ensureRoles();
  else if (command === 'lock-seeder') {
    // 種子跑完後收回 demo_seeder 的登入能力與密碼。角色不存在時什麼都不做
    await withClient(async (client) => {
      const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'demo_seeder'");
      if (rowCount === 0) return console.log('沒有 demo_seeder 角色，略過');
      await client.query('ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL');
      console.log('demo_seeder 已改回 NOLOGIN，密碼已清除');
    });
  }
  else if (command === 'recreate-db' || command === 'drop-db') {
    const name = args[0];
    if (!name) throw new Error(`用法：${command} <資料庫名稱>`);
    await withClient(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`);
      if (command === 'recreate-db') await client.query(`CREATE DATABASE ${quote(name)}`);
    });
    console.log(command === 'recreate-db' ? `已重建空的資料庫 ${name}` : `已刪除資料庫 ${name}`);
  } else {
    throw new Error('未知的子命令。可用：preflight、row-counts、compare、ensure-roles、recreate-db、drop-db');
  }
} catch (e) {
  console.error(redactSecrets(e instanceof Error ? e.message : String(e)));
  process.exit(1);
}
