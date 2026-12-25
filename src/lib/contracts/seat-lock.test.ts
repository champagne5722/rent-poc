import { vi } from 'vitest';
import { pgliteDriver } from '@/lib/pg/drivers';
import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { describeSeatLockOrder } from './seat-lock-suite';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 改席位與送簽的鎖序，PGlite 版（#1639）。只有一條連線，驗的是結果；互等在 seat-lock.pg.test.ts 驗。
describeSeatLockOrder(
  '同一件案件有兩份草稿（PGlite）',
  async () => {
    const testDb = await createTestDb();
    const db = await testDb.fresh();
    return {
      driver: pgliteDriver(db),
      owner: async <T>(sql: string, params: unknown[] = []) => asRole(db, 'app_owner', async () => (await db.query<T>(sql, params)).rows),
      close: async () => {
        await db.close();
        await testDb.close();
      },
    };
  },
  { concurrentConnections: false },
);
