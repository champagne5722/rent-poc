// 示範站清空換新版的資料庫小工具（#860）。由 reset-demo.sh 呼叫，連線字串只從環境變數 DB_URL 讀，不放在命令列（ps 看得到）。
// 子命令：
//   preflight                    確認這個身分讀得到全部資料（RLS 不會讓 pg_dump 與筆數比對少東西）。不行時以 2 結束
//   migrations-count             印出 control.schema_migrations 的筆數
//   row-counts <輸出檔>           每張資料表的精確筆數，寫成「表名 TAB 筆數」
//   compare <原庫檔> <還原檔>      比對兩份筆數。有差異以 1 結束
//   server-kind                  印出 cloudsql（連線端有 cloudsqlsuperuser 角色）或 plain
//   identity-check <資料庫清單檔> <使用者清單檔> <gcloud 版本字串> <資料庫名稱>
//                                核對連線端就是 gcloud 指定的執行個體。不符以 2 結束
//   fingerprint <輸出檔>          每個物件的擁有者與權限雜湊、sequence 目前值（和 row-counts 一起比對）
//   compare-text <原庫檔> <還原檔>  同 compare，值是字串。有差異以 1 結束
//   toc-count <pg_restore -l 輸出檔>  印出項目數（不算註解行）
//   quiesce <記錄檔> <資料庫名稱>  app_rw 改成 NOLOGIN 並結束它在該資料庫的連線；先把原本能不能登入記進記錄檔
//   unquiesce <記錄檔>            依記錄檔把 app_rw 登入能力恢復成原樣
//   lock-seeder                  種子跑完後讓 demo_seeder 不能登入、清掉密碼
//   ensure-roles                 補建 NOLOGIN 的角色，讓備份能還原到沒有這些角色的本機資料庫
//   recreate-db <資料庫名稱>       刪除並重建資料庫（DB_URL 必須連到別的資料庫，例如 postgres）
//   drop-db <資料庫名稱>           刪除資料庫（驗證用的暫存庫）
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import { compareInstanceIdentity, diffCounts, formatCounts, parseCounts, parseTextMap, redactSecrets, tocCount } from './lib.mjs';

const [command, ...args] = process.argv.slice(2);
const url = process.env.DB_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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

/** 連線端的資料庫清單、可登入的角色、版本。系統用的 cloudsql* 與 pg_* 角色不列。 */
async function serverIdentity(client) {
  const databases = (await client.query('SELECT datname FROM pg_database ORDER BY 1')).rows.map((r) => r.datname);
  const users = (await client.query(`SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname NOT LIKE 'cloudsql%' AND rolname NOT LIKE 'pg\\_%' ORDER BY 1`)).rows.map((r) => r.rolname);
  const versionNum = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
  return { databases, users, versionNum };
}

const SYSTEM_SCHEMAS = `n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`;

