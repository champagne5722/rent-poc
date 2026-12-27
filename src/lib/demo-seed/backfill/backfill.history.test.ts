import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appendAudit, verifyChain } from '../../audit';
import { assignBroker, brokerCandidates } from '../../brokering';
import { addRemitterId, cancelPeriodsAfterTermination, changeSocialHousing, setDefaultAccounts } from '../../case-ledger';
import { abandonCase, replaceTenantMemberEmail, withCaseHandlerTx } from '../../case-store';
import { dispatch } from '../../case-store/dispatch';
import { getContract, saveDraft, setReviewDelivery } from '../../contracts';
import { parseObjectKey, type FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { createInspection } from '../../inspection-records';
import { registerPaymentAccount } from '../../payment-accounts';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { OrgTx } from '../../pg/with-tx';
import { createDottedSignProvider, type DottedSignRequest } from '../../signing-module/dottedsign-adapter';
import type { CaseCode } from '../mock-data/codes';
import { addDays, type SpecDate } from '../mock-data/dates';
import type { CaseRec } from '../mock-data/cases';
import { advanceContract, planOf, type CasePlan } from '../mock-data/seed/case-flow';
import { leasePatch } from '../mock-data/seed/contract-fields';
import type { SeedCtx } from '../mock-data/seed/ctx';
import { seedSigning } from '../mock-data/seed/signing';
import { taipeiDate } from '../mock-data/seed/run';
import { issueConsentLink } from '../../sublease-consent-delivery/deliver';
import { getConsentDeliveryStatus } from '../../sublease-consent-delivery/reads';
import { factsOf } from './case-facts';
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
  // 額度查詢（#1445）：沙盒往回 24 小時沒有任務
  if (requestPath.startsWith('/v1/sign_tasks/list')) return { data: { total_pages: 1, current_page: 1, tasks: [] } };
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

/**
 * 示範站上專用 service account 的檔案權限（#1252，scripts/demo-backfill/setup-access.mjs）：能讀、能新增；
 * 覆寫與刪除（Cloud Storage 的覆寫也要刪除權限）只限送簽 PDF 的暫存區。
 */
const withBackfillAccess = (base: FileStore): FileStore => {
  const deletable = (key: string) => /^org\/[^/]+\/demo-seed-sent\//.test(key);
  const refuse = () => Object.assign(new Error('沒有 storage.objects.delete'), { code: 403 });
  return {
    ...base,
    write: async (key, bytes, meta) => {
      if (!deletable(key) && (await base.exists(key))) throw refuse();
      return base.write(key, bytes, meta);
    },
    delete: async (key) => {
      if (!deletable(key)) throw refuse();
      return base.delete(key);
    },
  };
};

const mandates = { terminations: 1, repairs: 1 };
const backfill = (now: Date) => kit.asSeed(() => runDemoBackfill({ now, store: withBackfillAccess(store), signingProvider, acceptanceMandates: mandates }));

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
      // 使用者只看過：讀取的稽核紀錄不算改動
      await inHost(old, 'L-05e', async (tx, id) => {
        for (const action of ['repair.export_prepare', 'repair.export_send', 'inspection_certificate.external_scan_read', 'sublease_owner_notice.evidence_read'] as const) await appendAudit(tx, { action, object: { type: 'case', id }, payload: {} });
      });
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
      // L-06c 的委託已終止，由屋主接手（#1594）：業者的組織補不到
      '示範案件（示範站上找不到，或已由屋主接手）': 1,
      '入住點交（案件已過生效中）': 5,
      '入住點交（租約還沒生效）': 1,
      '入帳確認（案件已結案）': 3,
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

/** 案件的每一列（含合約與子表），排序後比對。 */
const rowsOfCases = (rows: Map<string, string>, ids: ReadonlySet<string>) => [...rows.values()].filter((row) => {
  const r = JSON.parse(row) as { id?: string; case_id?: string };
  return ids.has(r.id ?? '') || ids.has(r.case_id ?? '');
}).sort();

describe('使用者的其他寫入也算改動過', () => {
  let old: SeedCtx;
  let report: BackfillReport;
  let before: Map<string, string>;
  let after: Map<string, string>;
  const TOUCHES: Record<string, { code: CaseCode; write: (tx: OrgTx, caseId: string) => Promise<unknown> }> = {
    '設定社宅旗標': { code: 'L-05e', write: async (tx, caseId) => expect((await changeSocialHousing(tx, { caseId, value: true, reason: '加入社會住宅', actorPartyId: null })).ok).toBe(true) },
    '設定預設收款帳戶': {
      code: 'L-05a',
      write: async (tx, caseId) => {
        const partyId = old.orgs.get('OW-LIN')!.admin.partyId;
        const account = await registerPaymentAccount(tx, { name: '我的帳戶', holderKind: 'lessor', holderName: '林小姐', holderPartyId: partyId, method: 'bank', bankCode: '812', accountLast4: '1234' }, null);
        if (!account.ok) throw new Error(account.error);
        expect((await setDefaultAccounts(tx, caseId, { rentAccountId: account.id })).ok).toBe(true);
      },
    },
    '取消應收期別': { code: 'S-05', write: async (tx, caseId) => expect((await cancelPeriodsAfterTermination(tx, caseId, taipeiDate(NOW))).length).toBeGreaterThan(0) },
    '登錄匯款識別': { code: 'L-06d', write: async (tx, caseId) => expect((await addRemitterId(tx, caseId, { kind: 'account_last5', value: '12345' })).ok).toBe(true) },
    '更新承租人的 email': { code: 'L-06e', write: async (tx, caseId) => {
      const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee'`, [caseId]);
      expect((await replaceTenantMemberEmail(tx, caseId, rows[0].id, { email: 'new.tenant@example.net' })).ok).toBe(true);
    } },
    '填契約交付日': {
      code: 'L-05d',
      write: async (tx, caseId) => {
        const id = (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1', [caseId])).rows[0].id;
        await setReviewDelivery(tx, id, addDays(taipeiDate(NOW), -1));
        await appendAudit(tx, { action: 'contract.review_delivery', object: { type: 'contract', id }, payload: {} });
      },
    },
  };
  /** 附件二的交付（#1053）：種子送簽時產生的、下載的，與業者取得連結之後，案件算不算改動過。 */
  const consentTouched: Record<string, boolean> = {};
  const codes: CaseCode[] = [...Object.values(TOUCHES).map((t) => t.code), 'L-05c'];

  beforeAll(async () => {
    await kit.reset();
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      const touchedOf = async (code: CaseCode) => {
        const rec = (old.data.cases as unknown as CaseRec[]).find((c) => c.code === code)!;
        return (await factsOf(old, rec, old.cases.get(code)!, [rec.state])).touched;
      };
      consentTouched.seededSigning = await touchedOf('S-04');
      consentTouched.seededActive = await touchedOf('S-05');
      await inHost(old, 'S-04', (tx, caseId) => appendAudit(tx, { action: 'sublease_consent_delivery.download', object: { type: 'case', id: caseId }, payload: {} }));
      consentTouched.downloaded = await touchedOf('S-04');
      await inHost(old, 'S-04', async (tx, caseId) => {
        const { recipients } = await getConsentDeliveryStatus(tx, caseId);
        expect(recipients).toMatchObject([{ relation: 'lessee', state: 'not_delivered', deliveries: [{ origin: 'contract_sent' }] }]);
        expect((await issueConsentLink(tx, caseId, recipients[0].partyId, old.orgs.get('B')!.admin.partyId)).ok).toBe(true);
      });
      consentTouched.linkIssued = await touchedOf('S-04');
      for (const { code, write } of Object.values(TOUCHES)) await inHost(old, code, write);
      // 經紀業者（大城）替 L-05c 指派經紀人
      const c = old.orgs.get('C')!;
      await withTx({ kind: 'org', orgId: c.orgId, partyId: c.admin.partyId }, async (tx) => {
        const now = new Date();
        const [candidate] = await brokerCandidates(tx, now);
        expect(await assignBroker(tx, { leaseCaseId: old.cases.get('L-05c')!, mandateCaseId: old.cases.get('R-05c')!, employmentId: candidate.employmentId, actorPartyId: c.admin.partyId, now })).toBe(true);
      });
      before = await rowsOf();
      report = await backfill(NOW);
      after = await rowsOf();
    });
  }, 600_000);

  it.each([...Object.entries(TOUCHES).map(([what, t]) => [what, t.code] as const), ['經紀業者指派經紀人', 'L-05c'] as const])('%s（%s）：整件略過', (_what, code) => {
    const ids = new Set([old.cases.get(code)!]);
    expect(rowsOfCases(after, ids)).toEqual(rowsOfCases(before, ids));
  });

  it('附件二的交付：種子產生的與次承租人下載的不算改動，業者取得連結算（#1053）', () => {
    expect(consentTouched).toEqual({ seededSigning: false, seededActive: false, downloaded: false, linkIssued: true });
  });

  it('回報件數與類別', () => {
    expect(codes).toHaveLength(7);
    expect(report.failed).toBe(0);
    expect(report.skipped).toMatchObject({ '入住點交（使用者已改動案件）': 7, '入帳確認（使用者已改動案件）': 7, '仲介成交的租約（使用者已改動案件）': 2, '修繕紀錄（使用者已改動案件）': 3 });
  });
});

