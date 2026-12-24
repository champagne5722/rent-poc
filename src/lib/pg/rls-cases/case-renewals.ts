// 續約關係（#1473，migration 0480）。案件之間的「接續」，不是前提。
import { newUlid } from '../ulid';
import type { OrgTx } from '../with-tx';
import type { CaseScopedRead, OrgTableCase, RlsRegistration } from './types';

async function seedLeaseCase(tx: OrgTx, orgId: string, state: string): Promise<string> {
  const id = newUlid();
  await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '滲透測試案件')`, [id, orgId, state]);
  return id;
}

const orgTables: Record<string, OrgTableCase> = {
  // 守門觸發器先擋 UPDATE，它比 RLS 的 WITH CHECK 先執行
  'org.case_renewals': {
    blockedUpdateMessage: /不得修改/,
    async seed(tx, orgId) {
      const source = await seedLeaseCase(tx, orgId, 'active');
      const renewal = await seedLeaseCase(tx, orgId, 'draft');
      const id = newUlid();
      await tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [id, orgId, renewal, source]);
      return id;
    },
  },
};

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.case_renewals': {
    readableBy: ['lessor'],
    note: '現任出租人讀得到自己的案件續約自哪一件案件，或被哪一件案件續約。承租人與別的組織讀不到。矩陣的案件是轉租案件，關係只能是租賃自管，所以讀取另有專屬案例（case-renewals-suite.ts）',
  },
};

export const caseRenewalsRls: RlsRegistration = { orgTables, caseScopedReads };
