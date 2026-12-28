import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_OPS_DEPARTMENTS, DEFAULT_OPS_ROLES } from '../ops-rbac/defaults';
import { FUNCTION_UNIT_KEYS } from '../ops-rbac/function-units';
import { asRole, createTestDb, MIGRATIONS_DIR, type TestDb } from './test-harness';
import { newUlid } from './ulid';

// #397：營運端權限的資料結構與預設資料。以 app_rw 從外部觀察，所以同時驗證權限逐表授予。
// migration 的重複執行在 ops-rbac.pg.test.ts 用真實 PostgreSQL 驗證；這裡用 PGlite 先跑一次預設資料那一節。

let testDb: TestDb;
let db: PGliteInterface;
const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);

/** migration 檔的營運端預設資料一節。它設計成可重複執行，所以能單獨再跑。 */
function seedSection(): string {
  const sql = readFileSync(path.join(MIGRATIONS_DIR, '0010_accounts_and_audit.sql'), 'utf8');
  const at = sql.indexOf('-- 預設的六個角色與五個部門');
  expect(at).toBeGreaterThan(0);
  // 到下一節的分隔線為止
  return sql.slice(at, sql.indexOf('-- ====', at));
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

async function addStaff(email: string, name: string, departmentId: string, roleIds: string[]): Promise<{ staffId: string; userId: string; partyId: string }> {
  const partyId = newUlid();
  const userId = newUlid();
  const staffId = newUlid();
  await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, email, name]);
  await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
  await db.query(`INSERT INTO control.ops_staff (id, user_id, department_id) VALUES ($1, $2, $3)`, [staffId, userId, departmentId]);
  for (const roleId of roleIds) await db.query(`INSERT INTO control.ops_staff_roles (staff_id, role_id) VALUES ($1, $2)`, [staffId, roleId]);
  return { staffId, userId, partyId };
}

const role = (name: string) => DEFAULT_OPS_ROLES.find((r) => r.name === name)!;
const dept = (name: string) => DEFAULT_OPS_DEPARTMENTS.find((d) => d.name === name)!;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
});

describe('預設資料', () => {
  it('六個角色與五個部門存在，名稱與常數相同', async () => {
    const roles = await rows<{ id: string; name: string }>(`SELECT id, name FROM control.ops_roles ORDER BY id`);
    expect(roles).toEqual(DEFAULT_OPS_ROLES.map((r) => ({ id: r.id, name: r.name })));
    const depts = await rows<{ id: string; name: string }>(`SELECT id, name FROM control.ops_departments ORDER BY id`);
    expect(depts).toEqual(DEFAULT_OPS_DEPARTMENTS.map((d) => ({ id: d.id, name: d.name })));
  });

  it('每個角色的功能單元與規格逐格相等', async () => {
    const mapped = await rows<{ role_id: string; function_unit: string }>(`SELECT role_id, function_unit FROM control.ops_role_function_units`);
    for (const r of DEFAULT_OPS_ROLES) {
      const actual = mapped.filter((m) => m.role_id === r.id).map((m) => m.function_unit).sort();
      expect(actual, r.name).toEqual([...r.functionUnits].sort());
    }
    expect(mapped).toHaveLength(DEFAULT_OPS_ROLES.reduce((n, r) => n + r.functionUnits.length, 0));
  });

  it('規格表的內容：審核主管是審核人員加改派與退回重審，主管只有營運總覽與操作紀錄', () => {
    expect([...role('審核主管').functionUnits].sort()).toEqual([...role('審核人員').functionUnits, 'review.reassign', 'review.reopen'].sort());
    expect([...role('主管').functionUnits].sort()).toEqual(['admin.audit.view', 'overview.view']);
    expect(role('系統管理員').functionUnits).toHaveLength(6);
  });

  it('五個部門的預設角色與規格相同，審核主管不是任何部門的預設角色', async () => {
    const actual = await rows<{ name: string; role: string }>(
      `SELECT d.name, r.name AS role FROM control.ops_departments d JOIN control.ops_roles r ON r.id = d.default_role_id ORDER BY d.id`,
    );
    expect(actual).toEqual([
      { name: '審核部', role: '審核人員' },
      { name: '客服部', role: '客服人員' },
      { name: '營運部', role: '內容維護人員' },
      { name: '資訊部', role: '系統管理員' },
      { name: '管理部', role: '主管' },
    ]);
  });

  it('資料庫的對應只引用清單內的功能單元', async () => {
    const used = await rows<{ function_unit: string }>(`SELECT DISTINCT function_unit FROM control.ops_role_function_units`);
    const allowed = new Set<string>(FUNCTION_UNIT_KEYS);
    expect(used.filter((u) => !allowed.has(u.function_unit))).toEqual([]);
  });

  it('預設資料那一節重複執行，不新增任何列', async () => {
    const count = async () => ({
      roles: (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM control.ops_roles`))[0].n,
      units: (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM control.ops_role_function_units`))[0].n,
      depts: (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM control.ops_departments`))[0].n,
    });
    const before = await count();
    await owner(() => db.exec(seedSection()));
    await owner(() => db.exec(seedSection()));
    expect(await count()).toEqual(before);
  });

  it('預設項目被改名、改權限、刪除後，重複執行不改回去也不重複建立', async () => {
    const reviewer = role('審核人員');
    const support = role('客服人員');
    await db.query(`UPDATE control.ops_roles SET name = '初審' WHERE id = $1`, [reviewer.id]);
    await db.query(`DELETE FROM control.ops_role_function_units WHERE role_id = $1 AND function_unit = 'review.ownership.handle'`, [reviewer.id]);
    await db.query(`UPDATE control.ops_departments SET name = '審查組' WHERE id = $1`, [dept('審核部').id]);
    // 沒有使用的角色得刪除：客服部的預設角色要先改掉
    await db.query(`UPDATE control.ops_departments SET default_role_id = NULL WHERE id = $1`, [dept('客服部').id]);
    await db.query(`DELETE FROM control.ops_roles WHERE id = $1`, [support.id]);

    await owner(() => db.exec(seedSection()));

    expect(await rows(`SELECT name FROM control.ops_roles WHERE id = $1`, [reviewer.id])).toEqual([{ name: '初審' }]);
    expect(await rows(`SELECT function_unit FROM control.ops_role_function_units WHERE role_id = $1`, [reviewer.id])).toEqual([
      { function_unit: 'review.manager.handle' },
    ]);
    expect(await rows(`SELECT name FROM control.ops_departments WHERE id = $1`, [dept('審核部').id])).toEqual([{ name: '審查組' }]);
    expect(await rows(`SELECT count(*)::int AS n FROM control.ops_roles WHERE name = '審核人員'`)).toEqual([{ n: 0 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM control.ops_departments WHERE name = '審核部'`)).toEqual([{ n: 0 }]);
  });
});

