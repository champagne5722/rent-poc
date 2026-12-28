import { checkOnBehalf } from '../access/decide-access';
import { loadOnBehalfFacts } from '../authorize/on-behalf-facts';
import { getCase } from '../case-store';
import type { OrgTx } from '../pg/with-tx';

// 代管案件的點交由誰做（#1603）。
//
// 代管業者代辦點交要四個條件都成立（ADR-0023 決議 7）：委託有效、委託範圍含點交、業別已驗證、有可簽章的專任管理人員。
// 任何一個不成立時，業者不能代辦，點交由屋主（案件的出租人）自己做：建立、填寫、送出、記催告、標記視為完成，以及發起退租。
// 這不擴大業者的委託範圍：業者照舊被拒，改由本來就有權的屋主做。屋主是契約的出租人，做自己契約的點交不需要委託。
//
// 呼叫端必須在已切到案件所在組織的交易內呼叫（業者的組織交易，或 withCaseMemberTx 的 fn 內）：
// 委託在授權當下的 party 脈絡讀不到，會被當成無效。

/** 代管案件的業者現在能不能代辦點交。不是代管案件時回 false（沒有委託）。 */
export async function handlerCanInspect(tx: OrgTx, caseId: string): Promise<boolean> {
  return checkOnBehalf(await loadOnBehalfFacts(tx, caseId, new Date(), 'case_member'), 'inspection') === null;
}

/** 這件案件的點交現在由屋主自己做：租賃代管案件，而且業者不能代辦。 */
export async function lessorConductsHandover(tx: OrgTx, caseId: string): Promise<boolean> {
  const kase = await getCase(tx, caseId);
  return kase?.caseKind === 'lease' && kase.businessType === 'managed' && !(await handlerCanInspect(tx, caseId));
}

/**
 * 這件代管案件的退租點交是不是屋主自己送出的：紀錄上的送出人是案件的出租人，而且是連結的委託管理案件的委託人。
 * 用紀錄上的送出人判斷，不看現在的委託：送出之後委託的狀態再變（例如委託終止），這份點交是誰做的不會跟著變，連結也還在。
 * 只看出租人關係不夠：有些案件的出租人成員是業者自己的人員，那是業者做的點交，照舊等點交證明。
 * 沒有連到委託管理案件的舊代管案件認不出屋主，回 false，照舊等點交證明。
 */
export async function moveOutSubmittedByLessor(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.inspection_records r
       JOIN org.cases k ON k.org_id = r.org_id AND k.id = r.case_id AND k.case_kind = 'lease' AND k.business_type = 'managed'
       JOIN org.case_members m ON m.org_id = r.org_id AND m.case_id = r.case_id AND m.party_id = r.submitted_by_party_id AND m.relation = 'lessor'
       JOIN org.case_members o ON o.org_id = r.org_id AND o.case_id = org.case_prerequisite_id(r.org_id, r.case_id, 'managed_under')
                              AND o.party_id = r.submitted_by_party_id AND o.relation = 'mandator'
      WHERE r.org_id = current_setting('app.org_id', true) AND r.case_id = $1 AND r.kind = 'move_out' AND r.state <> 'withdrawn'
      LIMIT 1`,
    [caseId],
  );
  return rows.length > 0;
}
