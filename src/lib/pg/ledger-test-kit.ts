import type { PGliteInterface } from '@electric-sql/pglite';
import { appendAudit } from '../audit';
import { openCaseLedger, type LeaseTerms } from '../case-ledger';
import { registerPaymentAccount } from '../payment-accounts';
import { asRole } from './test-harness';
import { seedOrgMember } from './test-parties';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

// 帳務測試共用的資料準備（#1781）。只給測試用：直接寫表把案件放到指定的狀態，不走案件的狀態機。
// 期別固定三期：2026-11、2026-12、2027-01 各 30000，到期日每月 5 日，押金約定 60000。

export const LEDGER_TEST_TERMS: LeaseTerms = { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 };

export interface LedgerTestOrg {
  orgId: string;
  /** 組織的成員，也是入帳的登錄者。 */
  partyId: string;
  /** 出租人持有的銀行帳戶。 */
  accountId: string;
}

/** 建一個組織、一位成員與一個出租人持有的收款帳戶。db 是 PGlite 的連線（要用 app_owner 寫 control.orgs）。 */
export async function seedLedgerOrg(db: PGliteInterface, withTx: WithTx): Promise<LedgerTestOrg> {
  const orgId = newUlid();
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '帳務測試組織')`, [orgId]));
  return { orgId, ...(await seedLedgerMember(withTx, orgId)) };
}

/** 組織已存在時，只建成員與收款帳戶（真實 PostgreSQL 的測試用管理連線建組織）。 */
export async function seedLedgerMember(withTx: WithTx, orgId: string): Promise<{ partyId: string; accountId: string }> {
  const partyId = await seedOrgMember(withTx, orgId);
  const registered = await withTx({ kind: 'org', orgId }, (tx) =>
    registerPaymentAccount(tx, { name: '出租人的帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, partyId),
  );
  if (!registered.ok) throw new Error('登錄收款帳戶失敗');
  return { partyId, accountId: registered.id };
}

/** 建一件自管租賃案件並開帳（押金台帳與應收期別），再放到指定的狀態。 */
export async function seedLedgerCase(tx: OrgTx, orgId: string, state = 'active'): Promise<string> {
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '帳務測試案件')`,
    [caseId, orgId],
  );
  await openCaseLedger(tx, caseId, LEDGER_TEST_TERMS);
  if (state !== 'active') await setCaseState(tx, caseId, state);
  return caseId;
}

/** 直接改案件狀態。測試用，不寫案件事件。 */
export async function setCaseState(tx: OrgTx, caseId: string, state: string): Promise<void> {
  await tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId, state]);
}

/**
 * 直接用 SQL 寫一筆借貸相等的分錄（租金 100），模擬沒有先鎖案件的程式。`audit` 是 true 時照正式流程另寫稽核事件，才比得出先後。
 */
export async function insertRawJournal(tx: OrgTx, input: { orgId: string; caseId: string; accountId: string; audit?: boolean }): Promise<void> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`,
    [id, input.orgId, input.caseId],
  );
  await tx.query(
    `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
       ($1, $2, $3, $4, 1, $5, 100, 0), ($6, $2, $3, $4, 2, 'income.rent.' || $3, 0, 100)`,
    [newUlid(), input.orgId, input.caseId, id, `asset.bank.${input.accountId}`, newUlid()],
  );
  if (input.audit) await appendAudit(tx, { action: 'ledger.entry', object: { type: 'case', id: input.caseId }, payload: { journal_id: id } });
}
