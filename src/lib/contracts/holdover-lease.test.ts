import { pgliteDriver } from '@/lib/pg/drivers';
import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeHoldoverLease } from './holdover-lease-suite';

// 原租約已到期、還沒點交歸還時擋下送簽，PGlite 版（#1705）。真實 PostgreSQL 的版本在 holdover-lease.pg.test.ts。
describeHoldoverLease('原租約已到期、還沒點交歸還（PGlite）', async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  return {
    withTx: createWithTx(pgliteDriver(db)),
    owner: async <T>(sql: string, params: unknown[] = []) => asRole(db, 'app_owner', async () => (await db.query<T>(sql, params)).rows),
    close: async () => {
      await db.close();
      await testDb.close();
    },
  };
});
