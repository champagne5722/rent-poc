import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateCasePeriods } from '../case-ledger';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, moveToSettling, seedLedgerCase, seedLedgerOrg, type LedgerFacts, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { recordSettlement } from './record';

// #1721（主控退回指示 6）：凡是「先做 A 再做 B」和「先 B 再 A」帳可能不同的組合，全部排出來跑。
//
// 一件提前終止、已進到結算中的案件上，使用者能做的五個會動到帳的動作：
//   R  登錄租金 9 萬（三期全付）      r  登錄租金 2 萬（第一期的一部分）
//   D  登錄押金 6 萬                  K  取消應收期別                    S  記錄系統外結算（有填未結原因）
// 五個動作的 120 種排列每一種都在一件新案件上照順序做。被擋下的動作在排列做完之後照原順序再送，直到沒有新的成立
// （使用者看到「請先取消應收期別」之後照做再回來結算，就是這個樣子）。
//
// 要成立的性質：
// 1. 最後成立的動作相同，帳就相同（科目餘額、有效配置、期別狀態、案件狀態），不論順序。
// 2. 動作最後沒有成立只有一個原因：它排在「結算成立」之後。結案是終點，之後的入帳一律被擋下（wrong_state），這是設計。
//    哪些排列會這樣可以事先算出來：K 排在 S 之前時，S 在自己的位置成立，排在它後面的入帳就不成立。
// 3. 取消與結算最後一定成立：結算先到會被擋下（periods_pending_cancellation），取消之後再送就成立。
// 期別：2026-11、2026-12、2027-01 各 30000，押金約定 60000，終止日 2026-11-20。

type Action = 'R' | 'r' | 'D' | 'K' | 'S';
const ACTIONS: readonly Action[] = ['R', 'r', 'D', 'K', 'S'];
const TERMINATION = '2026-11-20';

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

/** 手算：這個排列裡哪些動作最後會成立。 */
function expectedDone(order: readonly Action[]): Action[] {
  const k = order.indexOf('K');
  const s = order.indexOf('S');
  // 結算排在取消之前：它被擋下，等全部做完才重送，所以每一筆入帳都在它之前成立
  if (s < k) return [...ACTIONS];
  // 取消在前：結算在自己的位置成立，排在它後面的入帳不成立
  return ACTIONS.filter((a) => a === 'K' || a === 'S' || order.indexOf(a) < s);
}

/** 手算：成立的動作決定的帳。租金先配第一期（生效的只有它），其餘是預收。 */
function expectedFacts(done: readonly Action[]): LedgerFacts & { state: string } {
  const rent = (done.includes('R') ? 90000 : 0) + (done.includes('r') ? 20000 : 0);
  const deposit = done.includes('D') ? 60000 : 0;
  const income = Math.min(rent, 30000);
  const balances: Record<string, number> = {};
  if (rent + deposit > 0) balances['asset.bank'] = rent + deposit;
  if (income > 0) balances['income.rent'] = income;
  if (rent - income > 0) balances['liability.prepaid_rent'] = rent - income;
  if (deposit > 0) balances['liability.deposit'] = deposit;
  return {
    balances,
    activeAllocations: income > 0 ? [['2026-11', income]] : [],
    periods: [
      ['2026-11', 'active'],
      ['2026-12', 'cancelled'],
      ['2027-01', 'cancelled'],
    ],
    state: 'closed',
  };
}

/** 比對用：科目依名稱排序，餘額是 0 的科目拿掉（先入帳再取消時，科目會留著 0）。 */
function canonical(facts: LedgerFacts & { state: string }): string {
  const balances = Object.entries(facts.balances).filter(([, amount]) => amount !== 0).sort(([x], [y]) => (x < y ? -1 : 1));
  return JSON.stringify({ ...facts, balances });
}

