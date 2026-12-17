import type { OrgTx } from '../pg/with-tx';

// 測試用：組織型態與管理方能力的函式（GitHub #466，migration 0120_titleholders_and_org_form）。#467、#470、#428 共用。
// 寫入函式需要 app.org_id 組織的管理員，讀取函式需要任一角色的成員。

export type OrgForm = 'individual' | 'family' | 'corporate';

export interface FormResult {
  outcome: string;
  detail: string | null;
}

/** 型態指派（註冊用）。只在沒有型態時成功。 */
export async function assignOrgForm(tx: OrgTx, form: string): Promise<FormResult> {
  const { rows } = await tx.query<FormResult>('SELECT * FROM registry.assign_org_form($1)', [form]);
  return rows[0];
}

/** 型態轉換。個人得改成家族，name 有值時同時改名稱。 */
export async function convertOrgForm(tx: OrgTx, to: string, name: string | null = null): Promise<FormResult> {
  const { rows } = await tx.query<FormResult>('SELECT * FROM registry.convert_org_form($1, $2)', [to, name]);
  return rows[0];
}

/** 讀取型態。欄位為空時依 kind 與執業主體推導。平台組織回 null。 */
export async function readOrgForm(tx: OrgTx): Promise<OrgForm | null> {
  const { rows } = await tx.query<{ r: OrgForm | null }>('SELECT registry.org_form() AS r');
  return rows[0].r;
}

/** 讀取管理方能力：組織連到的執業主體有任一業別已驗證時是 true。 */
export async function readManagerCapability(tx: OrgTx): Promise<boolean> {
  const { rows } = await tx.query<{ r: boolean }>('SELECT registry.manager_capability() AS r');
  return rows[0].r;
}

/** 讀取管理方的動作範圍：已驗證的業別，依名稱排序。商號只剩 brokerage。 */
export async function readManagerScope(tx: OrgTx): Promise<string[]> {
  const { rows } = await tx.query<{ r: string[] }>('SELECT registry.manager_scope() AS r');
  return rows[0].r;
}
