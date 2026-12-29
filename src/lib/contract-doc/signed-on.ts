import type { OrgTx } from '../pg/with-tx';

/** 合約的簽約日（YYYY-MM-DD），沒有時是 null。登錄入帳用的下限讀同一個資料庫函式（migration 0622），文件頁不自己推算。 */
export async function contractSignedOn(tx: Pick<OrgTx, 'query'>, contractId: string): Promise<string | null> {
  const { rows } = await tx.query<{ signed_on: string | null }>(`SELECT to_char(org.contract_signed_on($1), 'YYYY-MM-DD') AS signed_on`, [contractId]);
  return rows[0].signed_on;
}
