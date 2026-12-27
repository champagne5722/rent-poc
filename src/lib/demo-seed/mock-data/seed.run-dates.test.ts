import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { CaseRec, LeaseCase, ManagementCase, SubleaseCase } from './cases';
import type { CaseCode } from './codes';
import { addDays, type SpecDate } from './dates';
import { buildOps, runOps } from './seed/chronicle';
import type { SeedCtx } from './seed/ctx';
import { runMoveIn, startedRentRecs } from './seed/move-in';
import { createSeedCtx, runMockSeedWith, taipeiDate } from './seed/run';

// 示範種子在不同的執行日各跑一次（#1205）。示範資料的日期依執行日平移，資料庫的應收期別照日曆月切，
// 所以只在今天執行會漏掉期別對不上的錯。
// 執行日不得早於真實的今天超過 160 天：種子的執業證書效期到執行日加 160 天，權限檢查用真實的今天比對，太早的執行日業者端的寫入會全部被擋。
// 所以執行日從今天往回找，不寫死。每個執行日驗：到期未付的只有 L-05e 最後一期、押金與租金的收款帳戶持有人、度數與時間。

type Rent = LeaseCase | SubleaseCase;

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 120_000);
afterAll(() => kit.close());

const TODAY = taipeiDate(new Date());

/** 從今天往回找最近一個符合條件的日期。 */
function latest(match: (day: SpecDate) => boolean): SpecDate {
  let day = TODAY;
  while (!match(day)) day = addDays(day, -1);
  return day;
}
const dayOfMonth = (day: SpecDate) => Number(day.slice(8));
/** 付款日是每月 5 日：執行日當天或之前最近的 5 日。 */
const lastDueOf = (day: SpecDate): string => (dayOfMonth(day) >= 5 ? `${day.slice(0, 7)}-05` : `${addDays(`${day.slice(0, 7)}-01` as SpecDate, -1).slice(0, 7)}-05`);

