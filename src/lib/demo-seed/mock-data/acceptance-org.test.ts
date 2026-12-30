import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractSubscriber } from '../../contract-signing';
import { sendContractForSigning } from '../../contracts/send';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/test-tx';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { createMockProvider } from '../../signing-module/mock-adapter';
import { createSigningModule } from '../../signing-module/module';
import { ACCEPTANCE_CONTRACT_COUNT, ACCEPTANCE_ORG_NAME, seedAcceptance } from './seed/acceptance';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// 部署後驗收專用的組織（#1059）：照正式介面註冊的一般屋主組織，清空重建時種子建一批審閱期已滿、待送簽的租賃合約。
// 示範帳號看不到它（組織隔離），畫面沒有任何示範或驗收專用的標示。

const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let first: Awaited<ReturnType<typeof run>>;
let second: Awaited<ReturnType<typeof run>>;

/** 只做到組織與成員（驗收組織需要營運者做物件核對），再跑驗收組織的種子。回傳驗收組織自己的步驟。 */
async function run(now: Date) {
  const ctx = createSeedCtx({ now, store });
  return kit.asSeed(async () => {
    await runMockSeedWith(ctx, { upTo: 'memberships' });
    return seedAcceptance(ctx);
  });
}

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-seed-'));
  store = createLocalFileStore(storeRoot);
  first = await run(NOW);
  second = await run(new Date(NOW.getTime() + 60_000));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const orgId = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [ACCEPTANCE_ORG_NAME])).rows[0].id);
async function inAcceptanceOrg<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const id = await orgId();
  return withTx({ kind: 'org', orgId: id }, async (tx) => (await tx.query<T>(sql, params)).rows);
}

describe('驗收組織的種子（#1059）', () => {
  it('建出一個屋主組織、一批租賃案件與草稿合約；第二次執行不新增任何資料', () => {
    expect(first.some((s) => s.result === 'created')).toBe(true);
    expect(first.filter((s) => s.result === 'blocked')).toEqual([]);
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
  });

  it('待送簽的合約數量、狀態與審閱期：全是草稿，交付日距今至少 4 天（審閱期滿三日），有簽名框', async () => {
    const rows = await inAcceptanceOrg<{ status: string; contract_type: string; review_delivered_on: string; boxes: number }>(
      `SELECT status, contract_type, review_delivered_on::text AS review_delivered_on, jsonb_array_length(signature_fields) AS boxes FROM org.contracts WHERE org_id = current_setting('app.org_id', true)`,
    );
    expect(rows).toHaveLength(ACCEPTANCE_CONTRACT_COUNT);
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(['draft']));
    expect(new Set(rows.map((r) => r.contract_type))).toEqual(new Set(['lease']));
    const today = new Date(NOW.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
    for (const r of rows) {
      expect(r.boxes).toBeGreaterThanOrEqual(2);
      expect((new Date(today).getTime() - new Date(r.review_delivered_on).getTime()) / 86_400_000).toBeGreaterThanOrEqual(4);
    }
  });

  it('記交付日的方式與 review-delivery route 相同：每份合約有一筆稽核事件 contract.review_delivery；案件與合約用現在的時間建立', async () => {
    const events = await kit.asAudit(async (db) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit.events WHERE action = 'contract.review_delivery'`)).rows[0].n);
    expect(events).toBe(ACCEPTANCE_CONTRACT_COUNT);
    const young = await inAcceptanceOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND created_at > now() - interval '1 hour'`);
    expect(young[0].n).toBe(ACCEPTANCE_CONTRACT_COUNT);
  });

  it('用網站的送簽核心（真實時鐘、不傳回溯時間）送出一份：送得出去，簽署人是兩個不同的 email，案件進入簽署中', async () => {
    const id = await orgId();
    const [{ cid }] = await inAcceptanceOrg<{ cid: string }>(`SELECT id AS cid FROM org.contracts WHERE org_id = current_setting('app.org_id', true) ORDER BY id LIMIT 1`);
    const org = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ user_id: string; party_id: string }>(`SELECT m.user_id, u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 LIMIT 1`, [id])).rows[0]);
    const orgCtx = { kind: 'org' as const, orgId: id, partyId: org.party_id, role: 'admin' as const };
    const signing = createSigningModule({
      provider: createMockProvider({}),
      subscribers: { contract: createContractSubscriber({}) },
      files: store,
      db: { requestOrg: async () => orgCtx, inOrg: (c, fn) => withTx(c, fn), inControl: (fn) => withTx({ kind: 'control' }, fn) },
    });
    const sent = await sendContractForSigning({ inOrg: (fn) => withTx(orgCtx, fn), signing }, cid, 'online');
    expect(sent.kind, JSON.stringify(sent)).toBe('sent');
    const emails = await inAcceptanceOrg<{ email: string }>(`SELECT g.email FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id WHERE t.subject_id = $1 ORDER BY g.position`, [cid]);
    expect(emails).toHaveLength(2);
    expect(new Set(emails.map((e) => e.email.toLowerCase())).size).toBe(2);
    const [state] = await inAcceptanceOrg<{ state: string }>(`SELECT c.state FROM org.cases c JOIN org.contracts k ON k.case_id = c.id AND k.org_id = c.org_id WHERE k.id = $1`, [cid]);
    expect(state.state).toBe('signing');
  });

  it('示範組織看不到驗收組織的任何合約、案件與物件', async () => {
    const lin = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM control.orgs WHERE name = '林小姐'`)).rows[0].id);
    const linAdmin = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ party_id: string }>(`SELECT u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 LIMIT 1`, [lin])).rows[0].party_id);
    const accepting = await orgId();
    const seen = await withTx({ kind: 'org', orgId: lin, partyId: linAdmin }, async (tx) => ({
      contracts: (await tx.query('SELECT 1 FROM org.contracts WHERE org_id = $1', [accepting])).rows.length,
      cases: (await tx.query('SELECT 1 FROM org.cases WHERE org_id = $1', [accepting])).rows.length,
      properties: (await tx.query('SELECT 1 FROM org.properties WHERE org_id = $1', [accepting])).rows.length,
    }));
    expect(seen).toEqual({ contracts: 0, cases: 0, properties: 0 });
  });

  it('畫面上看得到的名稱沒有示範或驗收專用的字樣（組織、物件、單位、承租人）', async () => {
    const names = [
      ACCEPTANCE_ORG_NAME,
      ...(await inAcceptanceOrg<{ name: string }>(`SELECT name FROM org.properties WHERE org_id = current_setting('app.org_id', true)`)).map((r) => r.name),
      ...(await inAcceptanceOrg<{ n: string }>(`SELECT fields->>'tenantName' AS n FROM org.contracts WHERE org_id = current_setting('app.org_id', true)`)).map((r) => r.n),
    ];
    for (const name of names) expect(name).not.toMatch(/示範|驗收|測試|demo|test|accept/i);
  });
});
