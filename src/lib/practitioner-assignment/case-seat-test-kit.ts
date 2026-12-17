import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractRoutingConditions } from '../types';
import { replaceAssignments, type PractitionerAssignmentInput } from './repository';

// 測試用：執業人員的指派存成案件成員，所以合約必須有案件，席位必須有真實的 party。
// 測試直接用 createContract() 建的合約沒有案件，這裡補上，再走與正式路徑相同的 replaceAssignments()。

/** 合約沒有案件時補一個。案件種類照合約快照的分流條件，沒有分流條件時是轉租。 */
export async function ensureTestCase(tx: OrgTx, contractId: string): Promise<string> {
  const { rows } = await tx.query<{ case_id: string | null; routing: ContractRoutingConditions | null }>(
    `SELECT case_id, fields->'routing' AS routing FROM org.contracts WHERE id = $1`,
    [contractId],
  );
  if (!rows[0]) throw new Error(`合約 ${contractId} 不存在`);
  if (rows[0].case_id) return rows[0].case_id;
  const routing = rows[0].routing;
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title)
     VALUES ($1, current_setting('app.org_id', true), $2, 'draft', $3, '測試案件')`,
    [caseId, routing?.caseKind ?? 'sublease', routing?.caseKind === 'lease' ? routing.businessType : null],
  );
  await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
  await tx.query('UPDATE org.contracts SET case_id = $2 WHERE id = $1', [contractId, caseId]);
  return caseId;
}

/** 整批取代合約的指派。每個席位建一位測試用的 party。 */
export async function assignOnTestCase(tx: OrgTx, contractId: string, assignments: readonly PractitionerAssignmentInput[]): Promise<void> {
  await ensureTestCase(tx, contractId);
  const seats = [];
  for (const { slot } of assignments) {
    const partyId = newUlid();
    await tx.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@seat.test`, '測試執業人員']);
    seats.push({ slot, partyId, relation: slot.includes('broker') ? ('broker' as const) : ('practitioner' as const) });
  }
  await replaceAssignments(tx, contractId, assignments, seats);
}
