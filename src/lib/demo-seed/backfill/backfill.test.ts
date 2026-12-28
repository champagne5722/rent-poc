import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAccount } from '../../auth/account-service';
import { verifyChain } from '../../audit';
import { createContractSubscriber } from '../../contract-signing';
import { createCaseDocumentSubscriber } from '../../case-documents/subscriber';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { createOwnerOrg } from '../../orgs/onboarding';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createDottedSignProvider, type DottedSignRequest } from '../../signing-module/dottedsign-adapter';
import { createSigningModule } from '../../signing-module/module';
import { ACCEPTANCE_HOST_ORG_NAME, ACCEPTANCE_OWNER_ORG_NAME, ACCEPTANCE_REPAIR_COUNT, ACCEPTANCE_TERMINATION_COUNT } from '../mock-data/seed/acceptance-mandate';
import { createOrgFor } from '../mock-data/seed/support';
import { runMockSeed } from '../mock-data/seed/run';
import { renderBackfillReport, runDemoBackfill, type BackfillReport } from './run';

// 示範站「只補不刪」（#1091）。情境：示範站在驗收組織（#1059）與點點簽沙盒種子（#973）之前建好，
// 簽署中的合約與附件二掛在模擬服務商；另有使用者自己建的帳號與組織。補資料程式要：
// 1. 簽署中的文件改送點點簽沙盒（先撤回、複製為新草稿、重新送簽），撤回與送簽都有歷程與稽核事件
// 2. 補上驗收專用組織與它的待送簽合約
// 3. 不碰使用者自己的帳號與組織
// 4. 跑第二次沒有任何寫入。
// 資料庫是 PGlite（app_rw，RLS 生效），點點簽用假的服務商，不連真的沙盒。

const NOW = new Date();
const DAY = 86_400_000;
const STRANGER_EMAIL = 'stranger@example.net';
const STRANGER_ORG = '路人甲的屋主組織';

interface DsCall {
  path: string;
  method: string;
}
const calls: DsCall[] = [];
const fakeRequest: DottedSignRequest = async (requestPath, init) => {
  const method = init?.method ?? 'GET';
  calls.push({ path: requestPath, method });
  if (requestPath === '/v1/sign_tasks' && method === 'POST') return { data: { task_id: 9000 + calls.filter((c) => c.path === '/v1/sign_tasks').length } };
  if (requestPath.startsWith('/v1/sign_tasks/share_link')) return { data: { share_link: `https://sandbox.example/sign/${requestPath.match(/task_ids=(\d+)/)?.[1]}` } };
  if (requestPath === '/v1/sign_tasks/void') return { data: {} };
  // 額度查詢（#1445）：這個情境的沙盒往回 24 小時沒有任務，改送不受門檻限制。超過門檻的情境在 backfill.quota.test.ts
  if (requestPath.startsWith('/v1/sign_tasks/list')) return { data: { total_pages: 1, current_page: 1, tasks: [] } };
  throw new Error(`假的點點簽不認得：${method} ${requestPath}`);
};
const createdTasks = () => calls.filter((c) => c.path === '/v1/sign_tasks' && c.method === 'POST');

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let signingProvider: ReturnType<typeof createDottedSignProvider>;
let strangerBefore: Record<string, number>;
let allBefore: Record<string, number>;
let first: BackfillReport;
let second: BackfillReport;
let allAfterFirst: Record<string, number>;
let allAfterSecond: Record<string, number>;
let callsAfterFirst = 0;
let callsAfterSecond = 0;
let mockInProgressBefore = 0;

async function orgList(): Promise<{ id: string; name: string }[]> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string; name: string }>('SELECT id, name FROM control.orgs WHERE NOT is_platform ORDER BY name')).rows);
}

