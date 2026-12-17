import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getList } from './route';
import { GET as getOne } from './[id]/route';

// MIL-231 守門：案件流程不得依賴今天的日期。
// 把系統時間撥到 1 年後與 10 年後，寫案件、列案件、讀詳情都必須通過。只假造 Date。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const DAY_MS = 24 * 60 * 60 * 1000;

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.useRealTimers());

describe.each([
  ['1 年後', 365 * DAY_MS],
  ['10 年後', 3650 * DAY_MS],
])('系統時間撥到%s', (_label, offset) => {
  beforeEach(async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(Date.now() + offset) });
    await kit.reset();
    actAs(kit.orgA);
  });

  it('列出案件與讀詳情', async () => {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, lease_start, lease_end, monthly_rent)
         VALUES ($1, $2, 'lease', 'active', 'self_managed', '守門案件', '2026-01-01', '2026-12-31', 20000)`,
        [caseId, kit.orgA],
      );
    });
    const list = await getList(new NextRequest('http://localhost/api/cases'));
    expect(list.status).toBe(200);
    const rows = ((await list.json()) as { data: { id: string }[] }).data;
    expect(rows.map((r) => r.id)).toEqual([caseId]);

    const one = await getOne(new NextRequest('http://localhost/api/cases'), { params: Promise.resolve({ id: caseId }) });
    expect(one.status).toBe(200);
  });
});
