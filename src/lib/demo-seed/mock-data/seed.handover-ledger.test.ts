import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyChain } from '../../audit';
import { parseObjectKey } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { CaseRec, LeaseCase, SubleaseCase } from './cases';
import type { CaseCode } from './codes';
import { createSeedCtx, runMockSeedWith } from './seed/run';
import type { SeedCtx, SeedStepResult } from './seed/ctx';

// 示範種子：生效中與已結案的租約補入住點交、入帳與結算（#1205）。種子只呼叫正式的寫入函式，
// 這裡驗：每件租賃與轉租案件有承租人已確認的入住點交、已付的期別有入帳紀錄與證明檔、押金收取有入帳紀錄、
// 已結案的案件有結算紀錄、重複執行不新增資料、每個組織的稽核鏈驗證通過。資料庫是 PGlite（app_rw，RLS 生效）。

const NOW = new Date();
/** 仲介成交的 L-05b、L-05c、L-05d 要先完成不動產說明書，屬 #1206：資料庫停在草稿，這裡不驗。 */
const BROKERED: readonly string[] = ['L-05b', 'L-05c', 'L-05d'];

let kit: RouteDb;
let storeRoot: string;
let ctx: SeedCtx;
let first: SeedStepResult[];
let second: SeedStepResult[];
let afterFirst: Record<string, number>;
let afterSecond: Record<string, number>;

type Rent = LeaseCase | SubleaseCase;
const rentCases = (): Rent[] =>
  (ctx.data.cases as readonly CaseRec[]).filter(
    (c): c is Rent => (c.kind === 'lease' || c.kind === 'sublease') && ['active', 'move_out', 'settling', 'closed'].includes(c.state) && c.termStart !== undefined && !BROKERED.includes(c.code),
  );

const orgIds = async () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs WHERE NOT is_platform ORDER BY name')).rows);

/** 每個組織每張相關表的筆數與稽核鏈筆數。 */
async function snapshot(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const org of await orgIds()) {
    await withTx({ kind: 'org', orgId: org.id }, async (tx) => {
      for (const table of ['inspection_records', 'inspection_confirmations', 'receipt_confirmations', 'receipt_allocations', 'ledger_journals', 'payment_accounts', 'case_settlements']) {
        out[`${org.name}/${table}`] = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.${table} WHERE org_id = current_setting('app.org_id', true)`)).rows[0].n);
      }
      // 稽核事件只數這張票的寫入：點交、入帳與收款帳戶的事件，與它們撥時鐘的紀錄。其他步驟（刊登、申請）重跑時的稽核另有紀錄，不在這裡比
      out[`${org.name}/audit`] = Number(
        (await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM audit.events
            WHERE action IN ('inspection.create', 'inspection.update', 'inspection.submit', 'inspection.confirm', 'inspection.confirm_on_site', 'inspection.complete', 'payment_account.register', 'ledger.entry', 'deposit.confirm')
               OR (action = 'demo_seed.write' AND (payload->>'kind' LIKE 'move_in.%' OR payload->>'kind' = 'receipt'))`,
        )).rows[0].n,
      );
    });
  }
  return out;
}

/** 案件所在組織的交易。 */
async function inCaseOrg<T>(rec: CaseRec, fn: (tx: Parameters<Parameters<typeof withTx>[1]>[0], caseId: string) => Promise<T>): Promise<T> {
  const org = ctx.orgs.get(rec.host)!;
  const caseId = ctx.cases.get(rec.code as CaseCode)!;
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, (tx) => fn(tx, caseId));
}

