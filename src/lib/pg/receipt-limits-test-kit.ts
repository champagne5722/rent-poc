import type { PGliteInterface } from '@electric-sql/pglite';
import type { LeaseTerms } from '../case-ledger';
import { registerPaymentAccount } from '../payment-accounts';
import { openSignedCaseLedger, type SignCaseOptions } from './signed-contract-test-kit';
import { asRole } from './test-harness';
import { seedOrgMember } from './test-parties';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

// 帳務測試共用的資料準備（#1721）。只給測試用：直接寫表把案件放到指定的狀態，不走案件的狀態機。
// 期別固定三期：2026-11、2026-12、2027-01 各 30000，到期日每月 5 日，押金約定 60000。

export const LEDGER_TEST_TERMS: LeaseTerms = { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 };

export interface LedgerTestOrg {
  orgId: string;
  /** 組織的成員，也是收款帳戶的持有人與入帳的登錄者。 */
  partyId: string;
  /** 出租人持有的銀行帳戶。 */
  accountId: string;
}

/** 建一個組織、一位成員與一個出租人持有的收款帳戶。db 是 PGlite 的連線（要用 app_owner 寫 control.orgs）。 */
export async function seedLedgerOrg(db: PGliteInterface, withTx: WithTx): Promise<LedgerTestOrg> {
  const orgId = newUlid();
  await asRole(db, 'app_owner', async () => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '帳務測試組織')`, [orgId]);
  });
  const partyId = await seedOrgMember(withTx, orgId);
  const registered = await withTx({ kind: 'org', orgId }, (tx) =>
    registerPaymentAccount(tx, { name: '出租人的帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, partyId),
  );
  if (!registered.ok) throw new Error('登錄收款帳戶失敗');
  return { orgId, partyId, accountId: registered.id };
}

export interface LedgerCaseOptions {
  terms?: Partial<LeaseTerms>;
  /** 案件上的租期。不傳時案件沒有租期，以應收期別的起訖為準。 */
  term?: { start: string; end: string };
  /** 合約的簽署紀錄。不傳時雙方現在在線上簽完；null 是沒有合約。 */
  signing?: SignCaseOptions | null;
}

/** 建一件生效中的自管租賃案件：簽好的合約、押金台帳與應收期別。 */
export async function seedLedgerCase(tx: OrgTx, orgId: string, options: LedgerCaseOptions = {}): Promise<string> {
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
     VALUES ($1, $2, 'lease', 'active', 'self_managed', '帳務測試案件', $3, $4)`,
    [caseId, orgId, options.term?.start ?? null, options.term?.end ?? null],
  );
  await openSignedCaseLedger(tx, caseId, { ...LEDGER_TEST_TERMS, ...options.terms }, options.signing);
  return caseId;
}

/** 資料庫的今天（台北）加減幾天，YYYY-MM-DD。 */
export async function databaseDay(tx: OrgTx, offset = 0): Promise<string> {
  return (await tx.query<{ d: string }>(`SELECT to_char((control.clock_now() AT TIME ZONE 'Asia/Taipei')::date + $1::int, 'YYYY-MM-DD') AS d`, [offset])).rows[0].d;
}

export interface RawReceipt {
  caseId: string;
  accountId: string;
  valueDate: string;
  amount?: number;
  purpose?: 'security_deposit' | 'rent';
  /** 分錄的銀行日。不傳時和入帳日相同。 */
  journalDate?: string;
  /** 分錄的貸方科目。不傳時照用途。 */
  credit?: string;
  /** 分錄的金額與收款帳戶。不傳時和入帳確認相同。 */
  journalAmount?: number;
  journalAccountId?: string;
  /** 分錄的事件類型。不傳時是 receipt_confirmed。 */
  eventType?: string;
  /** 只寫分錄，漏了入帳確認。 */
  journalOnly?: boolean;
  /** 先寫入帳確認，再補分錄的明細。正式流程是明細先寫。 */
  confirmationFirst?: boolean;
}

/** 只需要能執行 SQL：withTx 的交易，或自己開的交易（要指定隔離等級時）。 */
type SqlRunner = Pick<OrgTx, 'query'>;

/** 用原始 SQL 寫一筆入帳（分錄加入帳確認），不經 confirmReceipt 的檢查。測資料庫自己的防線與既有的不符資料用。 */
export async function insertRawReceipt(tx: SqlRunner, receipt: RawReceipt): Promise<void> {
  const { caseId, accountId, valueDate, amount = 100, purpose = 'security_deposit' } = receipt;
  const [id, journalId] = [newUlid(), newUlid()];
  await tx.query(
    `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
     VALUES ($1, current_setting('app.org_id', true), $2, $5, $3, $4)`,
    [journalId, caseId, id, receipt.journalDate ?? valueDate, receipt.eventType ?? 'receipt_confirmed'],
  );
  const credit = receipt.credit ?? (purpose === 'rent' ? `income.rent.${caseId}` : `liability.deposit.${caseId}`);
  const writeEntries = () => insertRawEntries(tx, { caseId, accountId: receipt.journalAccountId ?? accountId, journalId, amount: receipt.journalAmount ?? amount, credit });
  if (!receipt.confirmationFirst) await writeEntries();
  if (receipt.journalOnly) return;
  await tx.query(
    `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, 'manual', $1, $7)`,
    [id, caseId, purpose, amount, valueDate, accountId, journalId],
  );
  if (receipt.confirmationFirst) await writeEntries();
}

/** 替一筆分錄寫兩列借貸相等的明細：借收款帳戶，貸 credit。 */
async function insertRawEntries(tx: SqlRunner, e: { caseId: string; accountId: string; journalId: string; amount: number; credit: string }): Promise<void> {
  await tx.query(
    `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
       ($1, current_setting('app.org_id', true), $2, $3, 1, $4, $5, 0),
       ($6, current_setting('app.org_id', true), $2, $3, 2, $7, 0, $5)`,
    [newUlid(), e.caseId, e.journalId, `asset.bank.${e.accountId}`, e.amount, newUlid(), e.credit],
  );
}

/** 上一件案件轉入的押金：借收款帳戶，貸這件案件的押金。只有分錄，沒有入帳確認（續約結轉的形狀，#1557）。 */
export async function insertDepositTransferIn(tx: SqlRunner, { caseId, accountId, amount }: { caseId: string; accountId: string; amount: number }): Promise<void> {
  const journalId = newUlid();
  await tx.query(
    `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
     VALUES ($1, current_setting('app.org_id', true), $2, 'deposit_transferred_in', $2, '2026-11-01')`,
    [journalId, caseId],
  );
  await insertRawEntries(tx, { caseId, accountId, journalId, amount, credit: `liability.deposit.${caseId}` });
}
