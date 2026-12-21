import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyChain } from '../../audit';
import { getConsentSummary, listConsents } from '../../co-owner-consent/repository';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { hostedMovableRepairs } from '../../movables';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { listQueue } from '../../practice-entities/desk';
import { deskTicket } from '../../practice-entities/ticket';
import { createProxyRequest, listProxyRequests } from '../../proxy-requests/repository';
import { currentPrincipalNoticeVersion } from '../../proxy-requests/route-support';
import { PROXY_NOTICE_VERSION, PROXY_STATEMENT_VERSION } from '../../proxy-requests/texts';
import type { CaseRec } from './cases';
import type { CaseCode, OrgCode } from './codes';
import { addDays, type SpecDate } from './dates';
import type { RepairRec } from './repairs';
import type { RequestRec } from './requests';
import type { SeedCtx, SeedStepResult } from './seed/ctx';
import { proxyDraftOf, proxyTimesOf, seedProxyRequest } from './seed/proxy-requests';
import { nameOf } from './seed/properties';
import { seedRepairs } from './seed/repairs';
import { createSeedCtx, runMockSeedWith, taipeiDate } from './seed/run';
import { transitionRepair } from '../../repairs';
import { setSeedClock } from '../../pg/seed-clock';

// 示範種子：代辦申請（RQ-03、RQ-07）、承租人回報的修繕（RP-01、RP-02）、待核對的紙本同意書（L-02）（#1207）。
// 執行日從今天往回找，不寫死，理由見 seed.run-dates.test.ts。

const TODAY = taipeiDate(new Date());
const latest = (match: (day: SpecDate) => boolean): SpecDate => {
  let day = TODAY;
  while (!match(day)) day = addDays(day, -1);
  return day;
};
const isFirst = (day: SpecDate) => day.endsWith('-01');
const RUN_DATES = [
  { day: TODAY, what: '今天' },
  { day: latest(isFirst), what: '月初' },
  { day: latest((d) => isFirst(addDays(d, 1))), what: '月底' },
];

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 120_000);
afterAll(() => kit.close());

const taipeiDay = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
const requestOf = (ctx: SeedCtx, code: string) => (ctx.data.requests as readonly RequestRec[]).find((r) => r.code === code)!;
const caseOf = (ctx: SeedCtx, code: string) => (ctx.data.cases as readonly CaseRec[]).find((c) => c.code === code)!;
const inOrg = <T extends Record<string, unknown>>(ctx: SeedCtx, code: OrgCode, sql: string, params: unknown[] = []): Promise<T[]> => {
  const org = ctx.orgs.get(code)!;
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);
};
const orgIds = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs ORDER BY name')).rows);

interface RequestRow extends Record<string, unknown> {
  id: string;
  status: string;
  created_at: Date;
  link_expires_at: Date;
  proxy_confirmed_at: Date | null;
  submitted_at: Date | null;
  accepted_at: Date | null;
  proxy_notice_version: string | null;
  proxy_statement_version: string | null;
  principal_notice_version: number | null;
  has_transcript: boolean;
  owner_org_id: string | null;
}
/** 代辦申請的列，用屋主姓名認。資料庫擁有者的身分讀，只有測試這樣做。 */
const proxyRows = (ownerName: string) =>
  kit.asOwner(async (db) => (await db.query<RequestRow>(`SELECT *, draft_transcript IS NOT NULL AS has_transcript FROM registry.mandate_requests WHERE proxy_owner->>'name' = $1`, [ownerName])).rows);