describe('預設項目與自建項目相同', () => {
  it('沒有使用的預設部門與角色得刪除', async () => {
    await db.query(`DELETE FROM control.ops_departments WHERE id = $1`, [dept('管理部').id]);
    await db.query(`DELETE FROM control.ops_roles WHERE id = $1`, [role('主管').id]);
    expect(await rows(`SELECT id FROM control.ops_roles WHERE id = $1`, [role('主管').id])).toEqual([]);
    // 對應隨角色一起刪除
    expect(await rows(`SELECT 1 FROM control.ops_role_function_units WHERE role_id = $1`, [role('主管').id])).toEqual([]);
  });

  it('被部門當預設角色的角色，資料庫拒絕刪除', async () => {
    await expect(db.query(`DELETE FROM control.ops_roles WHERE id = $1`, [role('審核人員').id])).rejects.toThrow(/foreign key|violates/i);
  });

  it('得新增自建的部門、角色與對應，名稱不得重複', async () => {
    const roleId = newUlid();
    await db.query(`INSERT INTO control.ops_roles (id, name) VALUES ($1, '稽核員')`, [roleId]);
    await db.query(`INSERT INTO control.ops_role_function_units (role_id, function_unit) VALUES ($1, 'admin.audit.view')`, [roleId]);
    await db.query(`INSERT INTO control.ops_departments (id, name, default_role_id) VALUES ($1, '稽核部', $2)`, [newUlid(), roleId]);
    await expect(db.query(`INSERT INTO control.ops_roles (id, name) VALUES ($1, '稽核員')`, [newUlid()])).rejects.toThrow(/duplicate|unique/i);
  });
});