const taipeiDay = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-handover-ledger-'));
  ctx = createSeedCtx({ now: NOW, store: createLocalFileStore(storeRoot) });
  first = await kit.asSeed(() => runMockSeedWith(ctx));
  afterFirst = await snapshot();
  ctx.steps = [];
  second = await kit.asSeed(() => runMockSeedWith(ctx));
  afterSecond = await snapshot();
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('入住點交（#1205）', () => {
  it('生效中、退租中、結算中與已結案的租賃與轉租案件，每件有一份承租人已確認的入住點交', async () => {
    const recs = rentCases();
    expect(recs.map((r) => r.code).sort()).toEqual(['L-05a', 'L-05e', 'L-06a', 'L-06c', 'L-06d', 'L-06e', 'S-05', 'S-06a', 'S-06b']);
    for (const rec of recs) {
      const rows = await inCaseOrg(rec, async (tx, caseId) =>
        (await tx.query<{ state: string; confirmations: number; methods: string[] }>(
          `SELECT r.state, (SELECT count(*)::int FROM org.inspection_confirmations c WHERE c.record_id = r.id) AS confirmations,
                  (SELECT coalesce(array_agg(c.method), '{}') FROM org.inspection_confirmations c WHERE c.record_id = r.id) AS methods
             FROM org.inspection_records r WHERE r.case_id = $1 AND r.kind = 'move_in' AND r.org_id = current_setting('app.org_id', true)`,
          [caseId],
        )).rows,
      );
      expect(rows, rec.code).toHaveLength(1);
      expect(rows[0].state, rec.code).toBe('confirmed');
      expect(rows[0].confirmations, rec.code).toBeGreaterThanOrEqual(1);
      // 規格寫現場確認的（S-05）記成現場確認，其餘是承租人用點交確認連結確認
      const expected = rec.moveIn?.method === 'on_site' ? 'on_site' : 'link';
      expect(rows[0].methods, rec.code).toEqual([expected]);
    }
  });

  it('點交日與確認時間在租期開始時', async () => {
    const late: string[] = [];
    for (const rec of rentCases()) {
      const day = rec.moveIn?.on ?? rec.termStart!;
      const [row] = await inCaseOrg(rec, async (tx, caseId) =>
        (await tx.query<{ inspected_on: string; created_at: Date; confirmed_at: Date }>(
          `SELECT to_char(inspected_on, 'YYYY-MM-DD') AS inspected_on, created_at, confirmed_at FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_in' AND org_id = current_setting('app.org_id', true)`,
          [caseId],
        )).rows,
      );
      expect(row.inspected_on, rec.code).toBe(day);
      if (taipeiDay(row.created_at) !== day) late.push(rec.code);
      expect(taipeiDay(row.created_at) >= day, rec.code).toBe(true);
      expect(taipeiDay(row.confirmed_at), rec.code).toBe(taipeiDay(row.created_at));
    }
    // 案件要先生效才能做入住點交。這兩件的合約在租期開始之後才簽署完成（前提案件完成得晚，#1205 回報），點交日仍是租期開始日，建立與確認的時間跟著生效時間走
    expect(late).toEqual(['L-06d', 'S-05']);
  });

  it('仲介成交的 L-05b、L-05c、L-05d 還沒生效，入住點交列在做不到的項目（#1206 補齊後自動做）', () => {
    const steps = first.filter((s) => s.result === 'blocked' && s.step.startsWith('入住點交')).map((s) => s.step.replace(/^入住點交：/, '')).sort();
    expect(steps).toEqual([...BROKERED]);
    expect(first.filter((s) => s.step.startsWith('入住點交') && s.result === 'blocked').every((s) => (s.reason ?? '').length > 0)).toBe(true);
  });
});

