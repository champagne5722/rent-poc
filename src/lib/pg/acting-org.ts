import type { OrgTx } from './with-tx';

/**
 * 屋主接手的案件，資料放在業者的組織，交易也切在那裡（ADR-0124）。屋主自己的事實（物件的核對、續約建出來的案件）要回自己的組織讀寫：
 * 先回到呼叫者自己的組織做一段，做完再切回同一件案件。交易本來就在自己的組織時直接做。
 */
export async function inOwnOrg<R>(tx: OrgTx, fn: () => Promise<R>): Promise<R> {
  const { rows } = await tx.query<{ own: string | null; at: string | null; case_id: string | null }>(
    `SELECT org.acting_org() AS own, nullif(current_setting('app.org_id', true), '') AS at, nullif(current_setting('app.actor_case_id', true), '') AS case_id`,
  );
  const { own, at, case_id: caseId } = rows[0];
  // 沒有案件編號：不是由經手方切過來的交易（例如系統工作），不動它
  if (own === null || own === at || caseId === null) return fn();
  await tx.query(`SELECT 1 FROM org.enter_handled_record($1, 'case', NULL, false)`, [own]);
  const result = await fn();
  await tx.query(`SELECT 1 FROM org.enter_handled_record($1, 'case', $2, false)`, [own, caseId]);
  return result;
}
