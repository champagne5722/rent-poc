import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from '../pg/drivers';
import { asRole, asSeed, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type ControlTx, type WithTx } from '../pg/with-tx';
import { DEFAULT_OPS_DEPARTMENTS, DEFAULT_OPS_ROLES } from './defaults';
import { addOpsStaff, ensureOpsDepartment, ensureOpsRole } from './store';

// 營運端部門、角色與員工的寫入函式（#856，給示範資料的種子用）。
// 一律走 withTx 的 control 脈絡、以 app_rw 的權限寫，所以逐表授予的權限一起被驗證。時間由呼叫端傳入。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
const control = <T>(fn: (tx: ControlTx) => Promise<T>) => withTx({ kind: 'control' }, fn);
// 帶過去的時間要用種子的身分（#856，ADR-0115）
const seed = <T>(fn: (tx: ControlTx) => Promise<T>) => asSeed(db, () => control(fn));
const PAST = new Date('2026-10-01T02:00:00Z');

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
});

async function newUser(email: string): Promise<string> {
  const partyId = newUlid();
  const userId = newUlid();
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, email, email]);
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
  });
  return userId;
}

describe('網站的身分不能帶入過去的時間（#856，ADR-0115）', () => {
  it('三個寫入函式：app_rw 傳過去的時間被資料庫擋下（22023），什麼都沒寫', async () => {
    const userId = await newUser('web@example.com');
    await expect(control((tx) => ensureOpsRole(tx, { name: '網站建的角色', functionUnits: [] }, PAST))).rejects.toMatchObject({ code: '22023' });
    await expect(control((tx) => ensureOpsDepartment(tx, { name: '網站建的部門' }, PAST))).rejects.toMatchObject({ code: '22023' });
    await expect(control((tx) => addOpsStaff(tx, { userId, departmentId: DEFAULT_OPS_DEPARTMENTS[0].id, roleIds: [DEFAULT_OPS_ROLES[0].id] }, PAST))).rejects.toMatchObject({ code: '22023' });
    expect((await db.query(`SELECT 1 FROM control.ops_roles WHERE name = '網站建的角色'`)).rows).toHaveLength(0);
    expect((await db.query(`SELECT 1 FROM control.ops_staff WHERE user_id = $1`, [userId])).rows).toHaveLength(0);
  });
});

describe('ensureOpsRole', () => {
  it('依名稱找已有的角色，不新增也不改它的權限', async () => {
    const reviewer = DEFAULT_OPS_ROLES.find((r) => r.name === '審核人員')!;
    const id = await seed((tx) => ensureOpsRole(tx, { name: '審核人員', functionUnits: ['admin.audit.view'] }, PAST));
    expect(id).toBe(reviewer.id);
    const { rows } = await db.query<{ function_unit: string }>(`SELECT function_unit FROM control.ops_role_function_units WHERE role_id = $1 ORDER BY 1`, [id]);
    expect(rows.map((r) => r.function_unit)).toEqual([...reviewer.functionUnits].sort());
  });

  it('沒有同名的角色時新增，功能單元與建立時間照傳入的值，再呼叫一次回同一個', async () => {
    const id = await seed((tx) => ensureOpsRole(tx, { name: '示範稽核員', functionUnits: ['admin.audit.view', 'overview.view'] }, PAST));
    const again = await control((tx) => ensureOpsRole(tx, { name: '示範稽核員', functionUnits: ['admin.audit.view', 'overview.view'] }, new Date()));
    expect(again).toBe(id);
    const role = (await db.query<{ created_at: Date }>(`SELECT created_at FROM control.ops_roles WHERE id = $1`, [id])).rows[0];
    expect(role.created_at.toISOString()).toBe(PAST.toISOString());
    const { rows } = await db.query<{ function_unit: string }>(`SELECT function_unit FROM control.ops_role_function_units WHERE role_id = $1 ORDER BY 1`, [id]);
    expect(rows.map((r) => r.function_unit)).toEqual(['admin.audit.view', 'overview.view']);
  });

  it('功能單元不在清單內時拒絕，什麼都不寫', async () => {
    await expect(seed((tx) => ensureOpsRole(tx, { name: '亂寫的角色', functionUnits: ['nope.unit' as never] }, PAST))).rejects.toThrow('nope.unit');
    expect((await db.query(`SELECT 1 FROM control.ops_roles WHERE name = '亂寫的角色'`)).rows).toHaveLength(0);
  });
});