/** 每個組織的資料筆數與稽核筆數，加上帳號、組織、申請與審核項目的筆數。 */
async function snapshot(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const tables = ['cases', 'contracts', 'properties', 'ownership_nodes', 'repair_records', 'co_owner_consents', 'consent_records', 'notifications'];
  for (const org of await orgIds()) {
    await withTx({ kind: 'org', orgId: org.id }, async (tx) => {
      for (const table of tables) out[`${org.name}/${table}`] = (await tx.query<{ n: number }>(`SELECT count(id)::int AS n FROM org.${table} WHERE org_id = current_setting('app.org_id', true)`)).rows[0].n;
      // 別的步驟重跑時會撥時鐘，各記一筆 demo_seed.write；這三項的寫入種類不得增加
      const { rows } = await tx.query<{ k: string; n: number }>(
        `SELECT CASE action WHEN 'demo_seed.write' THEN 'seed:' || (payload->>'kind') ELSE action END AS k, count(*)::int AS n FROM audit.events
          WHERE action <> 'demo_seed.write' OR payload->>'kind' ~ 'proxy|transcript|^repair\\.|^co_owner_consent\\.|^request\\.' GROUP BY 1`,
      );
      for (const r of rows) out[`${org.name}/audit/${r.k}`] = r.n;
    });
  }
  await kit.asOwner(async (db) => {
    for (const table of ['control.users', 'control.orgs', 'registry.mandate_requests', 'registry.proxy_owners', 'registry.review_items', 'registry.rental_units']) {
      out[table] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    }
  });
  return out;
}

