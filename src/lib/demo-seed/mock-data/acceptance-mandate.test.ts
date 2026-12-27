import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { terminateMandate, withCaseMemberTx } from '../../case-store';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { canOwnerHandleRepairs, transitionRepair } from '../../repairs';
import { ACCEPTANCE_HOST_ORG_NAME, ACCEPTANCE_OWNER_EMAIL, ACCEPTANCE_OWNER_ORG_NAME, ACCEPTANCE_REPAIR_PREFIX, seedAcceptanceMandates } from './seed/acceptance-mandate';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// 部署後驗收專用的委託案件（#1188）：一批生效中的委託管理案件（委託終止用），
// 以及一件已終止的委託管理案件，底下有一件生效中的代管租賃案件與數筆報修（業者不能代為處理，屋主推進修繕用）。

const NOW = new Date();
const COUNTS = { terminations: 2, repairs: 3 };
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let first: Awaited<ReturnType<typeof run>>;
let second: Awaited<ReturnType<typeof run>>;
let afterFirst: Awaited<ReturnType<typeof tally>>;
let afterSecond: Awaited<ReturnType<typeof tally>>;

/** 只做到組織與成員（營運者核對業別與執業人員要用），再跑驗收專用的委託案件。 */
async function run(now: Date, counts = COUNTS) {
  const ctx = createSeedCtx({ now, store, acceptanceMandates: counts });
  return kit.asSeed(async () => {
    await runMockSeedWith(ctx, { upTo: 'memberships' });
    return seedAcceptanceMandates(ctx);
  });
}

/** 驗收組織的案件、合約、報修、租賃單位筆數，加上全站的稽核事件筆數：第二次執行前後比對，證明沒有寫入任何資料。 */
async function tally() {
  const count = async (sql: string) => (await inHost<{ n: number }>(sql))[0].n;
  return {
    cases: await count(`SELECT count(*)::int AS n FROM org.cases WHERE org_id = current_setting('app.org_id', true)`),
    contracts: await count(`SELECT count(*)::int AS n FROM org.contracts WHERE org_id = current_setting('app.org_id', true)`),
    repairs: await count(`SELECT count(*)::int AS n FROM org.repair_records WHERE org_id = current_setting('app.org_id', true)`),
    units: await count(`SELECT count(DISTINCT rental_unit_id)::int AS n FROM org.cases WHERE org_id = current_setting('app.org_id', true)`),
    audit: await kit.asAudit(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM audit.events')).rows[0].n),
  };
}

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-mandate-'));
  store = createLocalFileStore(storeRoot);
  first = await run(NOW);
  afterFirst = await tally();
  second = await run(new Date(NOW.getTime() + 60_000));
  afterSecond = await tally();
}, 900_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const orgIdOf = (name: string) => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [name])).rows[0].id);
async function inHost<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const id = await orgIdOf(ACCEPTANCE_HOST_ORG_NAME);
  return withTx({ kind: 'org', orgId: id }, async (tx) => (await tx.query<T>(sql, params)).rows);
}
/** 委託終止之後由屋主接手的租賃案件（#1594）：業者讀不到，從屋主的組織讀。 */
const handedOverLeases = async () => {
  const owner = await orgIdOf(ACCEPTANCE_OWNER_ORG_NAME);
  return withTx({ kind: 'org', orgId: owner }, async (tx) => (await tx.query<{ id: string; state: string; handled_as: string }>(`SELECT id, state, handled_as FROM org.cases WHERE org_id <> current_setting('app.org_id', true) AND case_kind = 'lease'`)).rows);
};
/** 在屋主的組織、切到那件租賃案件之後讀。 */
async function inLease<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [lease] = await handedOverLeases();
  return withTx({ kind: 'org', orgId: await orgIdOf(ACCEPTANCE_OWNER_ORG_NAME), record: { kind: 'case', id: lease.id } }, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const ownerPartyId = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [ACCEPTANCE_OWNER_EMAIL])).rows[0].id);
const asOwner = async <T,>(caseId: string, fn: Parameters<typeof withCaseMemberTx<T>>[2]) =>
  withCaseMemberTx({ kind: 'party', userId: 'seed-test', partyId: await ownerPartyId(), requestId: 't' }, { caseId, action: 'repair.manage' }, fn);