describe('ensureOpsDepartment', () => {
  it('依名稱找已有的部門', async () => {
    const audit = DEFAULT_OPS_DEPARTMENTS.find((d) => d.name === '審核部')!;
    expect(await seed((tx) => ensureOpsDepartment(tx, { name: '審核部' }, PAST))).toBe(audit.id);
  });

  it('沒有同名的部門時新增，預設角色與建立時間照傳入的值', async () => {
    const reviewer = DEFAULT_OPS_ROLES.find((r) => r.name === '審核人員')!;
    const id = await seed((tx) => ensureOpsDepartment(tx, { name: '示範稽核部', defaultRoleId: reviewer.id }, PAST));
    const row = (await db.query<{ default_role_id: string; created_at: Date }>(`SELECT default_role_id, created_at FROM control.ops_departments WHERE id = $1`, [id])).rows[0];
    expect(row.default_role_id).toBe(reviewer.id);
    expect(row.created_at.toISOString()).toBe(PAST.toISOString());
  });
});

describe('addOpsStaff', () => {
  const reviewer = DEFAULT_OPS_ROLES.find((r) => r.name === '審核人員')!;
  const lead = DEFAULT_OPS_ROLES.find((r) => r.name === '審核主管')!;
  const auditDept = DEFAULT_OPS_DEPARTMENTS.find((d) => d.name === '審核部')!;

  it('建立員工與角色，建立時間照傳入的值', async () => {
    const userId = await newUser('staff-a@example.com');
    const staffId = await seed((tx) => addOpsStaff(tx, { userId, departmentId: auditDept.id, roleIds: [reviewer.id, lead.id] }, PAST));
    const staff = (await db.query<{ user_id: string; department_id: string; status: string; created_at: Date }>(`SELECT user_id, department_id, status, created_at FROM control.ops_staff WHERE id = $1`, [staffId])).rows[0];
    expect(staff).toMatchObject({ user_id: userId, department_id: auditDept.id, status: 'active' });
    expect(staff.created_at.toISOString()).toBe(PAST.toISOString());
    const roles = (await db.query<{ role_id: string }>(`SELECT role_id FROM control.ops_staff_roles WHERE staff_id = $1 ORDER BY role_id`, [staffId])).rows;
    expect(roles.map((r) => r.role_id)).toEqual([reviewer.id, lead.id].sort());
  });

  it('同一個使用者再呼叫一次：回同一位員工，補上缺的角色，不改部門與建立時間', async () => {
    const userId = await newUser('staff-b@example.com');
    const first = await seed((tx) => addOpsStaff(tx, { userId, departmentId: auditDept.id, roleIds: [reviewer.id] }, PAST));
    const second = await control((tx) => addOpsStaff(tx, { userId, departmentId: DEFAULT_OPS_DEPARTMENTS[1].id, roleIds: [reviewer.id, lead.id] }, new Date()));
    expect(second).toBe(first);
    const staff = (await db.query<{ department_id: string; created_at: Date }>(`SELECT department_id, created_at FROM control.ops_staff WHERE id = $1`, [first])).rows[0];
    expect(staff.department_id).toBe(auditDept.id);
    expect(staff.created_at.toISOString()).toBe(PAST.toISOString());
    expect((await db.query(`SELECT 1 FROM control.ops_staff_roles WHERE staff_id = $1`, [first])).rows).toHaveLength(2);
  });

  it('沒有角色、不存在的部門或使用者時拒絕', async () => {
    const userId = await newUser('staff-c@example.com');
    await expect(seed((tx) => addOpsStaff(tx, { userId, departmentId: auditDept.id, roleIds: [] }, PAST))).rejects.toThrow('至少');
    await expect(seed((tx) => addOpsStaff(tx, { userId, departmentId: newUlid(), roleIds: [reviewer.id] }, PAST))).rejects.toThrow();
    await expect(seed((tx) => addOpsStaff(tx, { userId: newUlid(), departmentId: auditDept.id, roleIds: [reviewer.id] }, PAST))).rejects.toThrow();
    expect((await db.query(`SELECT 1 FROM control.ops_staff WHERE user_id = $1`, [userId])).rows).toHaveLength(0);
  });
});
