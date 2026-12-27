import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';
import { getMandatorPartyId, setPrerequisite } from './repository';

// 同一家業者續約生效時，把舊的代管租賃案件連到新的委託管理案件（MIL-246，事實檔 2.2，P0-11 AC3 的 `link_managed_lease_cases` 任務）。
// `dispatch()` 在委託管理案件轉成生效中（合約全員完成，含紙本簽署的全部對方確認）的同一個交易呼叫這裡。
//
// 代操作的恢復不靠這個連結：`registry.on_behalf_mandate` 看租賃單位，新的委託生效後，舊案件的代操作自動恢復。
// 連結只影響三件事：委託再次結束時關閉受託人成員、通知屋主的 email、社宅旗標。所以連結錯了不會多給任何權限，
// 但連到不該連的案件會讓之後的收尾作用在別人的案件上，因此條件收得很緊，全部都要成立：
//   1. 只動目前組織自己的代管租賃案件（案件在目前組織，查詢帶 `org_id`，資料庫的外鍵也要求同組織）。
//   2. 案件在生效中、退租中或結算中。已結案的案件不連。
//   3. 案件的租賃單位是新委託管理案件的標的之一。
//   4. 案件原本連的委託管理案件已經結束（終止或到期）。原本連的還在生效中就不動。
//   5. 案件今天仍由業者經手。已經交給屋主的案件由對帳換回時改連（`registry.reconcile_case_handlers`）。
//   6. 案件的出租人（`lessor` 成員）就是新委託管理案件的委託人。屋主換人（例如物件轉讓）時不連，由業者另建案件。
// 不搬資料、不建成員、不通知。回連結的案件數。

export async function linkManagedLeaseCases(tx: OrgTx, mandateCaseId: string): Promise<number> {
  const mandatorPartyId = await getMandatorPartyId(tx, mandateCaseId);
  if (mandatorPartyId === null) return 0;

  const { rows } = await tx.query<{ id: string }>(
    `SELECT l.id FROM org.cases l
      WHERE l.org_id = current_setting('app.org_id', true)
        AND l.case_kind = 'lease' AND l.business_type = 'managed' AND l.handled_as IS NULL
        AND l.state IN ('active', 'move_out', 'settling')
        AND l.rental_unit_id IS NOT NULL
        AND org.case_prerequisite_id(l.org_id, l.id, 'managed_under') IS DISTINCT FROM $1
        AND EXISTS (
          SELECT 1 FROM org.cases n
            JOIN org.case_targets i ON i.org_id = n.org_id AND i.case_id = n.id
           WHERE n.id = $1 AND n.org_id = l.org_id AND n.case_kind = 'management' AND n.state = 'active'
             AND i.rental_unit_id = l.rental_unit_id)
        AND EXISTS (
          SELECT 1 FROM org.cases o
           WHERE o.org_id = l.org_id AND o.id = org.case_prerequisite_id(l.org_id, l.id, 'managed_under')
             AND o.case_kind = 'management' AND o.state IN ('terminated', 'expired'))
        AND EXISTS (
          SELECT 1 FROM org.case_members m
           WHERE m.org_id = l.org_id AND m.case_id = l.id AND m.relation = 'lessor'
             AND upper_inf(m.valid_period) AND m.party_id = $2)
      FOR UPDATE OF l`,
    [mandateCaseId, mandatorPartyId],
  );
  for (const row of rows) await setPrerequisite(tx, row.id, 'managed_under', mandateCaseId);
  if (rows.length > 0) {
    // payload 只放案件 ID 與數量
    await appendAudit(tx, {
      action: 'case.mandate_link',
      object: { type: 'case', id: mandateCaseId },
      payload: { linked: rows.length },
    });
  }
  return rows.length;
}