/** 每份已完成簽署的文件，和它的已簽 PDF 紀錄。檔案要真的在儲存區。 */
async function unsavedSigned(ctx: SeedCtx): Promise<string[]> {
  const out: string[] = [];
  let completed = 0;
  for (const [code, org] of ctx.orgs) {
    const rows = await withTx({ kind: 'org', orgId: org.orgId }, async (tx) => (await tx.query<{ type: string; status: string | null; key: string | null }>(
      `SELECT t.subject_type AS type, f.status, f.object_key AS key FROM org.sign_tasks t LEFT JOIN org.sign_task_files f ON f.org_id = t.org_id AND f.sign_task_id = t.id AND f.kind = 'signed_pdf'
        WHERE t.org_id = current_setting('app.org_id', true) AND t.status = 'completed'`)).rows);
    completed += rows.length;
    for (const r of rows) if (r.status !== 'saved' || !(await store.exists(parseObjectKey(r.key!)))) out.push(`${code} ${r.type}`);
  }
  expect(completed).toBeGreaterThan(0);
  return out;
}

const sentPdfs = () => fs.readdirSync(storeRoot, { recursive: true, encoding: 'utf8' }).filter((f) => f.includes('demo-seed-sent') && f.endsWith('.pdf'));

/** 結束一件委託案件（終止與到期之後，受託業者都不能再寫入）。 */
const endMandate = async (old: SeedCtx, code: 'R-05a' | 'R-05c' | 'M-05c') =>
  inHost(old, code, async (tx, id) => {
    expect((await dispatch(tx, id, { type: 'terminate_mandate', reason: '到期前先終止' }, { now: new Date() })).ok).toBe(true);
  });

