import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as addMember } from './[id]/members/route';

// 加入共同承租人的上鎖順序（#1053 審查 R2）。
// 寫入會交付附件二，所以必須先鎖案件，再建當事人。順序反過來時，兩個同時加入的請求各自先建了當事人，才排隊等案件鎖。
// 真正互斥的行為在 src/lib/sublease-consent-delivery/delivery-suite.ts（真實 PostgreSQL）；這裡只釘住 route 呼叫的順序。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const calls = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/sublease-consent-delivery/store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/sublease-consent-delivery/store')>();
  return {
    ...original,
    lockCase: async (...args: Parameters<typeof original.lockCase>) => {
      calls.push('lock_case');
      return original.lockCase(...args);
    },
  };
});
vi.mock('@/lib/case-store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/case-store')>();
  return {
    ...original,
    findOrCreateParty: async (...args: Parameters<typeof original.findOrCreateParty>) => {
      calls.push('create_party');
      return original.findOrCreateParty(...args);
    },
  };
});

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  calls.length = 0;
  actAs(kit.orgA);
});

describe('POST /api/cases/[id]/members', () => {
  it('先鎖案件，再建當事人', async () => {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, state, business_type, title, case_kind) VALUES ($1, $2, 'active', 'self_managed', '租賃', 'lease')`,
        [caseId, kit.orgA],
      );
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    });
    const res = await addMember(new NextRequest('http://localhost/api/x', { method: 'POST', body: JSON.stringify({ email: 'chen@example.com', name: '陳先生' }) }), {
      params: Promise.resolve({ id: caseId }),
    });
    expect(res.status).toBe(201);
    expect(calls.indexOf('lock_case')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('create_party')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('lock_case')).toBeLessThan(calls.indexOf('create_party'));
  });
});