describe.each([
  { day: latest((d) => dayOfMonth(d) === 1), what: '月初' },
  { day: latest((d) => dayOfMonth(addDays(d, 1)) === 1), what: '月底' },
  { day: latest((d) => dayOfMonth(d) === 5), what: '付款日當天' },
  // 規格的退租日在執行日前 17 天，所以 20 日執行時租期結束在 3 日，早於當月付款日
  { day: latest((d) => dayOfMonth(d) === 20), what: '租期結束日早於當月付款日' },
])('執行日 $day（$what）', ({ day }) => {
  const lastDue = lastDueOf(day);
  let ctx: SeedCtx;
  let storeRoot: string;

  beforeAll(async () => {
    await kit.reset();
    storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-run-dates-'));
    ctx = createSeedCtx({ now: new Date(`${day}T18:00:00+08:00`), store: createLocalFileStore(storeRoot) });
    await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
  }, 300_000);
  afterAll(() => fs.rmSync(storeRoot, { recursive: true, force: true }));

  const rents = () => (ctx.data.cases as readonly CaseRec[]).filter((c): c is Rent => (c.kind === 'lease' || c.kind === 'sublease') && ['active', 'move_out', 'settling', 'closed'].includes(c.state));
  const query = async <T extends Record<string, unknown>>(rec: CaseRec, sql: string): Promise<T[]> => {
    // 委託結束後由屋主接手的案件，業者讀不到（#1594）
    const org = ctx.orgs.get((rec.kind === 'lease' && rec.handledBy) || rec.host)!;
    const caseId = ctx.cases.get(rec.code as CaseCode)!;
    return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId, record: { kind: 'case', id: caseId } }, async (tx) => (await tx.query<T>(sql, [caseId])).rows);
  };

  it('到期未付的期別只有 L-05e 的一期，是它最後一個已到期的期別；還沒到期的期別都沒有入帳', async () => {
    const unpaid: { code: string; due: string; paid: number }[] = [];
    for (const rec of rents()) {
      const periods = await query<{ due: string; amount: string; paid: string }>(
        rec,
        `SELECT to_char(p.due_date, 'YYYY-MM-DD') AS due, p.amount::text AS amount,
                coalesce((SELECT sum(a.amount) FROM org.receipt_allocations a WHERE a.period_id = p.id AND a.active), 0)::text AS paid
           FROM org.receivable_periods p WHERE p.case_id = $1 AND p.state = 'active' ORDER BY p.period_start`,
      );
      expect(periods.length, rec.code).toBeGreaterThan(0);
      for (const p of periods) {
        if (p.due <= day && p.paid !== p.amount) unpaid.push({ code: rec.code, due: p.due, paid: Number(p.paid) });
        if (p.due > day) expect(Number(p.paid), `${rec.code} ${p.due}`).toBe(0);
      }
    }
    expect(unpaid).toEqual([{ code: 'L-05e', due: lastDue, paid: 0 }]);
  });

  it('每筆租金入帳剛好配滿一個期別，入帳日在租期開始之後、執行日以前', async () => {
    for (const rec of rents()) {
      const rows = await query<{ amount: string; on: string; allocated: string; periods: number }>(
        rec,
        `SELECT c.amount::text AS amount, to_char(c.value_date, 'YYYY-MM-DD') AS on, coalesce(sum(a.amount), 0)::text AS allocated, count(a.id)::int AS periods
           FROM org.receipt_confirmations c LEFT JOIN org.receipt_allocations a ON a.source_id = c.id
          WHERE c.case_id = $1 AND c.purpose = 'rent' GROUP BY c.id`,
      );
      expect(rows.length, rec.code).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r, rec.code).toMatchObject({ allocated: r.amount, periods: 1 });
        expect(r.on >= rec.termStart! && r.on <= day, `${rec.code} ${r.on}`).toBe(true);
      }
    }
  });

  it('代管的押金收進出租人（屋主）的帳戶，代管的租金收進代管業者的帳戶；自管與轉租收進出租人的帳戶', async () => {
    for (const rec of rents()) {
      const rows = await query<{ purpose: string; kind: string; name: string; party: string; is_lessor: boolean }>(
        rec,
        `SELECT DISTINCT c.purpose, a.holder_kind AS kind, a.holder_name AS name, a.holder_party_id AS party,
                EXISTS (SELECT 1 FROM org.case_members m WHERE m.case_id = c.case_id AND m.relation = 'lessor' AND m.party_id = a.holder_party_id) AS is_lessor
           FROM org.receipt_confirmations c JOIN org.payment_accounts a ON a.id = c.payment_account_id
          WHERE c.case_id = $1 ORDER BY c.purpose`,
      );
      const hostName = ctx.data.organizations.find((o) => o.code === rec.host)!.name;
      const hostParty = ctx.orgs.get(rec.host)!.admin.partyId;
      const managed = rec.kind === 'lease' && rec.operatingMode === 'managed';
      const rent = rows.filter((r) => r.purpose === 'rent');
      const deposit = rows.filter((r) => r.purpose === 'security_deposit');
      expect([rent.length, deposit.length], rec.code).toEqual([1, 1]);
      if (managed) {
        const mandate = (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === rec.links.find((l) => l.kind === 'managed_under')!.prerequisite) as ManagementCase;
        const ownerName = ctx.data.parties.find((p) => p.code === mandate.owners[0])!.name;
        expect(deposit[0], rec.code).toMatchObject({ kind: 'lessor', name: ownerName, is_lessor: true });
        expect(deposit[0].party, rec.code).not.toBe(hostParty);
        expect(rent[0], rec.code).toMatchObject({ kind: 'manager', name: hostName, party: hostParty });
      } else {
        for (const r of [rent[0], deposit[0]]) expect(r, rec.code).toMatchObject({ kind: 'lessor', name: hostName, party: hostParty });
      }
    }
  });

  it('入住點交的建立時間：點交日上午 9 點，合約晚於這個時間完成時是完成後一小時', async () => {
    for (const rec of rents()) {
      const [row] = await query<{ created: Date; completed: Date }>(
        rec,
        `SELECT r.created_at AS created, (SELECT max(e.occurred_at) FROM org.case_events e WHERE e.case_id = r.case_id AND e.type = 'contract_completed') AS completed
           FROM org.inspection_records r WHERE r.case_id = $1 AND r.kind = 'move_in'`,
      );
      expect(row.completed, rec.code).toBeInstanceOf(Date);
      const morning = Date.parse(`${rec.moveIn?.on ?? rec.termStart}T09:00:00+08:00`);
      expect(row.created.toISOString(), rec.code).toBe(new Date(Math.max(morning, row.completed.getTime() + 3_600_000)).toISOString());
    }
  });

  it('度數：同一件案件入住小於退租；同一個租賃單位的下一件入住不小於上一件退租', async () => {
    const readings = new Map<string, { electricity: number; gas: number }>();
    for (const rec of rents()) {
      for (const r of await query<{ kind: string; e: string; g: string }>(rec, `SELECT kind, electricity_reading::text AS e, gas_reading::text AS g FROM org.inspection_records WHERE case_id = $1`)) {
        readings.set(`${rec.code} ${r.kind}`, { electricity: Number(r.e), gas: Number(r.g) });
      }
    }
    const pairs = [
      ...['L-06a', 'L-06d', 'S-06a', 'S-06b'].map((code) => [`${code} move_in`, `${code} move_out`]),
      ['L-06a move_out', 'L-05a move_in'],
      ['S-06a move_out', 'S-05 move_in'],
    ];
    for (const [before, after] of pairs) {
      const [a, b] = [readings.get(before)!, readings.get(after)!];
      expect(a.electricity, `${before} 到 ${after} 電表`).toBeLessThan(b.electricity);
      expect(a.gas, `${before} 到 ${after} 瓦斯`).toBeLessThan(b.gas);
    }
  });
});

describe('案件已經過了生效中、卻沒有入住點交', () => {
  it('和正式函式一樣只在生效中能建：記成做不到，不寫稽核', async () => {
    await kit.reset();
    const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-no-move-in-'));
    try {
      const ctx = createSeedCtx({ now: new Date(), store: createLocalFileStore(storeRoot) });
      const rec = startedRentRecs(ctx.data.cases as readonly CaseRec[]).find((c) => c.code === 'L-06d')!;
      const audits = () => {
        const org = ctx.orgs.get(rec.host)!;
        return withTx({ kind: 'org', orgId: org.orgId }, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM audit.events')).rows[0].n);
      };
      await kit.asSeed(async () => {
        await runMockSeedWith(ctx, { upTo: 'movables' });
        await runOps(buildOps(ctx).filter((op) => op.label !== '入住點交 L-06d'));
      });
      const before = await audits();
      ctx.steps = [];
      await kit.asSeed(() => runMoveIn(ctx, rec));
      expect(ctx.steps).toEqual([{ step: '入住點交：L-06d', result: 'blocked', reason: '案件在「settling」，已經過了生效中，不能再建立入住點交' }]);
      expect(await audits()).toBe(before);
    } finally {
      fs.rmSync(storeRoot, { recursive: true, force: true });
    }
  }, 120_000);
});
