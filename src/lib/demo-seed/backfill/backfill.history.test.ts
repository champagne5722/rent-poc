import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyChain } from '../../audit';
import { abandonCase } from '../../case-store';
import { getContract, saveDraft } from '../../contracts';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { createInspection } from '../../inspection-records';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { OrgTx } from '../../pg/with-tx';
import { createDottedSignProvider, type DottedSignRequest } from '../../signing-module/dottedsign-adapter';
import type { CaseCode } from '../mock-data/codes';
import { addDays, type SpecDate } from '../mock-data/dates';
import type { CaseRec } from '../mock-data/cases';
import { advanceContract, planOf } from '../mock-data/seed/case-flow';
import { leasePatch } from '../mock-data/seed/contract-fields';
import type { SeedCtx } from '../mock-data/seed/ctx';
import { seedSigning } from '../mock-data/seed/signing';
import { taipeiDate } from '../mock-data/seed/run';
import { buildOldDemo } from './old-demo-kit';
import { renderBackfillReport, runDemoBackfill, type BackfillReport } from './run';

// 示範案件的補資料（#1214）：示範站由 #1205、#1206、#1207 之前的種子在較早的日期建好，補資料在之後的日期執行。
// 簽署中的文件在建置時就是點點簽任務（和現在的示範站相同），所以補資料改到的既有列只有這張票要動的。

const DAY = 86_400_000;
const NOW = new Date();
const BUILT = new Date(NOW.getTime() - 9 * DAY);

