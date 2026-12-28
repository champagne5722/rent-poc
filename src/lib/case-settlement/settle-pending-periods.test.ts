import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { terminateCasePeriods } from '../case-ledger';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { getPrepaidBalance } from '../ledger/receipt-reads';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, moveToSettling, recordMoveOutStarted, seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { recordSettlement } from './record';

// #1721 盲審必改 1：預繳後提前終止，使用者沒有先按「取消應收期別」就記錄系統外結算。
// 案件結案後不能再取消期別，多繳的租金會永遠留在租金收入。結算必須在同一把鎖內把終止日之後的期別取消、把租金轉回預收。
// 接縫是 recordSettlement 的回傳值與科目餘額。期別：2026-11、2026-12、2027-01 各 30000，終止日 2026-11-20 在第一期內。

const TERMINATION = '2026-11-20';
const EXPECTED = {
  balances: { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 },
  activeAllocations: [['2026-11', 30000]],
  periods: [
    ['2026-11', 'active'],
    ['2026-12', 'cancelled'],
    ['2027-01', 'cancelled'],
  ],
};

describe('系統外結算時處理還沒取消的應收期別（#1721）', () => {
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
  const settle = (caseId: string, unsettledReason?: string) =>
    inOrg((tx) => recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', unsettledReason, evidence: null, actorPartyId: org.partyId, path: 'host_org' }));
  const facts = (caseId: string) => inOrg((tx) => ledgerFacts(tx, caseId));
  const stateOf = async (caseId: string) => (await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))).rows[0].state;
  /** 預繳三期 9 萬，提前終止，進到結算中。 */
  async function prepaidAndTerminated(): Promise<string> {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
    return caseId;
  }

  it('沒有先取消就結算：結算把終止日之後的期別取消，租金 3 萬、預收 6 萬，回報取消的期別與金額', async () => {
    const caseId = await prepaidAndTerminated();
    const result = await settle(caseId);
    expect(result).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 });
    expect(await stateOf(caseId)).toBe('closed');
    expect(await facts(caseId)).toEqual(EXPECTED);
    expect(await inOrg((tx) => getPrepaidBalance(tx, caseId))).toBe(60000);
  });

  it('先取消再結算、直接結算：帳相同', async () => {
    const first = await prepaidAndTerminated();
    expect((await inOrg((tx) => terminateCasePeriods(tx, first, TERMINATION))).ok).toBe(true);
    expect(await settle(first)).toMatchObject({ ok: true, cancelledPeriods: [], releasedToPrepaid: 0 });

    const second = await prepaidAndTerminated();
    expect((await settle(second)).ok).toBe(true);

    expect(await facts(first)).toEqual(EXPECTED);
    expect(await facts(second)).toEqual(EXPECTED);
  });

  it('結案之後再按取消應收期別：回 wrong_state，帳已經是對的', async () => {
    const caseId = await prepaidAndTerminated();
    expect((await settle(caseId)).ok).toBe(true);
    expect(await inOrg((tx) => terminateCasePeriods(tx, caseId, TERMINATION))).toEqual({ ok: false, reason: 'wrong_state' });
    expect(await facts(caseId)).toEqual(EXPECTED);
  });

  it('結算被擋下（押金餘額不是 0 而沒有未結原因）：期別不取消，什麼都不寫', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await receive(caseId, 'security_deposit', 60000);
    await inOrg((tx) => moveToSettling(tx, caseId, TERMINATION));
    expect(await settle(caseId)).toEqual({ ok: false, failure: { reason: 'unsettled_reason_required' } });
    const after = await facts(caseId);
    expect(after.periods.every(([, state]) => state === 'active')).toBe(true);
    expect(after.balances['income.rent']).toBe(90000);
    // 填了未結原因就成立，期別一併取消
    expect(await settle(caseId, '押金在系統外返還')).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 });
  });

  it('到期結束的案件（沒有記下終止日）：結算不取消任何期別', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await inOrg(async (tx) => {
      await recordMoveOutStarted(tx, caseId, { endReason: 'expiry' });
      await setCaseState(tx, caseId, 'settling');
    });
    expect(await settle(caseId)).toMatchObject({ ok: true, cancelledPeriods: [], releasedToPrepaid: 0 });
    const after = await facts(caseId);
    expect(after.periods.every(([, state]) => state === 'active')).toBe(true);
    expect(after.balances).toEqual({ 'asset.bank': 90000, 'income.rent': 90000 });
  });

  it('記下的終止日不在租期內（資料有誤）：結算照常成立，不取消任何期別', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await receive(caseId, 'rent', 90000);
    await inOrg((tx) => moveToSettling(tx, caseId, '2026-10-01'));
    expect(await settle(caseId)).toMatchObject({ ok: true, cancelledPeriods: [], releasedToPrepaid: 0 });
    expect((await facts(caseId)).periods.every(([, state]) => state === 'active')).toBe(true);
  });
});
