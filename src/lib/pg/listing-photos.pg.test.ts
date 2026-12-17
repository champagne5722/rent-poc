import { describe } from 'vitest';
import { pgDriver } from './drivers';
import { describeListingPhotos } from './listing-photos-suite';
import { createPgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// #866：刊登照片的並行寫入，在真實 PostgreSQL 上驗證（migration 0300）。只在有 TEST_DATABASE_URL 時執行。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeListingPhotos(async () => {
    const dbh = await createPgTestDatabase(adminUrl!, 4);
    const org = newUlid();
    await dbh.owner.query("INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner')", [org]);
    return { withTx: createWithTx(pgDriver(dbh.pool)), org, close: () => dbh.close() };
  });
});
