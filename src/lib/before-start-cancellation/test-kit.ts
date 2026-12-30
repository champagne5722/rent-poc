import { findOrCreateParty, insertCaseMember } from '../case-store';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { addDays } from '../contracts/renewal-draft';
import { openSignedCaseLedger } from '../pg/signed-contract-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx, WithTx } from '../pg/with-tx';
import { taipeiDateOf } from '../review-period';

// 起租前解除的測試資料（#1561）。route 測試與真實 PostgreSQL 的測試共用。日期從今天（台北）推算。

const PAST = new Date('2026-01-01T00:00:00.000Z');

/** 今天起 offset 天，台北日期。 */
export const day = (offset: number) => addDays(taipeiDateOf(new Date()), offset);

export interface UpcomingLeaseOptions {
  orgId: string;
  lessorPartyId: string;
  /** 起租日是今天起幾天。預設 30。 */
  startsIn?: number;
  /** 承租人的 Email。第一位是承租人，其他是共同承租人。預設兩位。 */
  tenants?: string[];
  rentalUnitId?: string | null;
  state?: string;
  caseKind?: 'lease' | 'master_lease' | 'sublease';
  businessType?: 'self_managed' | 'managed' | null;
}

export interface UpcomingLease {
  caseId: string;
  contractId: string;
  /** 和 tenants 同順序的 party 編號。 */
  tenants: string[];
}

/** 一件簽完、還沒起租的租賃案件：契約已完成、雙方是成員、押金台帳與應收期別都已建立。 */
export async function seedUpcomingLease(withTx: WithTx, options: UpcomingLeaseOptions): Promise<UpcomingLease> {
  const { orgId, startsIn = 30, caseKind = 'lease' } = options;
  const [caseId, contractId] = [newUlid(), newUlid()];
  const emails = options.tenants ?? ['tenant-one@example.com', 'tenant-two@example.com'];
  const term = { startDate: day(startsIn), endDate: day(startsIn + 364) };
  return withTx({ kind: 'org', orgId }, async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end, rental_unit_id) VALUES ($1, $2, $3, $4, $5, '測試租約', $6::date, $7::date, $8)`,
      [caseId, orgId, caseKind, options.state ?? 'active', options.businessType === undefined ? (caseKind === 'lease' ? 'self_managed' : null) : options.businessType, term.startDate, term.endDate, options.rentalUnitId ?? null],
    );
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, fields) VALUES ($1, $2, $3, $4, 'completed', $5::jsonb)`, [
      contractId, orgId, caseId, caseKind, JSON.stringify({ ...term, rent: 20000, deposit: 40000, equipmentAnnex: [] }),
    ]);
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await insertCaseMember(tx, caseId, { partyId: options.lessorPartyId, relation: 'lessor' }, PAST);
    const tenants: string[] = [];
    for (const [i, email] of emails.entries()) {
      const partyId = await findOrCreateParty(tx, email, `承租人${i + 1}`);
      await insertCaseMember(tx, caseId, { partyId, relation: i === 0 ? 'lessee' : 'co_lessee' }, PAST);
      tenants.push(partyId);
    }
    // 連簽約日一起建立：沒有簽約日的案件不能登錄入帳（#1793）
    await openSignedCaseLedger(tx, caseId, { deposit: 40000, ...term, payDay: 5, rent: 20000 }, { kind: caseKind });
    return { caseId, contractId, tenants };
  });
}

/** 一筆填好、可以送出的入住點交草稿。 */
export async function seedMoveInDraft(tx: OrgTx, input: { orgId: string; caseId: string; partyId: string }): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.inspection_records (id, org_id, case_id, kind, inspected_on, electricity_reading, gas_reading, created_by_party_id)
     VALUES ($1, $2, $3, 'move_in', $4::date, 1, 1, $5)`,
    [id, input.orgId, input.caseId, day(0), input.partyId],
  );
  return id;
}

/** 案件的狀態、還沒取消的應收期數、結束的來源與最後一筆案件事件。 */
export async function outcomeOf(tx: OrgTx, caseId: string): Promise<{ state: string; activePeriods: number; endSource: string | null }> {
  const { rows } = await tx.query<{ state: string; active_periods: number; end_source: string | null }>(
    `SELECT k.state, org.case_end_source(k.org_id, k.id) AS end_source,
            (SELECT count(*)::int FROM org.receivable_periods p WHERE p.org_id = k.org_id AND p.case_id = k.id AND p.state = 'active') AS active_periods
       FROM org.cases k WHERE k.id = $1`,
    [caseId],
  );
  return { state: rows[0].state, activePeriods: rows[0].active_periods, endSource: rows[0].end_source };
}
