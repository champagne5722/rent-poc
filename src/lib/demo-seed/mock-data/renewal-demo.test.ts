import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import { RENEWAL_DEMO_ORG_NAME, seedRenewalDemo } from './seed/renewal-demo';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// 示範資料的續約（#1475）：一件快到期的租賃自管案件（合約已簽完），與它的續約草稿。簽署走模擬服務商，不用點點簽沙盒的份數。

const NOW = new Date();
let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let first: Awaited<ReturnType<typeof run>>;
let second: Awaited<ReturnType<typeof run>>;

async function run(now: Date) {
  const ctx = createSeedCtx({ now, store });
  return kit.asSeed(async () => {
    await runMockSeedWith(ctx, { upTo: 'memberships' });
    return seedRenewalDemo(ctx);
  });
}

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'renewal-demo-seed-'));
  store = createLocalFileStore(storeRoot);
  first = await run(NOW);
  second = await run(new Date(NOW.getTime() + 60_000));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function inDemoOrg<T>(sql: string): Promise<T[]> {
  const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [RENEWAL_DEMO_ORG_NAME])).rows[0].id);
  return withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<T>(sql)).rows);
}

describe('示範資料的續約（#1475）', () => {
  it('建得出來；第二次執行不新增任何資料', () => {
    expect(first.some((s) => s.result === 'created')).toBe(true);
    expect(first.filter((s) => s.result === 'blocked')).toEqual([]);
    expect(second.filter((s) => s.result === 'created').map((s) => s.step)).toEqual([]);
  });

  it('一件快到期的租賃自管案件（生效中、合約已簽完、迄日在 60 日內），與它的續約草稿', async () => {
    const today = new Date(NOW.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
    const rows = await inDemoOrg<{ id: string; state: string; business_type: string; term_end: string | null; contract_status: string; source_case_id: string | null }>(
      `SELECT k.id, k.state, k.business_type, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
              (SELECT c.status FROM org.contracts c WHERE c.id = org.case_contract_id(k.org_id, k.id)) AS contract_status,
              (SELECT r.source_case_id FROM org.case_renewals r WHERE r.case_id = k.id) AS source_case_id
         FROM org.cases k WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'lease' ORDER BY k.created_at`,
    );
    expect(rows).toHaveLength(2);
    const [source, renewal] = rows;
    expect(source).toMatchObject({ state: 'active', business_type: 'self_managed', contract_status: 'completed', source_case_id: null });
    const daysLeft = (Date.parse(`${source.term_end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
    expect(daysLeft).toBeGreaterThan(0);
    expect(daysLeft).toBeLessThanOrEqual(60);
    expect(renewal).toMatchObject({ state: 'draft', business_type: 'self_managed', contract_status: 'draft', source_case_id: source.id });
  });
});