describe('驗收專用的委託案件（#1188）', () => {
  it('委託管理合約的電子通知同意由委託人本人選（#1321）：選的人是案件的委託人，業者沒有代選', async () => {
    const rows = await inHost<{ choice: Record<string, unknown> | null; mandator: string }>(
      `SELECT c.fields #> '{managementTerms,electronicNotice,mandator}' AS choice, m.party_id AS mandator
         FROM org.contracts c JOIN org.case_members m ON m.org_id = c.org_id AND m.case_id = c.case_id AND m.relation = 'mandator'
        WHERE c.org_id = current_setting('app.org_id', true) AND c.contract_type = 'management' AND c.status = 'completed'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.choice).toMatchObject({ email: true, platform: true, textVersion: 1, partyId: row.mandator });
  });

  it('第一次建出資料，沒有做不到的項目；第二次執行不新增任何資料', () => {
    expect(first.some((s) => s.result === 'created')).toBe(true);
    expect(first.filter((s) => s.result === 'blocked')).toEqual([]);
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    // 步驟的回報之外，也比對實際的筆數與稽核事件：第二次執行前後完全相同
    expect(afterFirst.cases).toBeGreaterThan(0);
    expect(afterFirst.audit).toBeGreaterThan(0);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('委託終止用：每個單位一件生效中的委託管理案件，合約已完成，範圍含修繕', async () => {
    const rows = await inHost<{ state: string; status: string; scopes: string[] }>(
      `SELECT k.state, c.status, (SELECT jsonb_agg(s) FROM org.contract_mandate_items i, jsonb_array_elements_text(i.scopes) s WHERE i.contract_id = c.id) AS scopes
         FROM org.cases k JOIN org.contracts c ON c.case_id = k.id AND c.org_id = k.org_id
        WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'management' AND k.state = 'active'`,
    );
    expect(rows).toHaveLength(COUNTS.terminations);
    for (const r of rows) {
      expect(r.status).toBe('completed');
      expect(r.scopes).toContain('repair');
    }
  });

  it('屋主推進修繕用：委託管理案件已終止（委託無效），底下有一件生效中的租賃案件由屋主經手，業者讀不到', async () => {
    const mandates = await inHost<{ state: string }>(`SELECT state FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'management' AND state <> 'active'`);
    expect(mandates).toEqual([{ state: 'terminated' }]);
    expect(await handedOverLeases()).toMatchObject([{ state: 'active', handled_as: 'self_managed' }]);
    expect(await inHost(`SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease'`)).toEqual([]);
  });

  it('報修：同一件代管租賃案件有指定數量的報修，狀態都是已報修', async () => {
    const rows = await inLease<{ state: string; description: string }>(`SELECT state, description FROM org.repair_records WHERE org_id = current_setting('app.org_id', true) AND record_kind = 'repair' ORDER BY description`);
    expect(rows).toHaveLength(COUNTS.repairs);
    expect(new Set(rows.map((r) => r.state))).toEqual(new Set(['reported']));
    for (const r of rows) expect(r.description.startsWith(ACCEPTANCE_REPAIR_PREFIX)).toBe(true);
  });

  it('屋主是經手方，能把報修推進成處理中；「業者不能代為處理」的屋主入口不再適用', async () => {
    const [lease] = await handedOverLeases();
    expect(await asOwner(lease.id, (tx) => canOwnerHandleRepairs(tx))).toBe(false);
    const [repair] = await inLease<{ id: string }>(`SELECT id FROM org.repair_records WHERE org_id = current_setting('app.org_id', true) AND record_kind = 'repair' ORDER BY description LIMIT 1`);
    const [orgId, partyId] = [await orgIdOf(ACCEPTANCE_OWNER_ORG_NAME), await ownerPartyId()];
    const result = await withTx({ kind: 'org', orgId, partyId, record: { kind: 'case', id: lease.id } }, (tx) =>
      transitionRepair(tx, { caseId: lease.id, repairId: repair.id, actorPartyId: partyId, transition: { input: { type: 'start' }, extras: { completedOn: null, repairedBy: '', advancedBy: null, settlementMethod: null, settlementOn: null, reason: '' } } }),
    );
    expect(result.ok).toBe(true);
    const [after] = await inLease<{ state: string }>('SELECT state FROM org.repair_records WHERE id = $1', [repair.id]);
    expect(after.state).toBe('in_progress');
  });

  it('終止一件委託、推進一筆報修之後再跑一次種子：補回用掉的件數（目標數是「還能用的」），用掉的案件與報修不改（#1340）', async () => {
    const [target] = await inHost<{ id: string }>(`SELECT k.id FROM org.cases k WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'management' AND k.state = 'active' AND EXISTS (SELECT 1 FROM org.contracts c JOIN org.contract_mandate_items i ON i.contract_id = c.id WHERE c.case_id = k.id AND i.scopes ? 'repair') ORDER BY k.created_at LIMIT 1`);
    const hostId = await orgIdOf(ACCEPTANCE_HOST_ORG_NAME);
    const adminParty = (await inHost<{ party_id: string }>(`SELECT u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 LIMIT 1`, [hostId]))[0]?.party_id;
    const terminated = await withTx({ kind: 'org', orgId: hostId, partyId: adminParty }, (tx) => terminateMandate(tx, target.id, { reason: '驗收測試', actorPartyId: adminParty, by: 'host_org' }));
    expect(terminated).toMatchObject({ ok: true });
    const usedBefore = await inHost<{ id: string; state: string; updated_at: string }>(`SELECT id, state, updated_at::text FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND state <> 'active' ORDER BY id`);
    const usedRepairs = await inLease<{ id: string; description: string; state: string }>(`SELECT id, description, state FROM org.repair_records WHERE org_id = current_setting('app.org_id', true) AND state <> 'reported' ORDER BY id`);
    expect(usedRepairs).toHaveLength(1);

    const third = await run(new Date(NOW.getTime() + 120_000));
    expect(third.filter((s) => s.result === 'created').map((s) => s.step).sort()).toEqual(['代管租賃案件與報修：（代管業者）', '委託管理案件：（代管業者）', '租賃單位：（一般屋主）'].sort());
    const states = await inHost<{ state: string }>(`SELECT state FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'management' ORDER BY state`);
    expect(states.map((s) => s.state)).toEqual(['active', 'active', 'terminated', 'terminated']);
    const leases = await handedOverLeases();
    const repairs = await inLease<{ state: string; description: string }>(`SELECT state, description FROM org.repair_records WHERE case_id = $1 AND record_kind = 'repair' ORDER BY description`, [leases[0].id]);
    expect(repairs.map((r) => r.state).sort()).toEqual(['in_progress', 'reported', 'reported', 'reported']);
    expect(new Set(repairs.map((r) => r.description)).size).toBe(repairs.length);
    expect(await inHost(`SELECT id, state, updated_at::text FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND id = ANY($1::text[]) ORDER BY id`, [usedBefore.map((r) => r.id)])).toEqual(usedBefore);
    expect(await inLease(`SELECT id, description, state FROM org.repair_records WHERE id = $1`, [usedRepairs[0].id])).toEqual(usedRepairs);

    const fourth = await run(new Date(NOW.getTime() + 150_000));
    expect(fourth.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
  });

  it('補資料：加大目標數再跑，新增的是後面的單位與同一件代管租賃案件的報修，用掉的案件不補回', async () => {
    const refill = await run(new Date(NOW.getTime() + 180_000), { terminations: 3, repairs: 5 });
    expect(refill.filter((s) => s.result === 'created').map((s) => s.step).sort()).toEqual(['代管租賃案件與報修：（代管業者）', '委託管理案件：（代管業者）', '租賃單位：（一般屋主）'].sort());
    const states = await inHost<{ state: string }>(`SELECT state FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'management' ORDER BY state`);
    expect(states.map((s) => s.state)).toEqual(['active', 'active', 'active', 'terminated', 'terminated']);
    const leases = await handedOverLeases();
    expect(leases).toHaveLength(1);
    const repairs = await inLease<{ state: string }>(`SELECT state FROM org.repair_records WHERE case_id = $1 AND record_kind = 'repair' ORDER BY state`, [leases[0].id]);
    expect(repairs.map((r) => r.state)).toEqual(['in_progress', 'reported', 'reported', 'reported', 'reported', 'reported']);
  });

  it('畫面上看得到的名稱沒有示範或驗收專用的字樣（組織、物件、承租人）', async () => {
    const owner = await orgIdOf(ACCEPTANCE_OWNER_ORG_NAME);
    const names = [
      ACCEPTANCE_HOST_ORG_NAME,
      ACCEPTANCE_OWNER_ORG_NAME,
      ...(await withTx({ kind: 'org', orgId: owner }, async (tx) => (await tx.query<{ name: string }>(`SELECT name FROM org.properties WHERE org_id = current_setting('app.org_id', true)`)).rows)).map((r) => r.name),
      ...(await inHost<{ name: string }>(`SELECT name FROM org.properties WHERE org_id = current_setting('app.org_id', true)`)).map((r) => r.name),
      ...(await inHost<{ n: string }>(`SELECT fields->>'tenantName' AS n FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND fields ? 'tenantName'`)).map((r) => r.n),
    ];
    for (const name of names) expect(name).not.toMatch(/示範|驗收|測試|demo|test|accept/i);
  });
});
