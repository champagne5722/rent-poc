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
  // 只增不改：app_rw 沒有 UPDATE 與 DELETE 權限（migration 0560）
  'org.deposit_transfers': { appendOnly: true, seed: (tx, orgId) => seedDepositTransfer(tx, orgId) },
};

/** 押金轉出的一邊（#1557）。守門觸發器比對分錄，所以先寫一筆平衡的分錄。 */
async function seedDepositTransfer(tx: OrgTx, orgId: string): Promise<string> {
  const caseId = await seedLeaseCase(tx, orgId, 'active');
  const [id, journalId] = [newUlid(), newUlid()];
  await tx.query(
    `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'deposit_transferred_out', $3, '2026-11-08')`,
    [journalId, orgId, caseId],
  );
  await tx.query(
    `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
       ($1, $2, $3, $4, 1, 'liability.deposit.' || $3, 100, 0),
       ($5, $2, $3, $4, 2, 'asset.bank.PENETRATION', 0, 100)`,
    [newUlid(), orgId, caseId, journalId, newUlid()],
  );
  await tx.query(
    `INSERT INTO org.deposit_transfers (id, org_id, case_id, direction, transfer_id, amount, journal_id) VALUES ($1, $2, $3, 'out', '01ARZ3NDEKTSV4RRFFQ69G5FAV', 100, $4)`,
    [id, orgId, caseId, journalId],
  );
  return id;
}

const caseScopedReads: Record<string, CaseScopedRead> = {
  'org.deposit_transfers': {
    readableBy: [],
    note: '續約時的押金移轉（#1557）。同一個編號連起兩件案件，只有主辦組織讀得到。案件成員從分錄看得到自己案件的轉出或轉入，看不出另一件',
  },
  'org.case_renewals': {
    readableBy: ['lessor'],
    note: '現任出租人讀得到自己的案件續約自哪一件案件，或被哪一件案件續約。承租人與別的組織讀不到。矩陣的案件是轉租案件，關係只能是租賃自管，所以讀取另有專屬案例（case-renewals-suite.ts）',
  },
};

export const caseRenewalsRls: RlsRegistration = { orgTables, caseScopedReads };
