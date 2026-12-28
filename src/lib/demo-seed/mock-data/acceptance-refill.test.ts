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

// 驗收合約用完時補回來（#1340）：補示範資料看「還剩幾份可以送簽」，不看租賃單位的總數。
// 可送簽 = 草稿，而且已記交付日。已用掉的合約、案件與租賃單位不改、不刪。
// 用較小的目標數（4）跑，行為與正式的 20 份相同。

const TARGET = 4;
const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let tick = 0;

async function run(target = TARGET) {
  tick += 60_000;
  const ctx = createSeedCtx({ now: new Date(NOW.getTime() + tick), store });
  return kit.asSeed(async () => {
    await runMockSeedWith(ctx, { upTo: 'memberships' });
    return seedAcceptance(ctx, target);
  });
}

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-refill-'));
  store = createLocalFileStore(storeRoot);
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const orgId = () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [ACCEPTANCE_ORG_NAME])).rows[0].id);
async function inOrg<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const id = await orgId();
  return withTx({ kind: 'org', orgId: id }, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const signable = async () => (await inOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status = 'draft' AND review_delivered_on IS NOT NULL`))[0].n;
const counts = async () => ({
  units: (await inOrg<{ n: number }>(`SELECT count(DISTINCT rental_unit_id)::int AS n FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease'`))[0].n,
  cases: (await inOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.cases WHERE org_id = current_setting('app.org_id', true)`))[0].n,
  contracts: (await inOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.contracts WHERE org_id = current_setting('app.org_id', true)`))[0].n,
  audit: await kit.asAudit(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM audit.events')).rows[0].n),
});
const snapshot = () => inOrg<{ id: string; status: string; updated_at: string }>(`SELECT id, status, updated_at::text AS updated_at FROM org.contracts WHERE org_id = current_setting('app.org_id', true) ORDER BY id`);

/** 用網站的送簽核心送出 n 份可送簽的合約，和每次部署後驗收用掉一份的做法相同。回傳送出的合約編號。 */
async function use(n: number): Promise<string[]> {
  const id = await orgId();
  const party = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ party_id: string }>(`SELECT u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 LIMIT 1`, [id])).rows[0].party_id);
  const orgCtx = { kind: 'org' as const, orgId: id, partyId: party, role: 'admin' as const };
  const signing = createSigningModule({
    provider: createMockProvider({}),
    subscribers: { contract: createContractSubscriber({}) },
    files: store,
    db: { requestOrg: async () => orgCtx, inOrg: (c, fn) => withTx(c, fn), inControl: (fn) => withTx({ kind: 'control' }, fn) },
  });
  const rows = await inOrg<{ id: string }>(`SELECT id FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status = 'draft' AND review_delivered_on IS NOT NULL ORDER BY id LIMIT $1`, [n]);
  expect(rows).toHaveLength(n);
  for (const { id: cid } of rows) {
    const sent = await sendContractForSigning({ inOrg: (fn) => withTx(orgCtx, fn), signing }, cid, 'online');
    expect(sent.kind, JSON.stringify(sent)).toBe('sent');
  }
  return rows.map((r) => r.id);
}

describe('驗收合約用完時補回來（#1340）', () => {
  it('正式的目標數是 20 份', () => {
    expect(ACCEPTANCE_CONTRACT_COUNT).toBe(20);
  });

  it('第一次建出目標份數的待送簽合約；沒有用掉任何一份時再跑一次，不寫入任何資料', async () => {
    const first = await run();
    expect(first.some((s) => s.result === 'created')).toBe(true);
    expect(await signable()).toBe(TARGET);
    const before = { counts: await counts(), contracts: await snapshot() };
    const again = await run();
    expect(again.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    expect({ counts: await counts(), contracts: await snapshot() }).toEqual(before);
  });

  it('用掉 3 份之後補一次：補 3 份，可送簽的回到目標數；已用掉的合約、案件與租賃單位不改', async () => {
    const usedIds = await use(3);
    expect(await signable()).toBe(TARGET - 3);
    const before = await counts();
    const usedBefore = (await snapshot()).filter((r) => usedIds.includes(r.id));
    expect(usedBefore.every((r) => r.status !== 'draft')).toBe(true);

    const refill = await run();
    expect(refill.some((s) => s.result === 'created')).toBe(true);
    expect(await signable()).toBe(TARGET);
    const after = await counts();
    expect(after.units - before.units).toBe(3);
    expect(after.cases - before.cases).toBe(3);
    expect(after.contracts - before.contracts).toBe(3);
    expect((await snapshot()).filter((r) => usedIds.includes(r.id))).toEqual(usedBefore);
  });

  it('可送簽的全部用掉之後補一次：回到目標數，新的合約用新的租賃單位', async () => {
    const before = await counts();
    await use(TARGET);
    expect(await signable()).toBe(0);
    await run();
    expect(await signable()).toBe(TARGET);
    const after = await counts();
    expect(after.units - before.units).toBe(TARGET);
    // 新補的合約交付日記在 9 天前，補完立刻能送簽
    const young = await inOrg<{ days: number }>(`SELECT (current_date - review_delivered_on)::int AS days FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND status = 'draft'`);
    for (const r of young) expect(r.days).toBeGreaterThanOrEqual(4);
  });

  it('補完再跑一次：沒有要補的，不寫入任何資料', async () => {
    const before = { counts: await counts(), contracts: await snapshot() };
    const again = await run();
    expect(again.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
    expect({ counts: await counts(), contracts: await snapshot() }).toEqual(before);
  });
});
