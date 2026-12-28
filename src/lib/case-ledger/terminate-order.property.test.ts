import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, moveToSettling, seedLedgerCase, seedLedgerOrg, type LedgerFacts, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { terminateCasePeriods } from './terminate';

// #1784（#1721 拆出）的自動檢查：同一組事實不論先後，帳都一樣。
// 每個種子隨機產生一組事實（幾筆租金、各多少、各自的入帳日、終止日在哪一期），再把「取消應收期別」放在每一個可能的位置
// （第一筆入帳之前、任兩筆之間、最後一筆之後），每個位置各在一件新案件上做一遍，結果必須全部相同。
// 另外核對兩件和順序無關的事：
// 1. 手算模型：租金收入等於生效期別的應收金額與入帳合計較小者，其餘是預收。模型不看配置，也不看分錄的借貸。
// 2. 已取消的期別上沒有有效配置、沒有一期的有效配置超過應收金額（直接數資料表）。
// 3. 依分錄生效日分開的科目淨額也相同：不論用哪一天截帳，餘額都一樣。
// 種子亂數（mulberry32）：同一個種子永遠產生同一個序列，失敗時能重現。
// 期別：2026-11、2026-12、2027-01 各 30000。

function makeRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
  };
}

const NUM_SEEDS = 12;
/** 終止日與取消之後還生效的期別數。 */
const TERMINATIONS = [
  { date: '2026-11-01', activePeriods: 1 },
  { date: '2026-11-20', activePeriods: 1 },
  { date: '2026-12-01', activePeriods: 2 },
  { date: '2026-12-31', activePeriods: 2 },
  { date: '2027-01-15', activePeriods: 3 },
] as const;
const AMOUNTS = [1, 9999, 10000, 15000, 30000, 30001, 45000, 60000, 90000, 100000];
/** 入帳日：有早於、等於、晚於各個終止日的。 */
const VALUE_DATES = ['2026-11-01', '2026-11-08', '2026-11-20', '2026-11-25', '2026-12-05', '2026-12-20'];

describe('取消應收期別與入帳的先後不影響帳（#1721）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let org: LedgerTestOrg;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
  });
  afterAll(() => testDb.close());

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);

  /** 在一件新案件上，把取消放在第 cancelAt 筆入帳之前（等於筆數時是全部入帳之後）。 */
  async function play(amounts: readonly number[], valueDates: readonly string[], terminationDate: string, cancelAt: number): Promise<LedgerFacts> {
    const caseId = await inOrg(async (tx) => {
      const id = await seedLedgerCase(tx, org.orgId);
      await moveToSettling(tx, id, terminationDate);
      return id;
    });
    const cancel = async () => {
      const result = await inOrg((tx) => terminateCasePeriods(tx, caseId, terminationDate));
      if (!result.ok) throw new Error(`取消應收期別失敗：${result.reason}`);
    };
    for (let i = 0; i <= amounts.length; i += 1) {
      if (i === cancelAt) await cancel();
      if (i === amounts.length) break;
      const received = await inOrg((tx) =>
        confirmReceipt(tx, {
          source: 'manual',
          externalId: newUlid(),
          caseId,
          purpose: 'rent',
          amount: amounts[i],
          valueDate: valueDates[i],
          paymentAccountId: org.accountId,
          recordedByPartyId: org.partyId,
          onBehalf: false,
        }),
      );
      if (!received.ok) throw new Error(`入帳失敗：${received.failure.code}`);
    }
    return inOrg((tx) => ledgerFacts(tx, caseId));
  }

  it.each(Array.from({ length: NUM_SEEDS }, (_, i) => i + 1))('種子 %i：取消放在每一個位置，帳都相同，而且等於手算', async (seed) => {
    const rng = makeRng(seed);
    const termination = rng.pick(TERMINATIONS);
    const amounts = Array.from({ length: rng.int(1, 4) }, () => rng.pick(AMOUNTS));
    const valueDates = amounts.map(() => rng.pick(VALUE_DATES));
    const total = amounts.reduce((sum, a) => sum + a, 0);
    const income = Math.min(total, termination.activePeriods * 30000);
    const expectedBalances: Record<string, number> = { 'asset.bank': total, 'income.rent': income, 'liability.prepaid_rent': total - income };
    // 餘額是 0 的科目可能出現（先入帳再取消時，租金收入先貸後借），也可能不出現：比對前拿掉
    const nonZero = (balances: Record<string, number>) => Object.fromEntries(Object.entries(balances).filter(([, v]) => v !== 0));

    const results: LedgerFacts[] = [];
    for (let cancelAt = 0; cancelAt <= amounts.length; cancelAt += 1) results.push(await play(amounts, valueDates, termination.date, cancelAt));

    const label = `金額 ${amounts.join('、')}，入帳日 ${valueDates.join('、')}，終止日 ${termination.date}`;
    for (const [position, facts] of results.entries()) {
      expect(nonZero(facts.balances), `${label}，取消在第 ${position} 筆之前`).toEqual(nonZero(expectedBalances));
      expect(facts.activeAllocations, `${label}，取消在第 ${position} 筆之前`).toEqual(results[0].activeAllocations);
      expect(facts.periods, `${label}，取消在第 ${position} 筆之前`).toEqual(results[0].periods);
      expect(facts.byDate, `${label}，取消在第 ${position} 筆之前`).toEqual(results[0].byDate);
      expect(facts.activeAllocations.reduce((sum, [, amount]) => sum + amount, 0), label).toBe(income);
    }
  });

  it('做完上面全部的案件之後：已取消的期別上沒有有效配置，也沒有一期超配', async () => {
    const onCancelled = await inOrg((tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM org.receipt_allocations a JOIN org.receivable_periods p ON p.org_id = a.org_id AND p.id = a.period_id
          WHERE a.active AND p.state = 'cancelled'`,
      ),
    );
    const overAllocated = await inOrg((tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (
           SELECT p.id FROM org.receivable_periods p JOIN org.receipt_allocations a ON a.org_id = p.org_id AND a.period_id = p.id AND a.active
            GROUP BY p.id, p.amount HAVING sum(a.amount) > p.amount) over`,
      ),
    );
    const allocations = await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.receipt_allocations`));
    // 控制組：上面真的寫了配置，下面兩個 0 才有意義
    expect(allocations.rows[0].n).toBeGreaterThan(20);
    expect({ onCancelled: onCancelled.rows[0].n, overAllocated: overAllocated.rows[0].n }).toEqual({ onCancelled: 0, overAllocated: 0 });
  });
});
