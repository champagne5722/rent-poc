import { pgliteDriver } from './drivers';
import { describeListingPhotos } from './listing-photos-suite';
import { asRole, createTestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// #866：刊登照片的並行寫入（migration 0300）。真實 PostgreSQL 版本在 listing-photos.pg.test.ts。

describeListingPhotos(async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  const org = newUlid();
  await asRole(db, 'app_owner', () => db.query("INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner')", [org]));
  return { withTx: createWithTx(pgliteDriver(db)), org, close: () => testDb.close() };
});