/** 每個組織每張 org 表的筆數、稽核鏈筆數，加上帳號與組織的筆數。第二次執行前後必須完全相同。 */
async function snapshot(only?: string): Promise<Record<string, number>> {
  const tables = await kit.asOwner(async (db) => (await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'org' AND table_type = 'BASE TABLE' AND has_table_privilege('app_rw', to_regclass('org.' || table_name), 'SELECT') AND EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'org' AND c.table_name = tables.table_name AND c.column_name = 'org_id') ORDER BY 1`)).rows.map((r) => r.table_name));
  const out: Record<string, number> = {};
  for (const org of (await orgList()).filter((o) => !only || o.name === only)) {
    await withTx({ kind: 'org', orgId: org.id }, async (tx) => {
      for (const table of tables) out[`${org.name}/${table}`] = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.${table} WHERE org_id = current_setting('app.org_id', true)`)).rows[0].n);
      out[`${org.name}/audit`] = Number((await tx.query<{ n: string }>('SELECT count(*) AS n FROM audit.events')).rows[0].n);
    });
  }
  if (!only) {
    out['control/users'] = await withTx({ kind: 'control' }, async (tx) => Number((await tx.query<{ n: string }>('SELECT count(*) AS n FROM control.users')).rows[0].n));
    out['control/orgs'] = (await orgList()).length;
  }
  return out;
}

