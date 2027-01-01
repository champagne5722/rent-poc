import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { terminateCasePeriods } from '../case-ledger';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, moveToSettling, recordMoveOutCancelled, recordMoveOutStarted, seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { recordSettlement } from './record';
import { settlementFailureResponse } from './route-support';
import type { RecordSettlementInput } from './types';

// #1784（#1721 拆出，PR #1735 盲審必改 2）：預繳後提前終止，使用者沒有先按「取消應收期別」就記錄系統外結算。
// 案件結案後不能再取消期別，多繳的租金會永遠留在租金收入。所以結算先擋下，請使用者先取消；結算不代為取消。
// 不看是誰按的：這裡是自管案件（主辦組織自己能取消）。業者沒有收租範圍、委託已失效的屋主、「結束此案件」在
// src/app/api/cases/prepaid-termination-paths.route.test.ts。
// 接縫是 recordSettlement 的回傳值與科目餘額。期別：2026-11、2026-12、2027-01 各 30000，終止日 2026-11-20 在第一期內。

const TERMINATION = '2026-11-20';
const AFTER_CANCEL = {
  balances: { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 },
  activeAllocations: [['2026-11', 30000]],
  periods: [
    ['2026-11', 'active'],
    ['2026-12', 'cancelled'],
    ['2027-01', 'cancelled'],
  ],
  // 依分錄生效日：全部記在入帳日，轉回預收也是
  byDate: [['2026-11-08', { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 }]],
};
const WHO = { cancelBy: ['host_org'], callerCanCancel: true };
const BLOCKED = { ok: false, failure: { reason: 'periods_pending_cancellation', terminationDate: TERMINATION, periodKeys: ['2026-12', '2027-01'], allocated: 60000, ...WHO } };

