import { describe, expect, it, vi } from 'vitest';
import { useTxDriver as installTxDriver } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { ownerTransactions } from './case-custodies-suite';
import { describeRemovedStaff, MARK_CASE_SOURCED_SQL } from './removed-staff-suite';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。讀取政策呼叫會暫時換組織脈絡的函式，要在真的資料庫確認。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeRemovedStaff('被移出組織的人', async () => {
    const dbh = await createPgTestDatabase(adminUrl!, 3);
    installTxDriver(pgDriver(dbh.pool));
    return {
      async freshOrgs() {
        const [orgA, orgB] = [newUlid(), newUlid()];
        await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織'), ($2, 'B 組織')`, [orgA, orgB]);
        return { orgA, orgB };
      },
      owner: async <T,>(sql: string, params?: unknown[]) => (await dbh.owner.query(sql, params)).rows as T[],
      ownerTx: ownerTransactions(async (sql, params) => ({ rows: (await dbh.owner.query(sql, params)).rows })),
      markSourced: async (caseId) => {
        const [off, mark, on] = MARK_CASE_SOURCED_SQL;
        await dbh.owner.query(off);
        try {
          await dbh.owner.query(mark, [caseId]);
        } finally {
          await dbh.owner.query(on);
        }
      },
      close: async () => {
        installTxDriver(undefined);
        await dbh.close();
      },
    };
  });
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