/** 擁有者、權限、sequence 目前值。權限為 NULL 與「等於擁有者預設值」視為相同（pg_dump 不輸出等於預設值的權限，還原後是 NULL）。pg_restore 沒有加 --no-owner 時，這些必須和原庫一樣。 */
async function fingerprint(client) {
  const map = new Map();
  const put = (rows) => rows.forEach((r) => map.set(r.k, r.v));
  put((await client.query(`
    SELECT 'rel:' || n.nspname || '.' || c.relname || ':' || c.relkind::text AS k, pg_get_userbyid(c.relowner) || '|' || md5(coalesce(c.relacl, acldefault((CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))::text) AS v
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r','p','S','v','m','f') AND ${SYSTEM_SCHEMAS}`)).rows);
  put((await client.query(`
    SELECT 'col:' || n.nspname || '.' || c.relname AS k, md5(string_agg(a.attname || '=' || a.attacl::text, ',' ORDER BY a.attname)) AS v
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE a.attacl IS NOT NULL AND NOT a.attisdropped AND ${SYSTEM_SCHEMAS} GROUP BY 1`)).rows);
  put((await client.query(`
    SELECT 'schema:' || n.nspname AS k, pg_get_userbyid(n.nspowner) || '|' || md5(coalesce(n.nspacl, acldefault('n'::"char", n.nspowner))::text) AS v FROM pg_namespace n WHERE ${SYSTEM_SCHEMAS}`)).rows);
  put((await client.query(`
    SELECT 'fn:' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS k, pg_get_userbyid(p.proowner) || '|' || md5(coalesce(p.proacl, acldefault('f'::"char", p.proowner))::text) AS v
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE ${SYSTEM_SCHEMAS} AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`)).rows);
  put((await client.query(`
    SELECT 'defacl:' || pg_get_userbyid(d.defaclrole) || ':' || coalesce(d.defaclnamespace::regnamespace::text, '*') || ':' || d.defaclobjtype::text AS k, md5(d.defaclacl::text) AS v FROM pg_default_acl d`)).rows);
  // sequence 目前值：還原後下一個 id 要接得上，否則新資料會撞到舊資料的主鍵
  put((await client.query(`SELECT 'seq:' || schemaname || '.' || sequencename AS k, coalesce(last_value::text, 'null') AS v FROM pg_sequences`)).rows);
  return map;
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
  else if (command === 'server-kind') {
    await withClient(async (client) => {
      const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'cloudsqlsuperuser'");
      console.log(rowCount > 0 ? 'cloudsql' : 'plain');
    });
  } else if (command === 'identity-check') {
    const [dbFile, userFile, version, db] = args;
    if (!dbFile || !userFile || !version || !db) throw new Error('用法：identity-check <資料庫清單檔> <使用者清單檔> <gcloud 版本字串> <資料庫名稱>');
    const lines = (file) => readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    const server = await withClient(serverIdentity);
    const problems = compareInstanceIdentity({ gcloud: { databases: lines(dbFile), users: lines(userFile), version }, server, db });
    if (problems.length > 0) {
      console.error('連線端與 gcloud 指定的執行個體對不上：');
      for (const p of problems) console.error(`  ${p}`);
      process.exit(2);
    }
    console.log(`連線端與 gcloud 指定的執行個體一致（資料庫 ${server.databases.length} 個、PostgreSQL ${Math.floor(server.versionNum / 10000)}）`);
  } else if (command === 'fingerprint') {
    const out = args[0];
    if (!out) throw new Error('用法：fingerprint <輸出檔>');
    const map = await withClient(fingerprint);
    writeFileSync(out, formatCounts(map));
    console.log(`${map.size} 項擁有者、權限與 sequence 值 → ${out}`);
  } else if (command === 'compare-text') {
    const [a, b] = args;
    if (!a || !b) throw new Error('用法：compare-text <原庫檔> <還原檔>');
    const diffs = diffCounts(parseTextMap(readFileSync(a, 'utf8')), parseTextMap(readFileSync(b, 'utf8')));
    if (diffs.length > 0) {
      console.error(`擁有者、權限或 sequence 值不符，${diffs.length} 項有差異：`);
      for (const d of diffs.slice(0, 20)) console.error(`  ${d.table}：原庫 ${d.source ?? '沒有'}，還原後 ${d.restored ?? '沒有'}`);
      process.exit(1);
    }
    console.log('擁有者、權限與 sequence 值相符');
  } else if (command === 'toc-count') {
    console.log(tocCount(readFileSync(args[0], 'utf8')));
  } else if (command === 'quiesce') {
    const [file, db] = args;
    if (!file || !db) throw new Error('用法：quiesce <記錄檔> <資料庫名稱>');
    await withClient(async (client) => {
      const role = await client.query("SELECT rolcanlogin FROM pg_roles WHERE rolname = 'app_rw'");
      if (role.rowCount === 0) return console.log('沒有 app_rw 角色，略過');
      if (!existsSync(file)) writeFileSync(file, role.rows[0].rolcanlogin ? 'login\n' : 'nologin\n');
      await client.query('ALTER ROLE app_rw NOLOGIN');
      let left = -1;
      for (let i = 0; i < 10 && left !== 0; i++) {
        await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'app_rw' AND datname = $1 AND pid <> pg_backend_pid()", [db]);
        await sleep(300);
        left = Number((await client.query("SELECT count(*) AS n FROM pg_stat_activity WHERE usename = 'app_rw' AND datname = $1", [db])).rows[0].n);
      }
      if (left !== 0) throw new Error(`app_rw 在 ${db} 還有 ${left} 個連線結束不掉，網站可能還在寫入`);
      console.log(`網站寫入已停止：app_rw 改為 NOLOGIN，${db} 上沒有 app_rw 的連線`);
    });
  } else if (command === 'unquiesce') {
    const file = args[0];
    if (!file) throw new Error('用法：unquiesce <記錄檔>');
    if (!existsSync(file)) console.log('沒有 app_rw 的記錄檔（沒停過網站寫入），略過');
    else {
      const before = readFileSync(file, 'utf8').trim();
      await withClient(async (client) => {
        if ((await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'app_rw'")).rowCount === 0) return console.log('沒有 app_rw 角色，略過');
        await client.query(before === 'login' ? 'ALTER ROLE app_rw LOGIN' : 'ALTER ROLE app_rw NOLOGIN');
        console.log(before === 'login' ? 'app_rw 已恢復登入（網站可以寫入）' : 'app_rw 原本就不能登入，維持原樣');
      });
    }
  }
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
    throw new Error('未知的子命令。可用：見檔頭');
  }
} catch (e) {
  console.error(redactSecrets(e instanceof Error ? e.message : String(e)));
  process.exit(1);
}
