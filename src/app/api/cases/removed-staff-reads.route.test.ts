import { vi } from 'vitest';
import { ownerTransactions } from '@/lib/case-store/case-custodies-suite';
import { describeRemovedStaff } from '@/lib/case-store/removed-staff-suite';
import { markCaseSourced, setupRouteDb } from '@/lib/pg/route-test-kit';

// 被移出組織的人讀不到原組織的案件（migration 0610），PGlite 版。真實 PostgreSQL 的版本是 src/lib/case-store/removed-staff.pg.test.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

describeRemovedStaff('被移出組織的人（PGlite）', async () => {
  const kit = await setupRouteDb();
  return {
    async freshOrgs() {
      await kit.reset();
      return { orgA: kit.orgA, orgB: kit.orgB };
    },
    owner: <T,>(sql: string, params?: unknown[]) => kit.asOwner(async (db) => (await db.query<T>(sql, params)).rows),
    markSourced: (caseId) => markCaseSourced(kit, caseId),
    ownerTx: (fn) => kit.asOwner((db) => ownerTransactions((sql, params) => db.query(sql, params))(fn)),
    close: () => kit.close(),
  };
});