type TaskRow = { subject_type: string; provider: string; status: string; signed: number };
async function inEveryOrg<T>(sql: string): Promise<(T & { orgId: string; orgName: string })[]> {
  const all: (T & { orgId: string; orgName: string })[] = [];
  for (const org of await orgList()) {
    const rows = await withTx({ kind: 'org', orgId: org.id }, async (tx) => (await tx.query<T>(sql)).rows);
    all.push(...rows.map((r) => ({ ...r, orgId: org.id, orgName: org.name })));
  }
  return all;
}
const taskRows = () =>
  inEveryOrg<TaskRow & { subject_id: string }>(
    `SELECT t.subject_type, t.subject_id, t.provider, t.status,
            (SELECT count(*)::int FROM org.signers g WHERE g.sign_task_id = t.id AND g.status = 'signed') AS signed
       FROM org.sign_tasks t WHERE t.org_id = current_setting('app.org_id', true)`,
  );

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-backfill-'));
  store = createLocalFileStore(storeRoot);
  signingProvider = createDottedSignProvider({ request: fakeRequest, clientSecret: 'test-secret' });
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    // 舊版的示範站：模擬簽署服務商、前一天建的、沒有驗收專用組織
    await kit.asSeed(() => runMockSeed({ now: new Date(NOW.getTime() - DAY), store }, { skipAcceptance: true }));
    // 使用者自己建的帳號與組織
    await kit.asSeed(async () => {
      const account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email: STRANGER_EMAIL, now: NOW })).account);
      await createOrgFor(account, NOW, (token) => createOwnerOrg(token, { name: STRANGER_ORG }, { now: NOW }));
    });
    mockInProgressBefore = (await taskRows()).filter((t) => t.status === 'in_progress' && t.provider === 'mock').length;
    strangerBefore = await snapshot(STRANGER_ORG);
    allBefore = await snapshot();
    first = await kit.asSeed(() => runDemoBackfill({ now: NOW, store, signingProvider }));
    callsAfterFirst = calls.length;
    allAfterFirst = await snapshot();
    second = await kit.asSeed(() => runDemoBackfill({ now: new Date(NOW.getTime() + 60_000), store, signingProvider }));
    allAfterSecond = await snapshot();
    callsAfterSecond = calls.length;
  } finally {
    spy.mockRestore();
  }
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('補示範資料：簽署中的文件改送點點簽沙盒', () => {
  it('補資料之前，簽署中的文件掛在模擬服務商', () => {
    expect(mockInProgressBefore).toBeGreaterThan(0);
  });

  it('補完之後，示範組織簽署中的合約與附件二都是點點簽任務，沒有任何簽署人已簽', async () => {
    const rows = (await taskRows()).filter((t) => t.status === 'in_progress');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.provider !== 'dottedsign')).toEqual([]);
    expect(rows.filter((r) => r.signed !== 0)).toEqual([]);
    expect(rows.some((r) => r.subject_type === 'contract')).toBe(true);
    expect(rows.some((r) => r.subject_type === 'sublease_consent')).toBe(true);
    // 每個點點簽任務都向（假的）沙盒建過一次，沒有多建
    expect(createdTasks()).toHaveLength(rows.length);
  });

  it('簽署中的合約數與簽署中的任務數相同：沒有留下撤回後卡在草稿的合約', async () => {
    const signingContracts = await inEveryOrg<{ id: string }>(`SELECT id FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status IN ('awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord')`);
    const tasks = (await taskRows()).filter((r) => r.status === 'in_progress' && r.subject_type === 'contract');
    expect(tasks.map((t) => t.subject_id).sort()).toEqual(signingContracts.map((c) => c.id).sort());
    expect(first.failed).toBe(0);
  });

  it('網站對這些任務按「取得簽署連結」拿得到沙盒連結（網站的簽署模組，點點簽用假的服務商）', async () => {
    const tasks = (await taskRows()).filter((t) => t.status === 'in_progress');
    for (const task of tasks) {
      const site = createSigningModule({
        provider: signingProvider,
        subscribers: { contract: createContractSubscriber(), sublease_consent: createCaseDocumentSubscriber('sublease_consent') },
        files: store,
        db: {
          requestOrg: async () => ({ kind: 'org', orgId: task.orgId }),
          inOrg: (c, fn) => withTx(c, fn),
          inControl: (fn) => withTx({ kind: 'control' }, fn),
        },
      });
      const link = await site.getSignLink({ type: task.subject_type as 'contract' | 'sublease_consent', id: task.subject_id });
      expect(link.url).toMatch(/^https:\/\/sandbox\.example\/sign\/\d+$/);
    }
  });

  it('撤回與重新送簽都有歷程與稽核事件，每個組織的稽核鏈驗證通過', async () => {
    const voided = await inEveryOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.contract_events WHERE type = 'voided' AND note LIKE '撤回原因：%補示範資料%'`);
    const copied = await inEveryOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.contract_events WHERE type = 'copied'`);
    const sum = (rows: { n: number }[]) => rows.reduce((total, r) => total + r.n, 0);
    expect(sum(voided)).toBe(first.rerouted.contract);
    expect(sum(copied)).toBeGreaterThanOrEqual(first.rerouted.contract);
    const audits = await inEveryOrg<{ action: string; n: number }>(`SELECT action, count(*)::int AS n FROM audit.events WHERE action IN ('contract.copy', 'demo_seed.write') GROUP BY action`);
    const copies = audits.filter((a) => a.action === 'contract.copy').reduce((total, a) => total + a.n, 0);
    expect(copies).toBeGreaterThanOrEqual(first.rerouted.contract);
    // 重新送簽用回報的時間，種子的身分在稽核鏈記 demo_seed.write（ADR-0115）
    expect(audits.some((a) => a.action === 'demo_seed.write')).toBe(true);
    for (const org of await orgList()) {
      const report = await withTx({ kind: 'org', orgId: org.id }, (tx) => verifyChain(tx));
      expect(report, org.name).toMatchObject({ ok: true });
    }
  });

  it('新草稿記著撤回前的合約（衍生自），案件的目前合約指向簽署中的新合約', async () => {
    const derived = await inEveryOrg<{ status: string }>(`SELECT status FROM org.contracts WHERE derived_from IS NOT NULL AND org_id = current_setting('app.org_id', true)`);
    expect(derived.length).toBe(first.rerouted.contract);
    expect(derived.filter((c) => c.status === 'draft')).toEqual([]);
  });
});