/** 補資料走到一半就停住的行程：脈絡是全新的，模擬服務商的記憶體不留給下一次執行。 */
async function stopAt(old: SeedCtx, code: 'L-05c' | 'L-05d', until: (plan: CasePlan) => Date): Promise<void> {
  const ctx: SeedCtx = { ...old, keepSentPdf: true };
  const rec = (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === code)! as Extract<CaseRec, { kind: 'lease' }>;
  const input = { ctx, rec, caseId: ctx.cases.get(code)!, patch: (s: Parameters<typeof leasePatch>[2], id: string) => leasePatch(ctx, rec, s, id), target: 'completed' as const };
  await kit.asSeed(() => advanceContract(seedSigning(ctx, rec.host), input, until(planOf(ctx, rec))));
}

describe('上一次執行停在送簽與完成之間', () => {
  let old: SeedCtx;
  let failedRun: BackfillReport;
  let resumed: BackfillReport;
  let third: BackfillReport;
  let leftovers: string[];

  beforeAll(async () => {
    await kit.reset();
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      await stopAt(old, 'L-05c', (plan) => plan.sentAt);
      await stopAt(old, 'L-05d', (plan) => plan.disclosure!.sentAt);
      // 停住之後，兩件居間的委託租賃結束（終止與到期之後，經紀業者都不能再寫入）
      await endMandate(old, 'R-05c');
      await endMandate(old, 'R-05a');
      // 這一次寫第三個入帳證明檔時失敗，寫 L-05c 的已簽 PDF 也失敗
      let evidence = 0;
      let signed: string | null = null;
      const broken: FileStore = { ...store, write: async (key, bytes, meta) => {
        if (key.includes('receipt-evidence') && (evidence += 1) === 3) throw new Error('寫不進去');
        // 檔案已經寫進檔案區，資料庫還沒記下來，這個檔就連不上了：重跑時同一個位置已經有內容相同的檔
        if (key.includes('/sign-tasks/') && key.includes('signed') && signed === null) {
          await store.write(key, bytes, meta);
          signed = key;
          throw new Error('寫不進去');
        }
        return store.write(key, bytes, meta);
      }, read: async (key) => {
        if (key === signed) throw new Error('寫不進去');
        return store.read(key);
      } };
      failedRun = await kit.asSeed(() => runDemoBackfill({ now: NOW, store: withBackfillAccess(broken), signingProvider, acceptanceMandates: mandates }));
      resumed = await backfill(new Date(NOW.getTime() + DAY));
      third = await backfill(new Date(NOW.getTime() + 2 * DAY));
      leftovers = sentPdfs();
    });
  }, 600_000);

  it('失敗的項目記失敗，輸出不含例外訊息，其他項目照做', () => {
    expect(failedRun.failed).toBeGreaterThanOrEqual(2);
    expect(renderBackfillReport(failedRun)).toContain('入帳確認（失敗：Error）：1');
    expect(renderBackfillReport(failedRun)).toContain('仲介成交的租約（失敗：');
    expect(renderBackfillReport(failedRun)).not.toContain('寫不進去');
    expect(failedRun.seeded).toMatchObject({ 代辦申請: 2 });
  });

  it('委託租賃已結束，已送簽的租約仍接著簽到生效，不改送沙盒', async () => {
    expect([await stateOf(old, 'L-05c'), await stateOf(old, 'L-05d')]).toEqual(['active', 'active']);
    expect(failedRun.rerouted.contract).toBe(0);
  });

  it('重跑後每份已完成的合約與說明書都有已簽 PDF，暫存的送簽 PDF 都清掉', async () => {
    expect(await unsavedSigned(old)).toEqual([]);
    expect(leftovers).toEqual([]);
  });

  it('再執行一次只補缺的，不把自己補過的當成使用者的改動；第三次沒有任何寫入', () => {
    expect(resumed.failed).toBe(0);
    expect(Object.keys(resumed.skipped).filter((k) => k.includes('使用者'))).toEqual([]);
    expect(third.empty).toBe(true);
  });
});