let taskNo = 5000;
const fakeRequest: DottedSignRequest = async (requestPath, init) => {
  if (requestPath === '/v1/sign_tasks' && init?.method === 'POST') return { data: { task_id: (taskNo += 1) } };
  throw new Error(`假的點點簽不認得：${requestPath}`);
};
const signingProvider = createDottedSignProvider({ request: fakeRequest, clientSecret: 'test-secret' });

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
beforeAll(async () => {
  kit = await setupRouteDb();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-backfill-history-'));
  store = createLocalFileStore(storeRoot);
}, 120_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const mandates = { terminations: 1, repairs: 1 };
const backfill = (now: Date) => kit.asSeed(() => runDemoBackfill({ now, store, signingProvider, acceptanceMandates: mandates }));

async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

/** 每張 org 表、稽核鏈與申請的每一列，值是整列的內容。 */
async function rowsOf(): Promise<Map<string, string>> {
  return kit.asOwner(async (db) => {
    const out = new Map<string, string>();
    const tables = (await db.query<{ t: string }>(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'org' AND c.relkind = 'r' ORDER BY 1`)).rows;
    for (const org of (await db.query<{ id: string }>('SELECT id FROM control.orgs')).rows) {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [org.id]);
      for (const { t } of tables) {
        for (const r of (await db.query<{ row: string }>(`SELECT to_jsonb(x)::text AS row FROM org.${t} x`)).rows) {
          const row = JSON.parse(r.row) as Record<string, unknown>;
          out.set(`${t}:${String(row.id ?? r.row)}`, r.row);
        }
      }
    }
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return out;
  });
}

const auditCounts = async (ctx: SeedCtx) => {
  const out: Record<string, number> = {};
  for (const [code, org] of ctx.orgs) out[code] = await withTx({ kind: 'org', orgId: org.orgId }, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM audit.events')).rows[0].n);
  return out;
};

const inHost = <T>(ctx: SeedCtx, code: CaseCode, fn: (tx: OrgTx, caseId: string) => Promise<T>): Promise<T> => {
  const org = ctx.orgs.get(ctx.data.cases.find((c) => c.code === code)!.host)!;
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, (tx) => fn(tx, ctx.cases.get(code)!));
};
const one = <T extends Record<string, unknown>>(ctx: SeedCtx, code: CaseCode, sql: string) => inHost(ctx, code, async (tx, id) => (await tx.query<T>(sql, [id])).rows[0]);
const all = <T extends Record<string, unknown>>(ctx: SeedCtx, code: CaseCode, sql: string) => inHost(ctx, code, async (tx, id) => (await tx.query<T>(sql, [id])).rows);

const stateOf = async (ctx: SeedCtx, code: CaseCode) => (await one<{ state: string }>(ctx, code, 'SELECT state FROM org.cases WHERE id = $1')).state;
const MOVE_IN = `SELECT state, to_char(inspected_on, 'YYYY-MM-DD') AS on FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_in'`;
const RECEIPTS = `SELECT purpose, count(*)::int AS n FROM org.receipt_confirmations WHERE case_id = $1 GROUP BY purpose ORDER BY purpose`;
const DUE_UNPAID = `SELECT to_char(p.due_date, 'YYYY-MM-DD') AS due FROM org.receivable_periods p
   WHERE p.case_id = $1 AND p.state = 'active' AND p.due_date <= $D
     AND p.amount > coalesce((SELECT sum(a.amount) FROM org.receipt_allocations a WHERE a.period_id = p.id AND a.active), 0) ORDER BY 1`;

describe('示範案件：建置日之後的另一天補資料', () => {
  let old: SeedCtx;
  let before: Map<string, string>;
  let after: Map<string, string>;
  let first: BackfillReport;

  beforeAll(async () => {
    await kit.reset();
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      before = await rowsOf();
      first = await backfill(NOW);
      after = await rowsOf();
    });
  }, 600_000);

  const caseRec = (code: CaseCode) => old.data.cases.find((c) => c.code === code)! as { termStart?: SpecDate };

  it('仲介成交的 L-05c、L-05d 走完說明書到生效', async () => {
    for (const code of ['L-05c', 'L-05d'] as const) {
      expect(await stateOf(old, code), code).toBe('active');
      const doc = await one<{ status: string; at: Date }>(old, code, `SELECT status, completed_at AS at FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure'`);
      const done = await one<{ at: Date }>(old, code, `SELECT max(occurred_at) AS at FROM org.case_events WHERE case_id = $1 AND type = 'contract_completed'`);
      expect(doc.status, code).toBe('completed');
      expect(doc.at.getTime(), code).toBeLessThan(done.at.getTime());
    }
  });

  it('生效中的案件有承租人已確認的入住點交，點交日是示範站上既有租期的開始日', async () => {
    for (const code of ['L-05a', 'L-05c', 'L-05d', 'L-05e', 'S-05'] as const) {
      const term = await one<{ start: string }>(old, code, `SELECT to_char(term_start, 'YYYY-MM-DD') AS start FROM org.cases WHERE id = $1`);
      expect(term.start, code).toBe(caseRec(code).termStart);
      expect(await all(old, code, MOVE_IN), code).toEqual([{ state: 'confirmed', on: term.start }]);
    }
  });

  it('押金與到建置日為止到期的租金都入帳，只有 L-05e 最後一個到期的期別未付', async () => {
    const built = taipeiDate(BUILT);
    for (const code of ['L-05a', 'L-05c', 'L-05d', 'L-05e', 'L-06d', 'L-06e', 'S-05'] as const) {
      const receipts = await all<{ purpose: string; n: number }>(old, code, RECEIPTS);
      expect(receipts.find((r) => r.purpose === 'security_deposit')?.n, code).toBe(1);
      const unpaid = await all<{ due: string }>(old, code, DUE_UNPAID.replace('$D', `'${built}'`));
      expect(unpaid.length, code).toBe(code === 'L-05e' ? 1 : 0);
    }
  });

  it('承租人回報的修繕、待核對的同意書、代辦申請與 M-01、組織 E 的合夥人都補上', async () => {
    const repairs = `SELECT record_kind AS kind, state FROM org.repair_records WHERE case_id = $1 ORDER BY reported_on, record_kind DESC`;
    expect(await all(old, 'L-05e', repairs)).toEqual([{ kind: 'repair', state: 'completed' }, { kind: 'repair', state: 'reported' }]);
    expect((await all<{ kind: string }>(old, 'L-05c', repairs)).map((r) => r.kind)).toEqual(['repair', 'forwarded_to_owner']);
    expect((await one<{ n: number }>(old, 'L-02', `SELECT count(*)::int AS n FROM org.co_owner_consents x JOIN org.contracts k ON k.id = x.contract_id WHERE k.case_id = $1`)).n).toBe(1);
    const e = old.orgs.get('E')!;
    await withTx({ kind: 'org', orgId: e.orgId, partyId: e.admin.partyId }, async (tx) => {
      const { rows: drafts } = await tx.query<{ created_at: Date }>(`SELECT created_at FROM org.cases WHERE case_kind = 'management' AND state = 'draft'`);
      expect(drafts.map((d) => taipeiDate(d.created_at))).toEqual([(old.data.cases.find((c) => c.code === 'M-01')!).createdOn]);
    });
    expect(first.seeded).toMatchObject({ 代辦申請: 2, 案件: 1, 修繕紀錄: 3, 共有人同意書: 1, 所有權人: 2, 入住點交: 5, 合約簽署: 2 });
  });

  it('RQ-07 還在等屋主確認，連結還沒過期：送出日以補資料的日期算', async () => {
    const { listProxyRequests } = await import('../../proxy-requests/repository');
    const e = old.orgs.get('E')!;
    const open = (await withTx({ kind: 'org', orgId: e.orgId, partyId: e.admin.partyId }, (tx) => listProxyRequests(tx, NOW))).filter((r) => r.stage === 'awaiting_owner');
    expect(open.map((r) => taipeiDate(new Date(r.created_at)))).toEqual([addDays(taipeiDate(NOW), -2)]);
    expect(new Date(open[0].link_expires_at!).getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('既有的列一筆都沒刪；內容有變的只有 L-05c、L-05d 走到生效與 L-05c、L-05d 送簽後自動下架的刊登', () => {
    expect([...before.keys()].filter((k) => !after.has(k))).toEqual([]);
    const changed = [...before].filter(([k, row]) => after.get(k) !== row).map(([k]) => k);
    const caseIds = new Set([old.cases.get('L-05c')!, old.cases.get('L-05d')!]);
    const delisted = new Set([old.listings.get('LS-06')!, old.listings.get('LS-07')!]);
    const outside = changed.filter((k) => {
      const row = JSON.parse(before.get(k)!) as { id: string; case_id?: string };
      return !(caseIds.has(row.id) || caseIds.has(row.case_id ?? '') || delisted.has(row.id));
    });
    expect(outside).toEqual([]);
    expect([...new Set(changed.map((k) => k.split(':')[0]))].sort()).toEqual(expect.arrayContaining(['cases', 'contracts', 'listings']));
  });

  it('補不到的項目列出類別與件數，不算失敗', async () => {
    expect(first.failed).toBe(0);
    expect(first.skipped).toEqual({
      '仲介成交的租約（委託租賃已結束，經紀業者不能再補說明書）': 1,
      '入住點交（案件已過生效中）': 6,
      '入住點交（租約還沒生效）': 1,
      '入帳確認（案件已結案）': 4,
      '入帳確認（租約還沒生效）': 1,
      '修繕紀錄（租約還沒生效）': 1,
    });
    expect(await stateOf(old, 'L-05b')).toBe('draft');
  });

  it('輸出只有筆數與類別', () => {
    const text = renderBackfillReport(first);
    expect(text).not.toMatch(/@|[0-9A-HJKMNP-TV-Z]{26}|[A-Z]{1,2}-\d\d/);
    for (const o of old.data.organizations) expect(text).not.toContain(o.name);
    for (const p of [...old.data.parties, ...old.data.tenants]) expect(text).not.toContain(p.name);
  });

  it('稽核鏈驗證通過', async () => {
    for (const [code, org] of old.orgs) expect(await withTx({ kind: 'org', orgId: org.orgId }, (tx) => verifyChain(tx)), code).toMatchObject({ ok: true });
  });

  it('再隔一天執行第二次：沒有任何寫入，回報沒有要補的項目', async () => {
    const audits = await auditCounts(old);
    const second = await backfill(new Date(NOW.getTime() + DAY));
    expect(second.empty).toBe(true);
    expect(renderBackfillReport(second).split('\n')[0]).toBe('沒有要補的項目');
    expect(await rowsOf()).toEqual(after);
    expect(await auditCounts(old)).toEqual(audits);
  }, 120_000);
});

describe('使用者在示範站上改動過的示範案件', () => {
  let old: SeedCtx;
  let report: BackfillReport;
  const touched = ['L-05a', 'L-05c', 'L-05d', 'S-05'] as const;
  let before: Map<string, string>;
  let after: Map<string, string>;

  beforeAll(async () => {
    await kit.reset();
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      // 使用者的寫入用網站的身分，時間是當下
      await inHost(old, 'L-05a', async (tx, caseId) => {
        const done = await createInspection(tx, { caseId, kind: 'move_in', actorPartyId: old.orgs.get('OW-LIN')!.admin.partyId });
        expect(done.ok).toBe(true);
      });
      await inHost(old, 'L-05c', async (tx, caseId) => {
        expect((await abandonCase(tx, caseId, { actorPartyId: old.orgs.get('A')!.admin.partyId, reason: '不租了' })).ok).toBe(true);
      });
      await inHost(old, 'L-05d', async (tx, caseId) => {
        const id = (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1', [caseId])).rows[0].id;
        const contract = (await getContract(tx, id))!;
        await saveDraft(tx, id, { fields: { ...contract.fields, rent: 14000 } as typeof contract.fields, signature_fields: contract.signature_fields }, new Date(NOW.getTime() - 3_600_000));
      });
      // 使用者自己登錄了一筆報修
      const { createRepair } = await import('../../repairs');
      await inHost(old, 'S-05', async (tx, caseId) => {
        const done = await createRepair(tx, { caseId, actorPartyId: old.orgs.get('B')!.admin.partyId, onBehalf: false, report: { description: '門鎖卡住', location: '', annexRowNo: null, channel: 'phone', reportedOn: taipeiDate(NOW), reporterPartyId: null } });
        expect(done.ok).toBe(true);
      });
      before = await rowsOf();
      report = await backfill(NOW);
      after = await rowsOf();
    });
  }, 600_000);

  it('整件略過，那幾件案件沒有任何新增或改動', () => {
    const ids = new Set(touched.map((code) => old.cases.get(code)!));
    const of = (rows: Map<string, string>) => [...rows.values()].filter((row) => {
      const r = JSON.parse(row) as { id?: string; case_id?: string };
      return ids.has(r.id ?? '') || ids.has(r.case_id ?? '');
    }).sort();
    expect(of(after)).toEqual(of(before));
  });

  it('回報略過的件數與類別，不算失敗', () => {
    expect(report.failed).toBe(0);
    expect(report.skipped).toMatchObject({
      '入住點交（使用者已改動案件）': 4,
      '入帳確認（使用者已改動案件）': 4,
      '仲介成交的租約（使用者已改動案件）': 2,
      '修繕紀錄（使用者已改動案件）': 1,
    });
  });

  it('沒有改動過的案件照常補上', async () => {
    expect(await all(old, 'L-05e', MOVE_IN)).toMatchObject([{ state: 'confirmed' }]);
    expect(report.seeded).toMatchObject({ 入住點交: 1, 修繕紀錄: 2, 代辦申請: 2 });
  });
});

describe('上一次執行停在一半', () => {
  let old: SeedCtx;
  let failedRun: BackfillReport;
  let resumed: BackfillReport;
  let third: BackfillReport;

  beforeAll(async () => {
    await kit.reset();
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      // L-05c 停在租約已送簽、還沒有人簽
      const rec = (old.data.cases as readonly CaseRec[]).find((c) => c.code === 'L-05c')! as Extract<CaseRec, { kind: 'lease' }>;
      const drive = { ctx: old, rec, caseId: old.cases.get('L-05c')!, patch: (s: Parameters<typeof leasePatch>[2], id: string) => leasePatch(old, rec, s, id), target: 'completed' as const };
      await kit.asSeed(() => advanceContract(seedSigning(old, rec.host), drive, planOf(old, rec).sentAt));
      // 這一次寫第三個入帳證明檔時失敗
      let evidence = 0;
      const broken: FileStore = { ...store, write: async (key, bytes, meta) => {
        if (key.includes('receipt-evidence') && (evidence += 1) === 3) throw new Error('寫不進去');
        return store.write(key, bytes, meta);
      } };
      failedRun = await kit.asSeed(() => runDemoBackfill({ now: NOW, store: broken, signingProvider, acceptanceMandates: mandates }));
      resumed = await backfill(new Date(NOW.getTime() + DAY));
      third = await backfill(new Date(NOW.getTime() + 2 * DAY));
    });
  }, 600_000);

  it('失敗的項目記失敗，輸出不含例外訊息，其他項目照做', () => {
    expect(failedRun.failed).toBe(1);
    expect(renderBackfillReport(failedRun)).toContain('入帳確認（失敗：Error）：1');
    expect(renderBackfillReport(failedRun)).not.toContain('寫不進去');
    expect(failedRun.seeded).toMatchObject({ 入住點交: 5, 代辦申請: 2 });
  });

  it('送簽後停住的租約接著簽到生效，不改送沙盒', async () => {
    expect(await stateOf(old, 'L-05c')).toBe('active');
    expect(failedRun.rerouted.contract).toBe(0);
  });

  it('再執行一次只補缺的，不把自己補過的當成使用者的改動；第三次沒有任何寫入', () => {
    expect(resumed.failed).toBe(0);
    expect(Object.keys(resumed.seeded)).toEqual(['入帳確認']);
    expect(Object.keys(resumed.skipped).filter((k) => k.includes('使用者'))).toEqual([]);
    expect(third.empty).toBe(true);
  });
});
