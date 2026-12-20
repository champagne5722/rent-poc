import type { OrgTx } from '../pg/with-tx';

/** 一次最多回幾個底下未結束的轉租案件 ID。 */
const OPEN_SUBLEASE_LIST_LIMIT = 100;

/**
 * 包租案件底下還沒結束（不是已結案、已放棄）的轉租案件。轉租案件與包租案件在同一個組織（主辦組織是包租業者）。
 * 結算擋下包租結案（case-settlement）與屋主提前終止包租的提醒（R12，inspection-records）共用。ID 最多 100 筆，total 是全部的筆數。
 */
export async function openSubleasesOf(tx: OrgTx, masterCaseId: string): Promise<{ ids: string[]; total: number }> {
  const { rows } = await tx.query<{ id: string; total: string }>(
    `SELECT id, count(*) OVER ()::text AS total
       FROM org.cases
      WHERE org_id = current_setting('app.org_id', true)
        AND org.case_prerequisite_id(org_id, id, 'sublet_under') = $1
        AND state NOT IN ('closed', 'aborted')
      ORDER BY id
      LIMIT ${OPEN_SUBLEASE_LIST_LIMIT}`,
    [masterCaseId],
  );
  return { ids: rows.map((r) => r.id), total: rows[0] ? Number(rows[0].total) : 0 };
}