describe('停在簽署中，接不下去', () => {
  let old: SeedCtx;
  let before: Map<string, string>;
  let after: Map<string, string>;
  let report: BackfillReport;

  beforeAll(async () => {
    await kit.reset();
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      await stopAt(old, 'L-05c', (plan) => plan.sentAt);
      await stopAt(old, 'L-05d', (plan) => plan.sentAt);
      // L-05c 之後被使用者改動；L-05d 的送簽 PDF 不見了
      await inHost(old, 'L-05c', (tx, caseId) => addRemitterId(tx, caseId, { kind: 'account_last5', value: '12345' }));
      const huang = old.orgs.get('OW-HUANG')!.orgId;
      for (const f of sentPdfs().filter((x) => x.includes(huang))) fs.rmSync(path.join(storeRoot, f));
      before = await rowsOf();
      report = await backfill(NOW);
      after = await rowsOf();
    });
  }, 600_000);

  it('使用者改動過的簽署中租約只略過，不撤回、不改送沙盒', () => {
    const ids = new Set([old.cases.get('L-05c')!]);
    expect(rowsOfCases(after, ids)).toEqual(rowsOfCases(before, ids));
    expect(report.rerouted.contract).toBe(0);
    expect(report.skipped['仲介成交的租約（使用者已改動案件）']).toBe(1);
  });

  it('送簽 PDF 拿不回來時記失敗，不推到完成', async () => {
    expect(report.failed).toBe(1);
    expect(await stateOf(old, 'L-05d')).toBe('signing');
    expect(await unsavedSigned(old)).toEqual([]);
  });
});