describe('入帳（#1205）', () => {
  it('規格的已付期別各有一筆入帳，金額等於期別的應收金額，入帳日是規格的日期，附證明檔', async () => {
    const store = createLocalFileStore(storeRoot);
    const paidByCase = new Map<string, number>();
    for (const rec of rentCases()) {
      const specPaid = ctx.data.receivables.filter((r) => r.case === rec.code && r.status === 'paid').sort((a, b) => a.index - b.index);
      paidByCase.set(rec.code, specPaid.length);
      const rows = await inCaseOrg(rec, async (tx, caseId) =>
        (await tx.query<{ amount: string; value_date: string; evidence_key: string | null; allocated: string }>(
          `SELECT c.amount::text AS amount, to_char(c.value_date, 'YYYY-MM-DD') AS value_date, c.evidence_key,
                  (SELECT coalesce(sum(a.amount), 0)::text FROM org.receipt_allocations a WHERE a.source_id = c.id) AS allocated
             FROM org.receipt_confirmations c WHERE c.case_id = $1 AND c.purpose = 'rent' AND c.org_id = current_setting('app.org_id', true) ORDER BY c.value_date, c.id`,
          [caseId],
        )).rows,
      );
      expect(rows.map((r) => r.value_date), rec.code).toEqual(specPaid.map((r) => r.paidOn));
      for (const row of rows) {
        expect(row.evidence_key, rec.code).not.toBeNull();
        expect(await store.exists(parseObjectKey(row.evidence_key!)), rec.code).toBe(true);
        // 每筆都完整配到一個期別，沒有預收或零頭
        expect(row.allocated, rec.code).toBe(row.amount);
      }
    }
    expect(paidByCase.get('L-05e')).toBeGreaterThan(0);
  });

  it('L-05e 的 12 月期別維持未入帳，其餘期別已入帳', async () => {
    const rec = rentCases().find((r) => r.code === 'L-05e')!;
    const periods = await inCaseOrg(rec, async (tx, caseId) =>
      (await tx.query<{ period_key: string; paid: string }>(
        `SELECT p.period_key, coalesce((SELECT sum(a.amount) FROM org.receipt_allocations a WHERE a.period_id = p.id AND a.active), 0)::text AS paid
           FROM org.receivable_periods p WHERE p.case_id = $1 AND p.org_id = current_setting('app.org_id', true) ORDER BY p.period_start`,
        [caseId],
      )).rows,
    );
    const unpaid = ctx.data.receivables.filter((r) => r.case === 'L-05e' && r.status === 'unpaid');
    expect(unpaid).toHaveLength(1);
    const paidCount = ctx.data.receivables.filter((r) => r.case === 'L-05e' && r.status === 'paid').length;
    expect(periods.slice(0, paidCount).every((p) => Number(p.paid) > 0)).toBe(true);
    expect(Number(periods[paidCount].paid), JSON.stringify(periods)).toBe(0);
  });

  it('押金的收取有入帳紀錄：每件案件一筆，金額與入帳日照規格，附證明檔', async () => {
    for (const rec of rentCases()) {
      const spec = ctx.data.depositLedger.filter((d) => d.case === rec.code && d.kind === 'received');
      expect(spec, rec.code).toHaveLength(1);
      const rows = await inCaseOrg(rec, async (tx, caseId) =>
        (await tx.query<{ amount: string; value_date: string; evidence_key: string | null }>(
          `SELECT amount::text AS amount, to_char(value_date, 'YYYY-MM-DD') AS value_date, evidence_key FROM org.receipt_confirmations
            WHERE case_id = $1 AND purpose = 'security_deposit' AND org_id = current_setting('app.org_id', true)`,
          [caseId],
        )).rows,
      );
      expect(rows, rec.code).toEqual([{ amount: String(spec[0].amount), value_date: spec[0].on, evidence_key: expect.any(String) }]);
    }
  });
});

describe('結算（#1205）', () => {
  it('已結案的租賃與轉租（退租點交的路）有結算紀錄：L-06a、S-06a、S-06b', async () => {
    for (const code of ['L-06a', 'S-06a', 'S-06b']) {
      const rec = (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === code)!;
      const n = await inCaseOrg(rec, async (tx, caseId) => Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.case_settlements WHERE case_id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId])).rows[0].n));
      expect(n, code).toBe(1);
    }
  });

  it('L-06a 在案件詳情的三個區塊都有資料：入住點交、入帳、結算', async () => {
    const rec = (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === 'L-06a')!;
    const counts = await inCaseOrg(rec, async (tx, caseId) => {
      const n = async (table: string, where = '') => Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.${table} WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) ${where}`, [caseId])).rows[0].n);
      return { moveIn: await n('inspection_records', `AND kind = 'move_in'`), receipts: await n('receipt_confirmations'), settlements: await n('case_settlements') };
    });
    expect(counts.moveIn).toBe(1);
    expect(counts.receipts).toBeGreaterThanOrEqual(1);
    expect(counts.settlements).toBe(1);
  });
});

describe('缺口清單與重複執行（#1205）', () => {
  it('沒有寫入函式的帳務項目留在缺口清單：代收交付、押金扣抵與退還、簽署的結算單', () => {
    const ledger = first.find((s) => s.result === 'blocked' && s.step.startsWith('帳務'));
    expect(ledger?.step).toContain('代收交付');
    expect(ledger?.step).toContain('押金扣抵與退還');
    expect(ledger?.step).toContain('結算單');
    expect(ledger?.step ?? '').not.toContain('入帳確認');
    expect(ledger?.reason).toBeTruthy();
  });

  it('第二次執行不新增任何資料，也不寫稽核事件', () => {
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('做不到的項目兩次相同', () => {
    const blockedOf = (steps: SeedStepResult[]) => steps.filter((s) => s.result === 'blocked').map((s) => s.step);
    expect(blockedOf(second)).toEqual(blockedOf(first));
  });

  it('13 個以上的組織的稽核鏈驗證通過', async () => {
    const orgs = await orgIds();
    expect(orgs.length).toBeGreaterThanOrEqual(13);
    for (const org of orgs) {
      const report = await withTx({ kind: 'org', orgId: org.id }, (tx) => verifyChain(tx));
      expect(report, org.name).toMatchObject({ ok: true });
    }
  });
});
