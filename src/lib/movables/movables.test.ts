import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { pgliteDriver } from '@/lib/pg/drivers';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeMovables } from './movables-suite';

// 動產（#509），PGlite 版。真實 PostgreSQL 的版本是 movables.pg.test.ts，兩邊共用 movables-suite.ts。
describeMovables('動產（PGlite）', async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  return {
    withTx: createWithTx(pgliteDriver(db)),
    async createOrgs() {
      const [a, b] = [newUlid(), newUlid()];
      await asRole(db, 'app_owner', async () => {
        await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'A', 'owner'), ($2, 'B', 'owner')`, [a, b]);
      });
      return [a, b];
    },
    close: async () => {
      await db.close();
      await testDb.close();
    },
  };
});
