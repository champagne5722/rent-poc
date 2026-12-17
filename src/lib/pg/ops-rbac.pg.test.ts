import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_OPS_DEPARTMENTS, DEFAULT_OPS_ROLES } from '../ops-rbac/defaults';
import { FUNCTION_UNIT_KEYS } from '../ops-rbac/function-units';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { MIGRATIONS_DIR } from './test-harness';

// #397：營運端權限預設資料的重複執行，在真實 PostgreSQL 上驗證。PGlite 的案例在 ops-rbac-schema.test.ts。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('營運端權限預設資料（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 2);
  });
  afterAll(async () => {
    await dbh?.close();
  });

  /** migration 檔的營運端預設資料一節。migration 連續執行兩次的意思，是這一節再執行，第一次已由 runner 跑過。 */
  const seedSection = () => {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, '0010_accounts_and_audit.sql'), 'utf8');
    const at = sql.indexOf('-- 預設的六個角色與五個部門');
    // 到下一節的分隔線為止
    return sql.slice(at, sql.indexOf('-- ====', at));
  };

  const counts = async () => {
    const q = async (t: string) => (await dbh.owner.query(`SELECT count(*)::int AS n FROM control.${t}`)).rows[0].n as number;
    return { roles: await q('ops_roles'), units: await q('ops_role_function_units'), depts: await q('ops_departments') };
  };

  it('runner 執行後，預設資料與常數相同，功能單元都在清單內', async () => {
    const roles = (await dbh.owner.query(`SELECT id, name FROM control.ops_roles ORDER BY id`)).rows;
    expect(roles).toEqual(DEFAULT_OPS_ROLES.map((r) => ({ id: r.id, name: r.name })));
    const depts = (await dbh.owner.query(`SELECT id, name, default_role_id FROM control.ops_departments ORDER BY id`)).rows;
    expect(depts).toEqual(DEFAULT_OPS_DEPARTMENTS.map((d) => ({ id: d.id, name: d.name, default_role_id: d.defaultRoleId })));
    for (const r of DEFAULT_OPS_ROLES) {
      const units = (await dbh.owner.query(`SELECT function_unit FROM control.ops_role_function_units WHERE role_id = $1 ORDER BY 1`, [r.id])).rows.map((x) => x.function_unit);
      expect(units, r.name).toEqual([...r.functionUnits].sort());
    }
    const used = (await dbh.owner.query(`SELECT DISTINCT function_unit FROM control.ops_role_function_units`)).rows.map((x) => x.function_unit as string);
    expect(used.filter((u) => !(FUNCTION_UNIT_KEYS as readonly string[]).includes(u))).toEqual([]);
  });

  it('再執行兩次，不新增任何列，也不產生重複的部門、角色與對應', async () => {
    const before = await counts();
    expect(before).toEqual({ roles: 6, units: 19, depts: 5 });
    await dbh.owner.query(seedSection());
    await dbh.owner.query(seedSection());
    expect(await counts()).toEqual(before);
  });

  it('已被改名或改權限的預設項目，再執行不被改回去', async () => {
    const reviewer = DEFAULT_OPS_ROLES[0].id;
    await dbh.owner.query(`UPDATE control.ops_roles SET name = '初審' WHERE id = $1`, [reviewer]);
    await dbh.owner.query(`DELETE FROM control.ops_role_function_units WHERE role_id = $1 AND function_unit = 'review.ownership.handle'`, [reviewer]);
    await dbh.owner.query(`UPDATE control.ops_departments SET name = '審查組' WHERE id = $1`, [DEFAULT_OPS_DEPARTMENTS[0].id]);
    await dbh.owner.query(seedSection());
    expect((await dbh.owner.query(`SELECT name FROM control.ops_roles WHERE id = $1`, [reviewer])).rows).toEqual([{ name: '初審' }]);
    expect((await dbh.owner.query(`SELECT function_unit FROM control.ops_role_function_units WHERE role_id = $1`, [reviewer])).rows).toEqual([
      { function_unit: 'review.manager.handle' },
    ]);
    expect((await dbh.owner.query(`SELECT name FROM control.ops_departments WHERE id = $1`, [DEFAULT_OPS_DEPARTMENTS[0].id])).rows).toEqual([{ name: '審查組' }]);
    expect((await dbh.owner.query(`SELECT count(*)::int AS n FROM control.ops_roles WHERE name = '審核人員'`)).rows).toEqual([{ n: 0 }]);
  });

  it('app_rw 對六張表的權限與登記相同，員工表沒有 DELETE', async () => {
    const r = await dbh.pool.query(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'app_rw' AND table_schema = 'control' AND table_name LIKE 'ops\\_%' ORDER BY 1, 2`,
    );
    const by: Record<string, string[]> = {};
    for (const row of r.rows) (by[row.table_name] ??= []).push(row.privilege_type);
    const all = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];
    expect(by).toEqual({
      ops_departments: all,
      ops_invitations: all,
      ops_role_function_units: all,
      ops_roles: all,
      ops_staff: ['INSERT', 'SELECT', 'UPDATE'],
      ops_staff_roles: all,
    });
  });
});
