import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { getPrepaidBalance, listPeriodViews } from '../ledger/receipt-reads';
import type { ReceiptCandidate } from '../ledger/receipt-types';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, moveToSettling, recordMoveOutStarted, seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { terminateCasePeriods } from './terminate';

// #1721 第 1 項與第 5 項：預繳後提前終止，以及取消應收期別的終止日。
// 接縫是 terminateCasePeriods 與 confirmReceipt 的回傳值，加上讀取函式與科目餘額。期望值是手算的字面值。
// 期別：2026-11、2026-12、2027-01 各 30000。終止日 2026-11-20 在第一期內，後兩期取消。

const TERMINATION = '2026-11-20';

describe('預繳後提前終止（#1721）', () => {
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
  const rent = (caseId: string, amount: number): ReceiptCandidate => ({
    source: 'manual',
    externalId: newUlid(),
    caseId,
    purpose: 'rent',
    amount,
    valueDate: '2026-11-08',
    paymentAccountId: org.accountId,
    recordedByPartyId: org.partyId,
    onBehalf: false,
  });
  const receive = async (caseId: string, amount: number) => {
    const result = await inOrg((tx) => confirmReceipt(tx, rent(caseId, amount)));
    if (!result.ok) throw new Error(`入帳失敗：${result.failure.code}`);
    return result;
  };
  const cancel = (caseId: string, date = TERMINATION) => inOrg((tx) => terminateCasePeriods(tx, caseId, date));

  describe('第 1 項：同一組事實不論先後，帳都一樣', () => {
    it('先登錄 9 萬再取消：後兩期的 6 萬轉成預收租金，已取消的期別上沒有有效配置', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      const received = await receive(caseId, 90000);
      expect(received.allocations.map((a) => [a.periodKey, a.amount])).toEqual([
        ['2026-11', 30000],
        ['2026-12', 30000],
        ['2027-01', 30000],
      ]);
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));

      const result = await cancel(caseId);
      expect(result).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 });

      expect(await inOrg((tx) => getPrepaidBalance(tx, caseId))).toBe(60000);
      const facts = await inOrg((tx) => ledgerFacts(tx, caseId));
      expect(facts.balances).toEqual({ 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 });
      expect(facts.activeAllocations).toEqual([['2026-11', 30000]]);
      const views = await inOrg((tx) => listPeriodViews(tx, caseId));
      expect(views.map((p) => [p.periodKey, p.status, p.allocated])).toEqual([
        ['2026-11', 'paid', 30000],
        ['2026-12', 'cancelled', 0],
        ['2027-01', 'cancelled', 0],
      ]);
    });

    it('先取消再登錄 9 萬：租金 3 萬、預收 6 萬（對照組，修正前就是這樣）', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
      expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'] });
      const received = await receive(caseId, 90000);
      expect(received.prepaid).toBe(60000);
      const facts = await inOrg((tx) => ledgerFacts(tx, caseId));
      expect(facts.balances).toEqual({ 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 });
      expect(facts.activeAllocations).toEqual([['2026-11', 30000]]);
    });

    it.each([
      ['一次付三期', [90000]],
      ['分三次各付一期', [30000, 30000, 30000]],
      ['第一期只付一部分，再付超過的', [10000, 70000]],
      ['付超過三期', [100000]],
    ])('%s：先登錄再取消，和先取消再登錄，帳相同', async (_label, amounts) => {
      const first = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      for (const amount of amounts) await receive(first, amount);
      await inOrg((tx) => moveToSettling(tx, first, TERMINATION));
      expect((await cancel(first)).ok).toBe(true);

      const second = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, second, TERMINATION));
      expect((await cancel(second)).ok).toBe(true);
      for (const amount of amounts) await receive(second, amount);

      expect(await inOrg((tx) => ledgerFacts(tx, first))).toEqual(await inOrg((tx) => ledgerFacts(tx, second)));
    });

    it('已取消的期別上沒有配置時，不寫分錄，回報轉成預收的金額是 0', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 30000);
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
      expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 0 });
      const journals = await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]));
      expect(journals.rows[0].n).toBe(1);
    });

    it('重送同一個終止日：不再取消，也不再轉一次', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 90000);
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
      await cancel(caseId);
      expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: [], releasedToPrepaid: 0 });
      expect(await inOrg((tx) => getPrepaidBalance(tx, caseId))).toBe(60000);
    });

    it('終止日所在的期別不調整金額，配置也不動（ADR-0050 決議 5）', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 90000);
      await inOrg((tx) => moveToSettling(tx, caseId, '2026-12-10'));
      expect(await cancel(caseId, '2026-12-10')).toMatchObject({ ok: true, cancelledPeriods: ['2027-01'], releasedToPrepaid: 30000 });
      const facts = await inOrg((tx) => ledgerFacts(tx, caseId));
      expect(facts.activeAllocations).toEqual([
        ['2026-11', 30000],
        ['2026-12', 30000],
      ]);
      expect(facts.balances).toEqual({ 'asset.bank': 90000, 'income.rent': 60000, 'liability.prepaid_rent': 30000 });
    });
  });

  describe('第 5 項：終止日必須和案件記下的終止日一致', () => {
    it('和記下的終止日不同：擋下，什麼都不改，回報記下的終止日', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, caseId, '2026-12-10'));
      expect(await cancel(caseId, TERMINATION)).toEqual({ ok: false, reason: 'termination_date_mismatch', recordedDate: '2026-12-10' });
      expect((await inOrg((tx) => ledgerFacts(tx, caseId))).periods.every(([, state]) => state === 'active')).toBe(true);
    });

    it('案件沒有記下終止日（到期結束）：擋下，什麼都不改', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg(async (tx) => {
        await recordMoveOutStarted(tx, caseId, { endReason: 'expiry' });
        await setCaseState(tx, caseId, 'settling');
      });
      expect(await cancel(caseId)).toEqual({ ok: false, reason: 'no_termination_date' });
      expect((await inOrg((tx) => ledgerFacts(tx, caseId))).periods.every(([, state]) => state === 'active')).toBe(true);
    });

    it('案件沒有發起退租的紀錄：擋下', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId, { state: 'settling' }));
      expect(await cancel(caseId)).toEqual({ ok: false, reason: 'no_termination_date' });
    });

    it('和記下的終止日相同：照常取消', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
      expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'] });
    });
  });
});
