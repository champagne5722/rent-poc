import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDepositBalance } from '../case-ledger';
import { pgliteDriver } from '../pg/drivers';
import { seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { confirmReceipt } from './confirm-receipt';
import type { ReceiptCandidate } from './receipt-types';

// #1721 第 2、3、4 項在入帳確認這一側的檢查：案件狀態、押金上限、入帳日的範圍。
// 接縫是 confirmReceipt 的回傳值，加上押金餘額與分錄筆數。期望值是手算的字面值。
// 入帳日的範圍看資料庫的今天（台北），所以日期由資料庫算，不寫死。

describe('入帳確認的界線（#1721）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let org: LedgerTestOrg;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);
  const candidate = (caseId: string, over: Partial<ReceiptCandidate> = {}): ReceiptCandidate => ({
    source: 'manual',
    externalId: newUlid(),
    caseId,
    purpose: 'security_deposit',
    amount: 60000,
    valueDate: '2026-11-08',
    paymentAccountId: org.accountId,
    recordedByPartyId: org.partyId,
    onBehalf: false,
    ...over,
  });
  const confirm = (caseId: string, over: Partial<ReceiptCandidate> = {}) => inOrg((tx) => confirmReceipt(tx, candidate(caseId, over)));
  const balance = (caseId: string) => inOrg((tx) => getDepositBalance(tx, caseId));
  const journalCount = async (caseId: string) =>
    (await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]))).rows[0].n;
  /** 資料庫的今天（台北）加減幾天。 */
  const day = async (offset = 0): Promise<string> =>
    (await inOrg((tx) => tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date + $1::int, 'YYYY-MM-DD') AS d`, [offset]))).rows[0].d;
  const newCase = (options: Parameters<typeof seedLedgerCase>[2] = {}) => inOrg((tx) => seedLedgerCase(tx, org.orgId, options));

  describe('第 3 項：押金不得超過約定金額', () => {
    it('約定 6 萬，已收 6 萬後再登錄 6 萬：擋下，餘額仍是 6 萬', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId)).ok).toBe(true);
      const second = await confirm(caseId);
      expect(second).toEqual({ ok: false, failure: { code: 'deposit_exceeds_expected', expectedAmount: 60000, balance: 60000, acceptable: 0 } });
      expect((await confirm(caseId)).ok).toBe(false);
      expect(await balance(caseId)).toBe(60000);
      expect(await journalCount(caseId)).toBe(1);
    });

    it('一筆就超過約定金額：擋下，回報還能登錄多少', async () => {
      const caseId = await newCase();
      expect(await confirm(caseId, { amount: 60001 })).toEqual({
        ok: false,
        failure: { code: 'deposit_exceeds_expected', expectedAmount: 60000, balance: 0, acceptable: 60000 },
      });
      expect(await balance(caseId)).toBe(0);
    });

    it('分次收：2 萬加 4 萬剛好等於約定金額，都能登錄；再多 1 元擋下', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId, { amount: 20000 })).ok).toBe(true);
      expect((await confirm(caseId, { amount: 40000 })).ok).toBe(true);
      expect(await balance(caseId)).toBe(60000);
      expect(await confirm(caseId, { amount: 1 })).toMatchObject({ ok: false, failure: { code: 'deposit_exceeds_expected', acceptable: 0 } });
    });

    it('補收差額：先收 5 萬，差額 1 萬能登錄', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId, { amount: 50000 })).ok).toBe(true);
      expect(await confirm(caseId, { amount: 10001 })).toMatchObject({ ok: false, failure: { code: 'deposit_exceeds_expected', balance: 50000, acceptable: 10000 } });
      expect((await confirm(caseId, { amount: 10000 })).ok).toBe(true);
      expect(await balance(caseId)).toBe(60000);
    });

    it('調高押金的續約：續約案件約定 8 萬，上一件轉入 6 萬後，補收 2 萬能登錄', async () => {
      const caseId = await newCase({ terms: { deposit: 80000 } });
      // 上一件轉入的押金（PR #1715 的 deposit_transferred_in）：借收款帳戶，貸這件案件的押金
      await inOrg(async (tx) => {
        const journalId = newUlid();
        await tx.query(
          `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
           VALUES ($1, $2, $3, 'deposit_transferred_in', $3, '2026-11-01')`,
          [journalId, org.orgId, caseId],
        );
        await tx.query(
          `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
             ($1, $2, $3, $4, 1, $5, 60000, 0),
             ($6, $2, $3, $4, 2, $7, 0, 60000)`,
          [newUlid(), org.orgId, caseId, journalId, `asset.bank.${org.accountId}`, newUlid(), `liability.deposit.${caseId}`],
        );
      });
      expect(await confirm(caseId, { amount: 20001 })).toMatchObject({ ok: false, failure: { code: 'deposit_exceeds_expected', expectedAmount: 80000, balance: 60000, acceptable: 20000 } });
      expect((await confirm(caseId, { amount: 20000 })).ok).toBe(true);
      expect(await balance(caseId)).toBe(80000);
    });

    it('合約沒有約定押金（約定金額 0）：押金一律擋下', async () => {
      const caseId = await newCase({ terms: { deposit: null } });
      expect(await confirm(caseId, { amount: 1 })).toEqual({ ok: false, failure: { code: 'deposit_exceeds_expected', expectedAmount: 0, balance: 0, acceptable: 0 } });
    });

    it('租金不受押金上限影響', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId)).ok).toBe(true);
      expect((await confirm(caseId, { purpose: 'rent', amount: 200000 })).ok).toBe(true);
    });

    it('重送已成功的押金入帳：回原本那筆，不當成超收', async () => {
      const caseId = await newCase();
      const same = candidate(caseId);
      expect((await inOrg((tx) => confirmReceipt(tx, same))).ok).toBe(true);
      expect(await inOrg((tx) => confirmReceipt(tx, same))).toMatchObject({ ok: true, duplicate: true });
    });
  });

  describe('第 4 項：入帳日必須在合理範圍內', () => {
    it.each(['2099-01-01', '1900-01-01'])('入帳日 %s：擋下，不寫分錄', async (valueDate) => {
      const caseId = await newCase();
      const result = await confirm(caseId, { purpose: 'rent', amount: 30000, valueDate });
      expect(result).toMatchObject({ ok: false, failure: { code: 'value_date_out_of_range', earliest: '2025-10-31', latest: await day() } });
      expect(await journalCount(caseId)).toBe(0);
    });

    it('今天可以，明天擋下', async () => {
      const caseId = await newCase();
      expect((await confirm(caseId, { purpose: 'rent', amount: 100, valueDate: await day() })).ok).toBe(true);
      expect(await confirm(caseId, { purpose: 'rent', amount: 100, valueDate: await day(1) })).toMatchObject({ ok: false, failure: { code: 'value_date_out_of_range' } });
    });

    it('下限是租期開始日往前 366 天：當天可以，再早一天擋下', async () => {
      const caseId = await newCase();
      // 租期從 2026-11-01 開始，往前 366 天是 2025-10-31
      expect((await confirm(caseId, { purpose: 'rent', amount: 100, valueDate: '2025-10-31' })).ok).toBe(true);
      expect(await confirm(caseId, { purpose: 'rent', amount: 100, valueDate: '2025-10-30' })).toMatchObject({
        ok: false,
        failure: { code: 'value_date_out_of_range', earliest: '2025-10-31' },
      });
    });

    it('補登以前的款項：三年前開始的租約，當年的押金與租金都能登錄', async () => {
      const caseId = await newCase({ terms: { startDate: '2023-03-01', endDate: '2024-02-29' }, term: { start: '2023-03-01', end: '2024-02-29' } });
      expect((await confirm(caseId, { valueDate: '2023-02-20' })).ok).toBe(true);
      expect((await confirm(caseId, { purpose: 'rent', amount: 30000, valueDate: '2023-03-05' })).ok).toBe(true);
      expect((await confirm(caseId, { purpose: 'rent', amount: 30000, valueDate: '2024-02-05' })).ok).toBe(true);
    });

    it('案件有租期時以案件的租期開始日為準', async () => {
      const caseId = await newCase({ term: { start: '2026-12-01', end: '2027-01-31' } });
      // 往前 366 天是 2025-11-30
      expect(await confirm(caseId, { purpose: 'rent', amount: 100, valueDate: '2025-11-29' })).toMatchObject({ ok: false, failure: { code: 'value_date_out_of_range', earliest: '2025-11-30' } });
      expect((await confirm(caseId, { purpose: 'rent', amount: 100, valueDate: '2025-11-30' })).ok).toBe(true);
    });
  });

  describe('第 2 項（入帳這一側）：案件不在能入帳的狀態時擋下', () => {
    it.each(['closed', 'aborted', 'draft', 'signing'])('案件在 %s：擋下，不寫分錄', async (state) => {
      const caseId = await newCase();
      await inOrg((tx) => setCaseState(tx, caseId, state));
      expect(await confirm(caseId, { purpose: 'rent', amount: 30000 })).toEqual({ ok: false, failure: { code: 'wrong_state' } });
      expect(await journalCount(caseId)).toBe(0);
    });

    it.each(['active', 'move_out', 'settling'])('案件在 %s：照常入帳', async (state) => {
      const caseId = await newCase();
      await inOrg((tx) => setCaseState(tx, caseId, state));
      expect((await confirm(caseId, { purpose: 'rent', amount: 30000 })).ok).toBe(true);
    });
  });
});
