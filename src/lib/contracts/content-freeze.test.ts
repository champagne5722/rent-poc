import { asRole, createTestDb } from '@/lib/pg/test-harness';
import { pgliteDriver } from '@/lib/pg/drivers';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeContentFreeze } from './content-freeze-suite';

// 已送簽的合約內容不得改寫，PGlite 版。真實 PostgreSQL 的版本是 content-freeze.pg.test.ts。
describeContentFreeze('合約內容凍結（PGlite）', async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  return {
    withTx: createWithTx(pgliteDriver(db)),
    async createOrg() {
      const id = newUlid();
      await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'A', 'owner')`, [id]));
      return id;
    },
    close: async () => {
      await db.close();
      await testDb.close();
    },
  };
});
