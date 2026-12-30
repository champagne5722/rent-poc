import type { OrgTx } from '../pg/with-tx';

// 組織型態的指派（GitHub #466，migration 0120_titleholders_and_org_form）。示範資料建組織時也用，所以不放在測試工具裡。
// 寫入函式需要 app.org_id 組織的管理員。

export interface FormResult {
  outcome: string;
  detail: string | null;
}

/** 型態指派（註冊用）。只在沒有型態時成功。 */
export async function assignOrgForm(tx: OrgTx, form: string): Promise<FormResult> {
  const { rows } = await tx.query<FormResult>('SELECT * FROM registry.assign_org_form($1)', [form]);
  return rows[0];
}
