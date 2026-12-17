import { pgliteDriver } from './drivers';
import { describeListingLocation } from './listing-location-suite';
import { asRole, createTestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// #820：公開刊登的大概位置（migration 0130_listings）。真實 PostgreSQL 版本在 listing-location.pg.test.ts。

describeListingLocation(async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  const [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query("INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner')", [orgA, orgB]));
  return { withTx: createWithTx(pgliteDriver(db)), orgA, orgB, close: () => testDb.close() };
});
