import { pgliteDriver } from '@/lib/pg/drivers';
import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeOverlappingSend } from './overlapping-send-suite';

// 期間重疊的契約幾乎同時送簽，PGlite 版（#1639）。真實 PostgreSQL 的版本與兩邊交易重疊的案例在 overlapping-send.pg.test.ts。
describeOverlappingSend('期間重疊的契約幾乎同時送簽（PGlite）', async () => {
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