describe('五個動作的每一種先後：最後成立的動作相同，帳就相同（#1721）', () => {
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

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId, partyId: org.partyId }, fn);
  const receipt = (caseId: string, purpose: 'rent' | 'security_deposit', amount: number) =>
    inOrg((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose, amount, valueDate: '2026-11-08', paymentAccountId: org.accountId, recordedByPartyId: org.partyId, onBehalf: false }),
    ).then((r) => (r.ok ? 'ok' : r.failure.code));
  /** 做一個動作，回 'ok' 或被擋下的原因。 */
  const perform: Record<Action, (caseId: string) => Promise<string>> = {
    R: (caseId) => receipt(caseId, 'rent', 90000),
    r: (caseId) => receipt(caseId, 'rent', 20000),
    D: (caseId) => receipt(caseId, 'security_deposit', 60000),
    K: (caseId) => inOrg((tx) => terminateCasePeriods(tx, caseId, TERMINATION)).then((result) => (result.ok ? 'ok' : result.reason)),
    S: (caseId) =>
      inOrg((tx) =>
        recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', unsettledReason: '押金在系統外返還', evidence: null, actorPartyId: org.partyId, path: 'host_org' }),
      ).then((result) => (result.ok ? 'ok' : result.failure.reason)),
  };

  interface Run {
    order: Action[];
    done: Action[];
    /** 沒有成立的動作最後一次被擋下的原因。 */
    refused: Partial<Record<Action, string>>;
    /** 每個動作第一次送出的結果。 */
    first: Record<Action, string>;
    facts: LedgerFacts & { state: string };
  }

  async function play(order: Action[]): Promise<Run> {
    const caseId = await inOrg(async (tx) => {
      const id = await seedLedgerCase(tx, org.orgId);
      await moveToSettling(tx, id, TERMINATION);
      return id;
    });
    const done = new Set<Action>();
    const refused: Partial<Record<Action, string>> = {};
    const first = {} as Record<Action, string>;
    let progressed = true;
    for (let round = 0; progressed; round += 1) {
      progressed = false;
      for (const action of order) {
        if (done.has(action)) continue;
        const outcome = await perform[action](caseId);
        if (round === 0) first[action] = outcome;
        if (outcome === 'ok') {
          done.add(action);
          delete refused[action];
          progressed = true;
        } else {
          refused[action] = outcome;
        }
      }
    }
    const state = (await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))).rows[0].state;
    return { order, done: ACTIONS.filter((a) => done.has(a)), refused, first, facts: { ...(await inOrg((tx) => ledgerFacts(tx, caseId))), state } };
  }

  const runs: Run[] = [];
  beforeAll(async () => {
    for (const order of permutations(ACTIONS)) runs.push(await play(order));
  }, 600_000);

  it('控制組：120 種排列都跑了', () => {
    expect(runs).toHaveLength(120);
  });

  it('每一種排列：成立的動作和手算相同，帳也和手算相同', () => {
    const wrong = runs.filter((run) => JSON.stringify(run.done) !== JSON.stringify(expectedDone(run.order)) || canonical(run.facts) !== canonical(expectedFacts(run.done)));
    expect(wrong.map((run) => ({ order: run.order.join(''), done: run.done.join(''), facts: run.facts }))).toEqual([]);
  });

  it('最後成立的動作相同的排列，帳完全相同', () => {
    const groups = new Map<string, Set<string>>();
    for (const run of runs) {
      const key = run.done.join('');
      groups.set(key, (groups.get(key) ?? new Set()).add(canonical(run.facts)));
    }
    expect([...groups.entries()].filter(([, facts]) => facts.size !== 1).map(([key]) => key)).toEqual([]);
    // 五個都成立的排列有一半（結算排在取消之前的 60 種），加上取消在前、而入帳都排在結算之前的那些
    expect(groups.has('RrDKS')).toBe(true);
  });

  it('取消與結算最後一定成立；結算排在取消之前時第一次被擋下，原因是還有沒取消的期別', () => {
    expect(runs.filter((run) => !run.done.includes('K') || !run.done.includes('S')).map((run) => run.order.join(''))).toEqual([]);
    for (const run of runs) {
      const settledFirst = run.order.indexOf('S') < run.order.indexOf('K');
      expect(run.first.S, run.order.join('')).toBe(settledFirst ? 'periods_pending_cancellation' : 'ok');
      expect(run.first.K, run.order.join('')).toBe('ok');
    }
  });

  it('沒有成立的動作只有一種：排在結算成立之後的入帳，原因都是 wrong_state', () => {
    for (const run of runs) {
      expect(Object.values(run.refused).every((reason) => reason === 'wrong_state'), run.order.join('')).toBe(true);
      expect(Object.keys(run.refused).every((action) => action === 'R' || action === 'r' || action === 'D'), run.order.join('')).toBe(true);
    }
  });
});
