import { assertClock } from '../pg/clock';
import { newUlid } from '../pg/ulid';
import type { ControlTx } from '../pg/with-tx';
import { isFunctionUnitKey, type FunctionUnitKey } from './function-units';

// 營運端部門、角色與員工的寫入（#856）。表在 control schema，不掛組織 RLS，權限逐表授予（0010）。
// 給示範資料的種子用：預設的六個角色與五個部門 migration 已建好，這裡負責補自訂的部門、角色，與把使用者放進部門與角色。
// 都是「依名稱或使用者找已有的，沒有才建」，重跑不新增任何資料，也不改已有的資料（預設項目得被改名或改權限，不得被改回去）。
// 時間由呼叫端傳入（建立時間），沒有函式讀時鐘。員工不刪除，所以沒有刪除函式（稽核事件要保留員工 ID）。

export interface OpsRoleInput {
  name: string;
  functionUnits: readonly FunctionUnitKey[];
}

export interface OpsDepartmentInput {
  name: string;
  /** 只用來在邀請畫面預先勾選，不決定權限。 */
  defaultRoleId?: string;
}

export interface OpsStaffInput {
  userId: string;
  departmentId: string;
  roleIds: readonly string[];
}

/** 依名稱找角色，沒有才建。已有的角色不改權限。回角色 ID。 */
export async function ensureOpsRole(tx: ControlTx, input: OpsRoleInput, now: Date): Promise<string> {
  await assertClock(tx, 'ops.role', now);
  const unknown = input.functionUnits.filter((unit) => !isFunctionUnitKey(unit));
  if (unknown.length > 0) throw new Error(`功能單元不在清單內：${unknown.join('、')}`);
  const existing = await tx.query<{ id: string }>('SELECT id FROM control.ops_roles WHERE name = $1', [input.name]);
  if (existing.rows[0]) return existing.rows[0].id;
  const id = newUlid();
  await tx.query('INSERT INTO control.ops_roles (id, name, created_at) VALUES ($1, $2, $3)', [id, input.name, now.toISOString()]);
  for (const unit of new Set(input.functionUnits)) {
    await tx.query('INSERT INTO control.ops_role_function_units (role_id, function_unit) VALUES ($1, $2)', [id, unit]);
  }
  return id;
}

/** 依名稱找部門，沒有才建。已有的部門不改預設角色。回部門 ID。 */
export async function ensureOpsDepartment(tx: ControlTx, input: OpsDepartmentInput, now: Date): Promise<string> {
  await assertClock(tx, 'ops.department', now);
  const existing = await tx.query<{ id: string }>('SELECT id FROM control.ops_departments WHERE name = $1', [input.name]);
  if (existing.rows[0]) return existing.rows[0].id;
  const id = newUlid();
  await tx.query('INSERT INTO control.ops_departments (id, name, default_role_id, created_at) VALUES ($1, $2, $3, $4)', [id, input.name, input.defaultRoleId ?? null, now.toISOString()]);
  return id;
}

/**
 * 把使用者放進營運端的部門與角色。同一個使用者只有一位員工：已經是員工時回同一位，補上缺的角色，不改部門與建立時間。
 * 員工至少有一個角色。使用者、部門或角色不存在時外鍵拒絕，整個交易回滾。
 */
export async function addOpsStaff(tx: ControlTx, input: OpsStaffInput, now: Date): Promise<string> {
  if (input.roleIds.length === 0) throw new Error('員工至少要有一個角色');
  await assertClock(tx, 'ops.staff', now);
  const existing = await tx.query<{ id: string }>('SELECT id FROM control.ops_staff WHERE user_id = $1', [input.userId]);
  let staffId = existing.rows[0]?.id;
  if (!staffId) {
    staffId = newUlid();
    await tx.query('INSERT INTO control.ops_staff (id, user_id, department_id, created_at) VALUES ($1, $2, $3, $4)', [staffId, input.userId, input.departmentId, now.toISOString()]);
  }
  for (const roleId of new Set(input.roleIds)) {
    await tx.query('INSERT INTO control.ops_staff_roles (staff_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [staffId, roleId]);
  }
  return staffId;
}
