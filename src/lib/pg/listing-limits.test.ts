import { pgliteDriver } from './drivers';
import { describeListingLimits } from './listing-limits-suite';
import { asRole, createTestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// 刊登的資料庫限制（ADR-0111 決議 3）。真實 PostgreSQL 版本在 listing-limits.pg.test.ts。

describeListingLimits(async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  const [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query("INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner')", [orgA, orgB]));
  return { withTx: createWithTx(pgliteDriver(db)), orgA, orgB, close: () => testDb.close() };
});