describe.each(RUN_DATES)('執行日 $day（$what）', ({ day }) => {
  let ctx: SeedCtx;
  let storeRoot: string;
  let first: SeedStepResult[];
  let second: SeedStepResult[];
  let before: Record<string, number>;
  let after: Record<string, number>;
  const printed: string[] = [];

  beforeAll(async () => {
    await kit.reset();
    storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-proxy-'));
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' '))));
    try {
      // 執行時刻是執行日的晚上 11 點（今天則是現在），規格日期是「今天」以前的都已經發生
      const now = day === TODAY ? new Date() : new Date(`${day}T23:00:00+08:00`);
      const store = createLocalFileStore(storeRoot);
      ctx = createSeedCtx({ now, store });
      first = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      before = await snapshot();
      // 第二次用新的脈絡：代辦帳號、組織與物件都要從資料庫找回來
      ctx = createSeedCtx({ now, store });
      second = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      after = await snapshot();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  }, 300_000);
  afterAll(() => fs.rmSync(storeRoot, { recursive: true, force: true }));

  it('RQ-03：屋主先讀告知再確認，平台核對成立後送出，E 接受；日期照規格', async () => {
    const spec = requestOf(ctx, 'RQ-03');
    const rows = await proxyRows('李○妹');
    expect(rows).toHaveLength(1);
    const [r] = rows;
    expect(r.status).toBe('accepted');
    expect([taipeiDay(r.submitted_at!), taipeiDay(r.accepted_at!)]).toEqual([spec.submittedOn, spec.decidedOn]);
    const times = [r.created_at, r.proxy_confirmed_at!, r.submitted_at!, r.accepted_at!].map((t) => t.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(4);
    expect(r).toMatchObject({ proxy_notice_version: PROXY_NOTICE_VERSION, proxy_statement_version: PROXY_STATEMENT_VERSION, principal_notice_version: currentPrincipalNoticeVersion() });
  });

  it('代辦帳號：由屋主的確認建立，一位管理員，email 是平台的保留網域，沒有登入紀錄', async () => {
    const rows = await withTx({ kind: 'control' }, async (tx) =>
      (await tx.query<{ org: string; role: string; email: string; sessions: number }>(
        `SELECT o.id AS org, m.role, p.email, (SELECT count(*)::int FROM control.sessions s WHERE s.user_id = u.id) AS sessions
           FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id
          WHERE o.name = '李○妹（代辦帳號）'`,
      )).rows,
    );
    expect(rows).toEqual([{ org: ctx.orgs.get('OW-LEE')!.orgId, role: 'admin', email: expect.stringMatching(/@proxy\.invalid$/), sessions: 0 }]);
    // 稽核鏈的先後：建帳號、登錄物件、屋主確認，之後平台才替屋主送出
    const actions = (await inOrg<{ action: string }>(ctx, 'OW-LEE', `SELECT action FROM audit.events WHERE action <> 'demo_seed.write' ORDER BY seq`)).map((e) => e.action);
    expect(actions.indexOf('proxy_owner.create')).toBeGreaterThanOrEqual(0);
    expect(actions.indexOf('request.proxy_confirm')).toBeGreaterThan(actions.indexOf('request.confirm_draft'));
    expect(actions.indexOf('request.proxy_submit')).toBeGreaterThan(actions.indexOf('request.proxy_confirm'));
  });

  it('RE-14：代辦帳號名下的物件核對成立，所有權人是李○妹', async () => {
    const spec = ctx.data.properties.find((p) => p.code === 'RE-14')!;
    const rows = await inOrg<{ name: string; status: string; size: string }>(
      ctx,
      'OW-LEE',
      `SELECT p.name, p.size::text AS size, (SELECT status FROM org.ownership_nodes) AS status FROM org.properties p WHERE p.org_id = current_setting('app.org_id', true)`,
    );
    expect(rows).toEqual([{ name: nameOf(spec), status: 'verified', size: String(spec.areaPing) }]);
    const holders = await kit.asOwner(async (db) =>
      (await db.query<{ holder_masked: string }>(`SELECT w.holder_masked FROM registry.live_holdings h JOIN registry.ownership_roster_rows w ON w.roster_id = h.roster_id AND w.row_no = h.row_no WHERE h.org_id = $1`, [ctx.orgs.get('OW-LEE')!.orgId])).rows,
    );
    expect(holders).toEqual([{ holder_masked: '李○妹' }]);
  });

  it('M-01：E 主辦的委託管理案件從 RQ-03 建立，還在草稿，建立日照規格', async () => {
    const [row] = await inOrg<{ state: string; case_kind: string; source_request_id: string; created_at: Date }>(ctx, 'E', 'SELECT state, case_kind, source_request_id, created_at FROM org.cases WHERE id = $1', [ctx.cases.get('M-01' as CaseCode)]);
    expect(row).toMatchObject({ state: 'draft', case_kind: 'management', source_request_id: ctx.requests.get('RQ-03') });
    expect(taipeiDay(row.created_at)).toBe(caseOf(ctx, 'M-01').createdOn);
  });

  it('RQ-07：已代傳謄本、連結還有效，等屋主確認；沒有建立任何屋主的帳號或組織', async () => {
    const spec = requestOf(ctx, 'RQ-07');
    const rows = await proxyRows('羅○雄');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending_owner', has_transcript: true, owner_org_id: null, proxy_confirmed_at: null });
    expect(taipeiDay(rows[0].created_at)).toBe(spec.submittedOn);
    expect(rows[0].link_expires_at.getTime()).toBeGreaterThan(ctx.now.getTime());
    expect((await orgIds()).filter((o) => o.name.startsWith('羅○雄'))).toEqual([]);
    const accounts = await withTx({ kind: 'control' }, async (tx) => (await tx.query('SELECT 1 FROM control.parties WHERE display_name = $1', ['羅○雄'])).rows);
    expect(accounts).toEqual([]);
    const e = ctx.orgs.get('E')!;
    const views = await kit.asSeed(() => withTx({ kind: 'org', orgId: e.orgId, partyId: e.admin.partyId }, (tx) => listProxyRequests(tx, ctx.now)));
    expect(views.map((v) => [v.owner_name, v.stage, v.status]).sort()).toEqual([['李○妹', 'submitted', 'accepted'], ['羅○雄', 'awaiting_owner', 'pending_owner']].sort());
  });

  it('RP-01 由承租人回報、A 處理完成，RP-02 由承租人回報；日期與費用照規格', async () => {
    const spec = (code: string) => (ctx.data.repairs as readonly RepairRec[]).find((r) => r.code === code)!;
    const rows = await inOrg<Record<string, unknown> & { started_at: Date | null; completed_at: Date | null }>(
      ctx,
      'A',
      `SELECT description, state, report_channel AS channel, reporter_relation AS relation, to_char(reported_on, 'YYYY-MM-DD') AS reported, to_char(completed_on, 'YYYY-MM-DD') AS completed,
              cost, payer, handler_party_id AS handler, started_at, completed_at FROM org.repair_records WHERE case_id = $1 ORDER BY reported_on`,
      [ctx.cases.get('L-05e')],
    );
    const [rp01, rp02] = [spec('RP-01'), spec('RP-02')];
    expect(rows).toEqual([
      expect.objectContaining({ description: rp01.description, state: 'completed', channel: 'platform', relation: 'lessee', reported: rp01.reportedOn, completed: rp01.completedOn, cost: 3200, payer: 'lessor', handler: ctx.orgs.get('A')!.admin.partyId }),
      expect.objectContaining({ description: rp02.description, state: 'reported', channel: 'platform', relation: 'lessee', reported: rp02.reportedOn, completed: null, cost: null, handler: null }),
    ]);
    expect(taipeiDay(rows[0].completed_at!)).toBe(rp01.completedOn);
    expect(taipeiDay(rows[0].started_at!) >= rp01.reportedOn && rows[0].started_at! < rows[0].completed_at!).toBe(true);
    // 代管業者替出租人處理，稽核和網站一樣標示代操作
    const audits = await inOrg<{ action: string; on_behalf: string | null }>(ctx, 'A', `SELECT action, payload->>'onBehalf' AS on_behalf FROM audit.events WHERE action IN ('repair.start', 'repair.complete') AND payload->>'caseId' = $1 ORDER BY seq`, [ctx.cases.get('L-05e')]);
    expect(audits).toEqual([{ action: 'repair.start', on_behalf: 'true' }, { action: 'repair.complete', on_behalf: 'true' }]);
  });

  it('RP-01、RP-02 連到合約設備附件裡的動產，王先生在 MV-70 的詳情讀得到 RP-01', async () => {
    const linked = await inOrg<{ movable_id: string | null }>(ctx, 'A', 'SELECT movable_id FROM org.repair_records WHERE case_id = $1 ORDER BY reported_on', [ctx.cases.get('L-05e')]);
    expect(linked.map((r) => r.movable_id)).toEqual([ctx.movables.get('MV-70'), ctx.movables.get('MV-71')]);
    const wang = ctx.orgs.get('OW-WANG')!;
    const repairs = await withTx({ kind: 'org', orgId: wang.orgId, partyId: wang.admin.partyId }, (tx) => hostedMovableRepairs(tx, ctx.movables.get('MV-70')!));
    const spec = (ctx.data.repairs as readonly RepairRec[]).find((r) => r.code === 'RP-01')!;
    expect(repairs).toEqual([expect.objectContaining({ reportedOn: spec.reportedOn, state: 'completed', completedOn: spec.completedOn })]);
  });

  it('L-02：陳○美的紙本同意書待核對，營運者的審核台看得到', async () => {
    const rows = await inOrg<{ id: string; covered: number[]; kind: string }>(
      ctx,
      'OW-CHEN',
      `SELECT n.id, n.covered_row_nos AS covered, n.kind FROM org.co_owner_consents n JOIN org.contracts c ON c.id = n.contract_id WHERE c.case_id = $1`,
      [ctx.cases.get('L-02')],
    );
    expect(rows).toEqual([expect.objectContaining({ kind: 'consent_letter', covered: [3] })]);
    const queue = await kit.asSeed(() => ctx.operator!.runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now)));
    expect(queue.filter((i) => i.type === 'co_owner_consent').map((i) => i.subjectId)).toEqual([rows[0].id]);
    // 還在待核對，不計入已核對的合計
    const [{ contract_id }] = await inOrg<{ contract_id: string }>(ctx, 'OW-CHEN', 'SELECT contract_id FROM org.co_owner_consents WHERE id = $1', [rows[0].id]);
    const chen = ctx.orgs.get('OW-CHEN')!;
    const [views, summary] = await withTx({ kind: 'org', orgId: chen.orgId, partyId: chen.admin.partyId }, async (tx) => [await listConsents(tx, contract_id), await getConsentSummary(tx, contract_id)] as const);
    expect(views.map((v) => v.status)).toEqual(['pending_review']);
    expect(summary).toMatchObject({ status: 'evaluated', verified_count: 0 });
  });

  it('第二次執行不新增任何資料，也不多寫稽核', () => {
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    expect(after).toEqual(before);
    // 這三項的寫入在第一次確實有記稽核，上面的比對不是空的
    for (const key of ['小日子租賃工作室/audit/request.proxy_create', '小日子租賃工作室/audit/request.attach_file', '小日子租賃工作室/audit/seed:registry.attach_mandate_request_transcript', '安家租賃管理股份有限公司/audit/repair.complete', '陳家/audit/co_owner_consent.upload']) expect(before[key], key).toBeGreaterThan(0);
  });

  it('每個組織與平台的稽核鏈驗證通過', async () => {
    for (const org of await orgIds()) expect(await withTx({ kind: 'org', orgId: org.id }, (tx) => verifyChain(tx)), org.name).toMatchObject({ ok: true });
  });

  it('做到的項目不在缺口清單；做不到的寫明等哪張票', () => {
    const left = first.filter((s) => s.result === 'blocked').map((s) => `${s.step} ${s.reason}`);
    for (const word of ['RQ-03', 'RQ-07', 'RE-14', 'M-01', 'RP-01', 'RP-02', 'L-02']) expect(left.filter((x) => new RegExp(`${word}(?![0-9])`).test(x)), word).toEqual([]);
    expect(left.find((x) => x.includes('法定代理'))).toContain('#483');
    expect(left.find((x) => x.includes('電子簽署'))).toContain('#543');
    expect(left.find((x) => x.startsWith('資產健康度'))).toContain('#1113');
  });

  it('確認連結不出現在種子的步驟與輸出', () => {
    const text = [...printed, JSON.stringify([...first, ...second])].join('\n');
    expect(text).not.toContain('proxy-confirm');
    expect(text).not.toMatch(/[A-Za-z0-9_-]{40,}/);
  });
});

