import { describe, expect, it, vi } from 'vitest';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { describeSeatLockOrder } from './seat-lock-suite';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 改席位與送簽的鎖序，真實 PostgreSQL 版（#1639）。只在有 TEST_DATABASE_URL 時執行。沒有固定的鎖序時，資料庫回 40P01（互等）。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeSeatLockOrder(
    '同一件案件有兩份草稿（真實 PostgreSQL）',
    async () => {
      const dbh = await createPgTestDatabase(adminUrl!, 4);
      return {
        driver: pgDriver(dbh.pool),
        owner: async <T>(sql: string, params: unknown[] = []) => (await dbh.owner.query(sql, params)).rows as T[],
        close: () => dbh.close(),
      };
    },
    { concurrentConnections: true },
  );
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