describe('系統外結算遇到還沒取消的應收期別（#1784）', () => {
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

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId, partyId: org.partyId }, fn);
  const receive = async (caseId: string, purpose: 'rent' | 'security_deposit', amount: number) => {
    const result = await inOrg((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose, amount, valueDate: '2026-11-08', paymentAccountId: org.accountId, recordedByPartyId: org.partyId, onBehalf: false }),
    );
    if (!result.ok) throw new Error(`入帳失敗：${result.failure.code}`);
  };
  const settle = (caseId: string, over: Partial<RecordSettlementInput> = {}) =>
    inOrg((tx) => recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: org.partyId, path: 'host_org', ...over }));
  const cancel = (caseId: string) => inOrg((tx) => terminateCasePeriods(tx, caseId, TERMINATION));
  const facts = (caseId: string) => inOrg((tx) => ledgerFacts(tx, caseId));
  const stateOf = async (caseId: string) => (await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))).rows[0].state;
  const settlementCount = async (caseId: string) => (await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.case_settlements WHERE case_id = $1`, [caseId]))).rows[0].n;
  /** 預繳若干元，提前終止，進到結算中。 */
  async function terminatedAfter(rent: number): Promise<string> {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    if (rent > 0) await receive(caseId, 'rent', rent);
    await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
    return caseId;
  }

  it('預繳三期、沒有先取消就結算：擋下，說明要先取消哪幾期，什麼都不寫，案件仍在結算中', async () => {
    const caseId = await terminatedAfter(90000);
    const before = await facts(caseId);
    expect(await settle(caseId)).toEqual(BLOCKED);
    expect(await stateOf(caseId)).toBe('settling');
    expect(await settlementCount(caseId)).toBe(0);
    expect(await facts(caseId)).toEqual(before);
  });

  it('先取消再結算：兩個都成立，結案後租金 3 萬、預收 6 萬', async () => {
    const caseId = await terminatedAfter(90000);
    expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 });
    expect((await settle(caseId)).ok).toBe(true);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await facts(caseId)).toEqual(AFTER_CANCEL);
  });

  it('先結算（被擋）、再取消、再結算：最後的帳和先取消再結算相同', async () => {
    const caseId = await terminatedAfter(90000);
    expect(await settle(caseId)).toEqual(BLOCKED);
    expect((await cancel(caseId)).ok).toBe(true);
    expect((await settle(caseId)).ok).toBe(true);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await facts(caseId)).toEqual(AFTER_CANCEL);
  });

  it('後兩期沒有配置（只付第一期）也擋下：不取消就結案，會留下已結案案件裡生效、未入帳的期別', async () => {
    const caseId = await terminatedAfter(30000);
    expect(await settle(caseId)).toEqual({ ok: false, failure: { reason: 'periods_pending_cancellation', terminationDate: TERMINATION, periodKeys: ['2026-12', '2027-01'], allocated: 0, ...WHO } });
    expect(await cancel(caseId)).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 0 });
    expect((await settle(caseId)).ok).toBe(true);
    expect((await facts(caseId)).balances).toEqual({ 'asset.bank': 30000, 'income.rent': 30000 });
  });

  it('只配到要取消的其中一期：兩期都列出，金額是那一期配的', async () => {
    const caseId = await terminatedAfter(45000);
    expect(await settle(caseId)).toEqual({ ok: false, failure: { reason: 'periods_pending_cancellation', terminationDate: TERMINATION, periodKeys: ['2026-12', '2027-01'], allocated: 15000, ...WHO } });
  });

  it('其他的拒絕先於這一項：押金餘額不是 0 而沒有未結原因，回 unsettled_reason_required', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await receive(caseId, 'security_deposit', 60000);
    await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
    expect(await settle(caseId)).toEqual({ ok: false, failure: { reason: 'unsettled_reason_required' } });
    expect(await settle(caseId, { unsettledReason: '押金在系統外返還' })).toEqual(BLOCKED);
  });

  it('到期結束的案件（沒有記下終止日）：不擋', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await inOrg(async (tx) => {
      await recordMoveOutStarted(tx, caseId, { endReason: 'expiry' });
      await setCaseState(tx, caseId, 'settling');
    });
    expect((await settle(caseId)).ok).toBe(true);
    expect((await facts(caseId)).balances).toEqual({ 'asset.bank': 90000, 'income.rent': 90000 });
  });

  it('退租取消過、案件沒有再記終止日：不擋（終止日已經不算數）', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await inOrg(async (tx) => {
      await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION });
      await recordMoveOutCancelled(tx, caseId);
      await recordMoveOutStarted(tx, caseId, { endReason: 'expiry' });
      await setCaseState(tx, caseId, 'settling');
    });
    expect((await settle(caseId)).ok).toBe(true);
  });

  describe('既有異常：案件記的終止日用不了（正常入口填不出來，直接寫資料才會有）', () => {
    it('記下的終止日早於租期開始：取消應收期別會拒絕，結算也擋下並說明，什麼都不寫', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 'rent', 90000);
      await inOrg((tx) => moveToSettling(tx, caseId, '2026-10-01'));
      expect(await inOrg((tx) => terminateCasePeriods(tx, caseId, '2026-10-01'))).toMatchObject({ ok: false, reason: 'out_of_term' });
      const before = await facts(caseId);
      expect(await settle(caseId)).toEqual({
        ok: false,
        failure: { reason: 'termination_date_unusable', problem: 'out_of_term', terminationDate: '2026-10-01', termStart: '2026-11-01', termEnd: '2027-01-31' },
      });
      expect(await stateOf(caseId)).toBe('settling');
      expect(await facts(caseId)).toEqual(before);
    });

    it('結束原因是提前終止，卻沒有合法的終止日：擋下並說明', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 'rent', 90000);
      await inOrg(async (tx) => {
        await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: '2026-02-30' });
        await setCaseState(tx, caseId, 'settling');
      });
      expect(await settle(caseId)).toEqual({
        ok: false,
        failure: { reason: 'termination_date_unusable', problem: 'missing', terminationDate: null, termStart: '2026-11-01', termEnd: '2027-01-31' },
      });
      expect(await stateOf(caseId)).toBe('settling');
    });

    it('記下的終止日晚於租期結束：之後沒有期別要取消，也擋下並說明；不擋的話，履歷會用這一天把租期延長', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await receive(caseId, 'rent', 90000);
      await inOrg((tx) => moveToSettling(tx, caseId, '2027-03-01'));
      const before = await facts(caseId);
      expect(await settle(caseId)).toEqual({
        ok: false,
        failure: { reason: 'termination_date_unusable', problem: 'out_of_term', terminationDate: '2027-03-01', termStart: '2026-11-01', termEnd: '2027-01-31' },
      });
      expect(await stateOf(caseId)).toBe('settling');
      expect(await facts(caseId)).toEqual(before);
    });

    it('終止日就是租期最後一天：在租期內，沒有期別要取消，不擋', async () => {
      const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
      await inOrg((tx) => moveToSettling(tx, caseId, '2027-01-31'));
      expect((await settle(caseId)).ok).toBe(true);
    });

    it('對外的回應：409 termination_date_unusable，寫出記下的終止日、租期與目前沒有更正入口', async () => {
      const res = settlementFailureResponse({ reason: 'termination_date_unusable', problem: 'out_of_term', terminationDate: '2026-10-01', termStart: '2026-11-01', termEnd: '2027-01-31' });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: '案件記下的終止日（2026-10-01）不在租期內（2026-11-01 至 2027-01-31），系統無法判斷哪些應收期別要取消，所以不能記錄結算。目前沒有更正終止日的入口，請洽平台處理',
        code: 'termination_date_unusable',
        problem: 'out_of_term',
        terminationDate: '2026-10-01',
        termStart: '2026-11-01',
        termEnd: '2027-01-31',
      });
      const missing = await settlementFailureResponse({ reason: 'termination_date_unusable', problem: 'missing', terminationDate: null, termStart: '2026-11-01', termEnd: '2027-01-31' }).json();
      expect(missing.error).toBe('案件的結束原因是提前終止，卻沒有記下合法的終止日（缺漏，或不是存在的日期），系統無法判斷哪些應收期別要取消，所以不能記錄結算。目前沒有更正終止日的入口，請洽平台處理');
    });
  });

  it('不看是誰按的：呼叫端不能用參數關掉這項檢查（PR #1735 的 canCancelPeriods: false 已經拿掉）', async () => {
    const caseId = await terminatedAfter(90000);
    // 舊版的參數：傳了也沒有用
    expect(await settle(caseId, { canCancelPeriods: false } as Partial<RecordSettlementInput>)).toEqual(BLOCKED);
    expect(await stateOf(caseId)).toBe('settling');
  });

  it('對外的回應：409，寫出終止日、哪幾期、收了多少、誰可以取消、去哪裡按', async () => {
    const pending = { reason: 'periods_pending_cancellation' as const, terminationDate: TERMINATION, periodKeys: ['2026-12', '2027-01'], allocated: 60000 };
    const self = settlementFailureResponse({ ...pending, cancelBy: ['host_org'], callerCanCancel: true });
    expect(self.status).toBe(409);
    expect(await self.json()).toEqual({
      error:
        '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再記錄結算',
      code: 'periods_pending_cancellation',
      terminationDate: TERMINATION,
      periodKeys: ['2026-12', '2027-01'],
      allocated: 60000,
      cancelBy: ['host_org'],
      callerCanCancel: true,
    });
    // 沒有收錢時也寫明：不寫的話，看的人分不出是沒收還是系統漏列
    const none = await settlementFailureResponse({ ...pending, periodKeys: ['2027-01'], allocated: 0, cancelBy: ['host_org'], callerCanCancel: true }).json();
    expect(none.error).toBe('終止日（2026-11-20）之後還有 1 期應收期別沒有取消（2027-01），這幾期尚未收款。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再記錄結算');
    // 業者自己不能取消（委託範圍不含收租，或委託已失效）：寫明由屋主取消、去哪裡按
    const byOwner = await settlementFailureResponse({ ...pending, cancelBy: ['lessor'], callerCanCancel: false }).json();
    expect(byOwner.error).toBe(
      '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。這些期別由屋主取消：請屋主登入後開啟這個案件，在「取消終止日之後的應收期別」按「取消應收期別」。屋主取消之後，再記錄結算',
    );
    // 屋主自己不能取消（委託仍然有效、範圍含收租）：寫明由業者取消
    const byHost = await settlementFailureResponse({ ...pending, cancelBy: ['host_org'], callerCanCancel: false }).json();
    expect(byHost.error).toBe(
      '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。這些期別由業者取消：請業者在這個案件的「結算」頁籤，在「取消終止日之後的應收期別」按「取消應收期別」。業者取消之後，再記錄結算',
    );
  });
});