describe('員工', () => {
  it('一位員工得有多於一個角色', async () => {
    const { staffId } = await addStaff('multi@example.com', '多角色', dept('審核部').id, [role('審核人員').id, role('客服人員').id]);
    const units = await rows<{ function_unit: string }>(
      `SELECT DISTINCT fu.function_unit FROM control.ops_staff_roles sr JOIN control.ops_role_function_units fu ON fu.role_id = sr.role_id WHERE sr.staff_id = $1 ORDER BY 1`,
      [staffId],
    );
    expect(units.map((u) => u.function_unit)).toEqual(['review.manager.handle', 'review.ownership.handle', 'support.ticket.handle', 'support.user.view_basic']);
  });

  it('同一個員工與角色的對應不得重複', async () => {
    const { staffId } = await addStaff('dup@example.com', '重複', dept('審核部').id, [role('審核人員').id]);
    await expect(db.query(`INSERT INTO control.ops_staff_roles (staff_id, role_id) VALUES ($1, $2)`, [staffId, role('審核人員').id])).rejects.toThrow(/duplicate|unique/i);
  });

  it('員工姓名連到 party 記錄：帳號名稱一律由 email 推導，網站的連線寫入別的名稱會被換掉（migration 0611）', async () => {
    await addStaff('name@example.com', '王小明', dept('資訊部').id, [role('系統管理員').id]);
    const r = await rows<{ display_name: string; email: string }>(
      `SELECT p.display_name, p.email FROM control.ops_staff s JOIN control.users u ON u.id = s.user_id JOIN control.parties p ON p.id = u.party_id`,
    );
    expect(r).toEqual([{ display_name: 'name', email: 'name@example.com' }]);
  });

  it('停用保留資料：狀態與停用時間改變，員工列與角色對應都在', async () => {
    const { staffId } = await addStaff('off@example.com', '離職者', dept('客服部').id, [role('客服人員').id]);
    await db.query(`UPDATE control.ops_staff SET status = 'disabled', disabled_at = now() WHERE id = $1`, [staffId]);
    expect(await rows(`SELECT status FROM control.ops_staff WHERE id = $1`, [staffId])).toEqual([{ status: 'disabled' }]);
    expect(await rows(`SELECT role_id FROM control.ops_staff_roles WHERE staff_id = $1`, [staffId])).toHaveLength(1);
  });

  it('app_rw 不得刪除員工，稽核事件要保留員工 ID', async () => {
    const { staffId } = await addStaff('keep@example.com', '保留', dept('客服部').id, []);
    await expect(db.query(`DELETE FROM control.ops_staff WHERE id = $1`, [staffId])).rejects.toThrow(/permission denied/i);
  });

  it('停用必須同時有停用時間，啟用不得有停用時間', async () => {
    const { staffId } = await addStaff('chk@example.com', '檢查', dept('客服部').id, []);
    await expect(db.query(`UPDATE control.ops_staff SET status = 'disabled' WHERE id = $1`, [staffId])).rejects.toThrow(/check/i);
    await expect(db.query(`UPDATE control.ops_staff SET status = 'unknown' WHERE id = $1`, [staffId])).rejects.toThrow(/check/i);
  });

  it('一個帳號只有一位員工', async () => {
    const { userId } = await addStaff('one@example.com', '唯一', dept('客服部').id, []);
    await expect(db.query(`INSERT INTO control.ops_staff (id, user_id, department_id) VALUES ($1, $2, $3)`, [newUlid(), userId, dept('審核部').id])).rejects.toThrow(
      /duplicate|unique/i,
    );
  });
});

describe('邀請', () => {
  const insertInvitation = (over: Partial<{ email: string; name: string; hash: string; role_ids: string[]; status: string }> = {}) =>
    db.query(
      `INSERT INTO control.ops_invitations (id, email, display_name, token_hash, expires_at, department_id, role_ids, status, accepted_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days', $5, $6, $7, CASE WHEN $7 = 'accepted' THEN now() END)`,
      [newUlid(), over.email ?? 'new@example.com', over.name ?? '新同仁', over.hash ?? 'a'.repeat(64), dept('審核部').id, over.role_ids ?? [role('審核人員').id], over.status ?? 'pending'],
    );

  it('記被邀請人的 email、姓名、權杖雜湊、到期時間、部門、角色與狀態', async () => {
    await insertInvitation();
    const [r] = await rows<Record<string, unknown>>(`SELECT email, display_name, token_hash, expires_at, department_id, role_ids, status FROM control.ops_invitations`);
    expect(r).toMatchObject({ email: 'new@example.com', display_name: '新同仁', status: 'pending', department_id: dept('審核部').id, role_ids: [role('審核人員').id] });
    expect(r.expires_at).toBeInstanceOf(Date);
  });

  it('email 必須是小寫，權杖必須是 64 碼十六進位，至少一個角色', async () => {
    await expect(insertInvitation({ email: 'Upper@Example.com' })).rejects.toThrow(/check/i);
    await expect(insertInvitation({ hash: 'not-a-hash' })).rejects.toThrow(/check/i);
    await expect(insertInvitation({ role_ids: [] })).rejects.toThrow(/check/i);
  });

  it('同一個 email 只有一張待處理的邀請，結案的不算', async () => {
    await insertInvitation({ hash: 'a'.repeat(64) });
    await expect(insertInvitation({ hash: 'b'.repeat(64) })).rejects.toThrow(/duplicate|unique/i);
    await db.query(`UPDATE control.ops_invitations SET status = 'revoked'`);
    await insertInvitation({ hash: 'b'.repeat(64) });
    expect(await rows(`SELECT count(*)::int AS n FROM control.ops_invitations`)).toEqual([{ n: 2 }]);
  });

  it('員工狀態三種值：邀請中來自邀請表，啟用與停用在員工表', async () => {
    await insertInvitation();
    await addStaff('a@example.com', '啟用者', dept('審核部').id, []);
    const off = await addStaff('b@example.com', '停用者', dept('審核部').id, []);
    await db.query(`UPDATE control.ops_staff SET status = 'disabled', disabled_at = now() WHERE id = $1`, [off.staffId]);
    const all = await rows<{ status: string }>(
      `SELECT CASE status WHEN 'pending' THEN 'invited' ELSE status END AS status FROM control.ops_invitations WHERE status = 'pending'
       UNION ALL SELECT status FROM control.ops_staff`,
    );
    expect(all.map((r) => r.status).sort()).toEqual(['active', 'disabled', 'invited']);
  });

  it('引用中的部門，資料庫拒絕刪除', async () => {
    await insertInvitation();
    await expect(db.query(`DELETE FROM control.ops_departments WHERE id = $1`, [dept('審核部').id])).rejects.toThrow(/foreign key|violates/i);
  });
});