// 這一段重建資料庫，所以排在最後
describe('代辦申請中途中斷後重跑', () => {
  it('建好申請就中斷，或屋主確認後、核對前中斷：重跑會接著做完，不另建申請', async () => {
    await kit.reset();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-proxy-resume-'));
    try {
      const ctx = createSeedCtx({ now: new Date(), store: createLocalFileStore(root) });
      const rq = requestOf(ctx, 'RQ-03');
      const operator = await kit.asSeed(async () => {
        await runMockSeedWith(ctx, { upTo: 'movables' });
        const e = ctx.orgs.get('E')!;
        // 第一次中斷：申請建好，連結碼沒有留下來
        await withTx({ kind: 'org', orgId: e.orgId, partyId: e.admin.partyId }, (tx) => createProxyRequest(tx, { kind: rq.kind, draft: proxyDraftOf(ctx, rq), ownerName: '李○妹', now: proxyTimesOf(rq).created }));
        // 第二次中斷：屋主已確認，營運者還沒核對
        const saved = ctx.operator!;
        ctx.operator = null;
        await expect(seedProxyRequest(ctx, rq)).rejects.toThrow();
        return saved;
      });
      expect((await proxyRows('李○妹')).map((r) => [r.status, r.proxy_confirmed_at !== null])).toEqual([['pending_owner', true]]);
      ctx.operator = operator;
      await kit.asSeed(() => seedProxyRequest(ctx, rq));
      expect((await proxyRows('李○妹')).map((r) => r.status)).toEqual(['accepted']);
      expect(ctx.steps.at(-1)).toEqual({ step: '代辦申請：RQ-03', result: 'created' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('屋主確認之後，謄本轉不進他的組織（#1231）', () => {
  it('RQ-03 與 M-01 記成做不到，其他資料照樣建完；重跑的結果相同，不另建申請或帳號', async () => {
    await kit.reset();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-proxy-forward-'));
    const silent = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = createLocalFileStore(root);
      let ctx: SeedCtx;
      // 屋主的組織由確認當下建立，不在種子建好的組織裡。寫進它底下的檔案一律失敗
      const failing: FileStore = {
        ...store,
        write: async (key, ...rest) => {
          if (![...ctx.orgs.values()].some((o) => key.includes(o.orgId))) throw new Error('檔案儲存暫時不能寫');
          return store.write(key, ...rest);
        },
      };
      const now = new Date();
      ctx = createSeedCtx({ now, store: failing });
      const blockedOf = (steps: SeedStepResult[]) => steps.filter((s) => s.result === 'blocked').map((s) => s.step);
      const first = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      expect(first.find((s) => s.step === '代辦申請：RQ-03')).toMatchObject({ result: 'blocked', reason: expect.stringContaining('不能送出') });
      expect(blockedOf(first).filter((s) => /^(案件|合約簽署|刊登|入住點交|退租與結案)/.test(s))).toEqual(['案件：M-01']);
      const before = { requests: (await proxyRows('李○妹')).length, orgs: (await orgIds()).length };
      expect(before.requests).toBe(1);
      ctx = createSeedCtx({ now, store });
      const second = await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
      expect(blockedOf(second)).toEqual(blockedOf(first));
      expect({ requests: (await proxyRows('李○妹')).length, orgs: (await orgIds()).length }).toEqual(before);
    } finally {
      silent.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});

describe('RP-01 開始處理之後中斷（#1231）', () => {
  it('重跑只補完成，不再開始一次，也不另建報修', async () => {
    await kit.reset();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-repair-resume-'));
    try {
      const ctx = createSeedCtx({ now: new Date(), store: createLocalFileStore(root) });
      const { data } = ctx;
      const spec = (data.repairs as readonly RepairRec[]).find((r) => r.code === 'RP-01')!;
      const startedAt = new Date(`${addDays(spec.reportedOn, 1)}T10:00:00+08:00`);
      // 停在承租人已回報，再由 A 開始處理，還沒完成
      ctx.data = { ...data, repairs: (data.repairs as readonly RepairRec[]).map((r) => (r.code === 'RP-01' ? { ...r, status: 'reported' } : r)) } as unknown as typeof data;
      await kit.asSeed(() => runMockSeedWith(ctx, { skipAcceptance: true }));
      const caseId = ctx.cases.get('L-05e')!;
      const a = ctx.orgs.get('A')!;
      const read = () => inOrg<{ id: string; state: string; started_at: Date | null; completed: string | null }>(ctx, 'A', `SELECT id, state, started_at, to_char(completed_on, 'YYYY-MM-DD') AS completed FROM org.repair_records WHERE case_id = $1 AND description = $2`, [caseId, spec.description]);
      const [reported] = await read();
      expect(reported.state).toBe('reported');
      await kit.asSeed(() =>
        withTx({ kind: 'org', orgId: a.orgId, partyId: a.admin.partyId }, async (tx) => {
          await setSeedClock(tx, startedAt);
          const extras = { completedOn: null, repairedBy: '', advancedBy: null, settlementMethod: null, settlementOn: null, reason: '' };
          expect(await transitionRepair(tx, { caseId, repairId: reported.id, actorPartyId: a.admin.partyId, onBehalf: true, transition: { input: { type: 'start' }, extras } })).toMatchObject({ ok: true });
        }),
      );
      ctx.data = data;
      ctx.steps = [];
      await kit.asSeed(() => seedRepairs(ctx));
      expect(ctx.steps.filter((s) => s.result !== 'exists')).toEqual([{ step: '修繕紀錄：RP-01', result: 'created' }]);
      expect(await read()).toEqual([{ id: reported.id, state: 'completed', started_at: startedAt, completed: spec.completedOn }]);
      const audits = await inOrg<{ action: string }>(ctx, 'A', `SELECT action FROM audit.events WHERE object_id = $1 AND action LIKE 'repair.%' ORDER BY seq`, [reported.id]);
      expect(audits.map((r) => r.action)).toEqual(['repair.create', 'repair.start', 'repair.complete']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
