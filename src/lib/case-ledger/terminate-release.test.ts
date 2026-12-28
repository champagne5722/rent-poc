import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { getPrepaidBalance, listPeriodViews } from '../ledger/receipt-reads';
import type { ReceiptCandidate } from '../ledger/receipt-types';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, moveToSettling, recordMoveOutCancelled, recordMoveOutStarted, seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { pendingCancellation } from './pending-cancellation';
import { getTerminationDate, terminateCasePeriods } from './terminate';

// #1784（#1721 第 1 項與第 5 項）：預繳後提前終止，以及取消應收期別的終止日。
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
  const rent = (caseId: string, amount: number, valueDate = '2026-11-08'): ReceiptCandidate => ({
    source: 'manual',
    externalId: newUlid(),
    caseId,
    purpose: 'rent',
    amount,
    valueDate,
    paymentAccountId: org.accountId,
    recordedByPartyId: org.partyId,
    onBehalf: false,
  });
  const receive = async (caseId: string, amount: number, valueDate?: string) => {
    const result = await inOrg((tx) => confirmReceipt(tx, rent(caseId, amount, valueDate)));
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

  describe('依分錄生效日截帳：兩種順序也相同（#1784，PR #1735 盲審指出的差異）', () => {
    // 轉回預收的分錄，生效日取原本那筆入帳的入帳日，不取終止日：
    // 入帳日晚於終止日時，轉回預收不會早於入帳；入帳日早於終止日時，和「先取消再補登」記在同一天。
    it.each([
      ['入帳日早於終止日（補登以前收到的款項）', '2026-11-08'],
      ['入帳日就是終止日', '2026-11-20'],
      ['入帳日晚於終止日', '2026-11-25'],
    ])('%s：先登錄再取消、先取消再登錄，每一個生效日的科目淨額都相同', async (_label, valueDate) => {
      const first = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(first, 90000, valueDate);
      await inOrg((tx) => moveToSettling(tx, first, TERMINATION));
      expect((await cancel(first)).ok).toBe(true);

      const second = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, second, TERMINATION));
      expect((await cancel(second)).ok).toBe(true);
      await receive(second, 90000, valueDate);

      const [a, b] = [await inOrg((tx) => ledgerFacts(tx, first)), await inOrg((tx) => ledgerFacts(tx, second))];
      expect(a.byDate).toEqual([[valueDate, { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 }]]);
      expect(a).toEqual(b);
    });

    it('兩筆入帳日不同的款項：轉回預收各記在自己的入帳日，沒有一天的租金收入是負的', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 60000, '2026-11-08');
      await receive(caseId, 30000, '2026-11-25');
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
      expect(await cancel(caseId)).toMatchObject({ ok: true, releasedToPrepaid: 60000 });
      expect((await inOrg((tx) => ledgerFacts(tx, caseId))).byDate).toEqual([
        ['2026-11-08', { 'asset.bank': 60000, 'income.rent': 30000, 'liability.prepaid_rent': 30000 }],
        ['2026-11-25', { 'asset.bank': 30000, 'liability.prepaid_rent': 30000 }],
      ]);
    });
  });

  describe('第 5 項：終止日必須和案件記下的終止日一致', () => {
    it('和記下的終止日不同：擋下，什麼都不改，回報記下的終止日', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, caseId, '2026-12-10'));
      expect(await cancel(caseId, TERMINATION)).toEqual({ ok: false, reason: 'termination_date_mismatch', terminationDate: '2026-12-10' });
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

    it('退租取消過（案件回到生效中）：之前記下的終止日不再有效，讀取回 null', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg(async (tx) => {
        await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION });
        expect(await getTerminationDate(tx, caseId)).toBe(TERMINATION);
        await recordMoveOutCancelled(tx, caseId);
        expect(await getTerminationDate(tx, caseId)).toBeNull();
      });
    });

    it('退租取消後再發起一次：用最新那一次記下的終止日', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg(async (tx) => {
        await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION });
        await recordMoveOutCancelled(tx, caseId);
        await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: '2026-12-10' });
        await setCaseState(tx, caseId, 'settling');
      });
      expect(await inOrg((tx) => getTerminationDate(tx, caseId))).toBe('2026-12-10');
      expect(await cancel(caseId, TERMINATION)).toEqual({ ok: false, reason: 'termination_date_mismatch', terminationDate: '2026-12-10' });
      expect(await cancel(caseId, '2026-12-10')).toMatchObject({ ok: true, cancelledPeriods: ['2027-01'] });
    });

    // 事件編號（ULID）由各個服務行程自己產生。兩個行程的時鐘不同時，後寫的編號可能比較小，所以不能用編號決定哪一筆最新
    describe('事件編號的大小和轉移的先後相反', () => {
      /** 由大到小的三個編號：先寫的比較大。 */
      const descending = () => [newUlid(), newUlid(), newUlid()].sort().reverse();

      it('發起之後取消退租：終止日不再有效', async () => {
        const [first, second] = descending();
        const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
        await inOrg((tx) => recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION }, first));
        await inOrg((tx) => recordMoveOutCancelled(tx, caseId, second));
        expect(await inOrg((tx) => getTerminationDate(tx, caseId))).toBeNull();
        // 退租已取消的案件到期結算：沒有終止日，不會要人去取消期別
        await inOrg((tx) => setCaseState(tx, caseId, 'settling'));
        expect(await cancel(caseId)).toEqual({ ok: false, reason: 'no_termination_date' });
        expect(await inOrg((tx) => pendingCancellation(tx, caseId))).toEqual({ kind: 'none' });
      });

      it('取消退租之後再發起：用再次發起時記下的終止日，取消的是那個終止日之後的期別', async () => {
        const [first, second, third] = descending();
        const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
        await inOrg((tx) => recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION }, first));
        await inOrg((tx) => recordMoveOutCancelled(tx, caseId, second));
        await inOrg((tx) => recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: '2026-12-10' }, third));
        await inOrg((tx) => setCaseState(tx, caseId, 'settling'));
        expect(await inOrg((tx) => getTerminationDate(tx, caseId))).toBe('2026-12-10');
        expect(await cancel(caseId, TERMINATION)).toEqual({ ok: false, reason: 'termination_date_mismatch', terminationDate: '2026-12-10' });
        expect(await cancel(caseId, '2026-12-10')).toMatchObject({ ok: true, cancelledPeriods: ['2027-01'] });
      });

      it('加上寫入順序之前的事件沒有序號：之後寫的取消退租仍然比它新', async () => {
        const [first, second] = descending();
        const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
        await inOrg((tx) =>
          tx.query(
            `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at, seq)
             VALUES ($1, current_setting('app.org_id', true), $2, 'move_out_started', 'active', 'move_out', $3::jsonb, now(), NULL)`,
            [first, caseId, JSON.stringify({ endReason: 'early_termination', terminationDate: TERMINATION })],
          ),
        );
        expect(await inOrg((tx) => getTerminationDate(tx, caseId))).toBe(TERMINATION);
        await inOrg((tx) => recordMoveOutCancelled(tx, caseId, second));
        expect(await inOrg((tx) => getTerminationDate(tx, caseId))).toBeNull();
      });
    });

    it('和記下的終止日相同：照常取消', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
      expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'] });
    });
  });
});
