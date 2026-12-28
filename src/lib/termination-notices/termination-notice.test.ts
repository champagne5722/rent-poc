import { pgliteDriver } from '@/lib/pg/drivers';
import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeTerminationNotice } from './termination-notice-suite';

// 終止通知，PGlite 版（#1603）。真實 PostgreSQL 的版本在 termination-notice.pg.test.ts。
describeTerminationNotice('終止通知（PGlite）', async () => {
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