describe('補示範資料：補齊新版種子有、示範站沒有的資料', () => {
  it('驗收專用組織存在，有 20 份待送簽的草稿合約', async () => {
    const orgs = await orgList();
    const acceptance = orgs.find((o) => o.name === '周先生');
    expect(acceptance).toBeDefined();
    const drafts = await withTx({ kind: 'org', orgId: acceptance!.id }, async (tx) => Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.contracts WHERE status = 'draft' AND org_id = current_setting('app.org_id', true)`)).rows[0].n));
    expect(drafts).toBe(20);
    expect(first.seeded['組織']).toBeGreaterThan(0);
  });

  it('驗收專用的委託案件補上（#1188）：代管業者有生效中的委託管理案件，屋主有一件接手的租賃案件與報修', async () => {
    const host = (await orgList()).find((o) => o.name === ACCEPTANCE_HOST_ORG_NAME);
    expect(host).toBeDefined();
    const count = (sql: string) => withTx({ kind: 'org', orgId: host!.id }, async (tx) => Number((await tx.query<{ n: string }>(sql)).rows[0].n));
    // 租賃案件的委託已終止，由屋主接手（#1594）：業者讀不到，從屋主的組織讀
    const owner = (await orgList()).find((o) => o.name === ACCEPTANCE_OWNER_ORG_NAME)!;
    const leases = await withTx({ kind: 'org', orgId: owner.id }, async (tx) =>
      (await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE case_kind = 'lease' AND state = 'active' AND org_id <> current_setting('app.org_id', true)`)).rows);
    expect(await count(`SELECT count(*) AS n FROM org.cases WHERE case_kind = 'management' AND state = 'active' AND org_id = current_setting('app.org_id', true)`)).toBe(ACCEPTANCE_TERMINATION_COUNT);
    expect(await count(`SELECT count(*) AS n FROM org.cases WHERE case_kind = 'lease' AND org_id = current_setting('app.org_id', true)`)).toBe(0);
    expect(leases).toHaveLength(1);
    const repairs = await withTx({ kind: 'org', orgId: owner.id, record: { kind: 'case', id: leases[0].id } }, async (tx) =>
      (await tx.query(`SELECT 1 FROM org.repair_records WHERE state = 'reported' AND org_id = current_setting('app.org_id', true)`)).rows);
    expect(repairs).toHaveLength(ACCEPTANCE_REPAIR_COUNT);
  });

  it('使用者自己建的帳號與組織完全不變', async () => {
    expect(await snapshot(STRANGER_ORG)).toEqual(strangerBefore);
    const stranger = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ n: string }>('SELECT count(*) AS n FROM control.parties WHERE email = $1', [STRANGER_EMAIL])).rows[0].n);
    expect(Number(stranger)).toBe(1);
  });

  it('既有的示範資料沒有被改或刪：每個組織每張表的筆數只增不減', () => {
    const shrunk = Object.entries(allBefore).filter(([key, before]) => (allAfterFirst[key] ?? 0) < before);
    expect(shrunk).toEqual([]);
  });
});

describe('補示範資料：跑第二次', () => {
  it('回報「沒有要補的項目」，沒有任何寫入，也不再向沙盒建任務', () => {
    expect(second.empty).toBe(true);
    expect(renderBackfillReport(second)).toContain('沒有要補的項目');
    expect(allAfterSecond).toEqual(allAfterFirst);
    expect(callsAfterSecond).toBe(callsAfterFirst);
  });

  it('第一次的回報不是空的', () => {
    expect(first.empty).toBe(false);
  });
});

describe('補示範資料：示範刊登的狀態（#1327）', () => {
  it('每次輸出都有這一段：公開幾筆、不在前台幾筆與原因類別；只讀，所以兩次相同，也不影響「沒有要補的項目」', () => {
    expect(first.listings).toEqual({ public: 5, offFront: 3, unrecognized: 0, reasons: { '合約送簽，自動下架': 2, '包租或委託租賃結束，自動下架': 1 } });
    expect(second.listings).toEqual(first.listings);
    const text = renderBackfillReport(second);
    expect(text.split('\n').sort()).toEqual(['沒有要補的項目', '示範刊登的狀態：公開 5 筆，不在前台 3 筆', '  不在前台的原因，合約送簽，自動下架：2', '  不在前台的原因，包租或委託租賃結束，自動下架：1'].sort());
  });

  it('新建的舊版示範站已經是實景照片：補資料不換任何刊登的照片或說明', () => {
    expect(first.seeded['刊登照片換成實景照片']).toBeUndefined();
    expect(first.seeded['刊登說明換成新說明']).toBeUndefined();
  });
});

describe('回報只有筆數與類別', () => {
  it('不含 email、姓名、地址與 ID', () => {
    const text = renderBackfillReport(first);
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);
    expect(text).not.toContain('周先生');
    expect(text).not.toContain(STRANGER_ORG);
    expect(text).toMatch(/\d+/);
  });
});