describe('停在說明書與租約送簽之間，委託管理被終止；暫存的送簽 PDF 有殘檔', () => {
  let old: SeedCtx;
  let report: BackfillReport;
  let second: BackfillReport;
  let resent: string[];
  let leftovers: string[];

  beforeAll(async () => {
    await kit.reset();
    for (const f of sentPdfs()) fs.rmSync(path.join(storeRoot, f));
    await quietly(async () => {
      old = await kit.asSeed(() => buildOldDemo({ now: BUILT, store, signingProvider }));
      await stopAt(old, 'L-05c', (plan) => plan.disclosure!.signAt[0]);
      await endMandate(old, 'M-05c');
      // L-05d 送簽時寫好暫存就中斷，任務沒有寫進資料庫：第一次執行送簽的交易失敗
      const crashing: FileStore = { ...store, write: async (key, bytes, meta) => {
        const written = await store.write(key, bytes, meta);
        if (key.includes('demo-seed-sent')) throw new Error('行程中斷');
        return written;
      } };
      await kit.asSeed(() => runDemoBackfill({ now: NOW, store: crashing, signingProvider, acceptanceMandates: mandates }));
      expect(sentPdfs().filter((f) => f.includes(old.orgs.get('OW-HUANG')!.orgId))).toHaveLength(1);
      // 已簽 PDF 存好了，刪暫存時中斷
      const keeping: FileStore = { ...store, delete: async (key) => {
        if (key.includes('demo-seed-sent')) throw new Error('行程中斷');
        return store.delete(key);
      } };
      report = await kit.asSeed(() => runDemoBackfill({ now: NOW, store: keeping, signingProvider, acceptanceMandates: mandates }));
      expect(sentPdfs().length).toBeGreaterThan(0);
      second = await backfill(new Date(NOW.getTime() + DAY));
      leftovers = sentPdfs().filter((f) => f.includes(old.orgs.get('OW-HUANG')!.orgId));
      resent = (await all<{ status: string }>(old, 'L-05c', 'SELECT status FROM org.contracts WHERE case_id = $1')).map((r) => r.status);
    });
  }, 600_000);

  it('委託管理已終止：案件由屋主接手，補資料不碰它，業者讀不到，也沒有改送沙盒', async () => {
    expect(resent).toEqual([]);
    for (const r of [report, second]) {
      // L-05c 與 L-06c
      expect(r.skipped['示範案件（示範站上找不到，或已由屋主接手）']).toBe(2);
      expect(r.rerouted.contract).toBe(0);
    }
  });

  it('屋主接手後看到的是停下來那一刻的內容：租約還是草稿，說明書還在簽', async () => {
    const owner = old.orgs.get('OW-CHEN')!;
    const caseId = old.cases.get('L-05c')!;
    const seen = await withCaseHandlerTx({ kind: 'org', orgId: owner.orgId, hasPracticeEntity: false, userId: owner.admin.userId, partyId: owner.admin.partyId, role: 'admin', requestId: 't' }, { caseId, action: 'case.read_summary' }, async (tx) => ({
      contracts: (await tx.query('SELECT status FROM org.contracts WHERE case_id = $1', [caseId])).rows,
      documents: (await tx.query('SELECT status FROM org.documents WHERE case_id = $1', [caseId])).rows,
    }));
    expect(seen).toEqual({ contracts: [{ status: 'draft' }], documents: [{ status: 'signing' }] });
    expect(await unsavedSigned(old)).toEqual([]);
  });

  it('重跑清掉走到生效的租約留下的暫存', async () => {
    expect(await stateOf(old, 'L-05d')).toBe('active');
    expect(leftovers).toEqual([]);
  });
});
