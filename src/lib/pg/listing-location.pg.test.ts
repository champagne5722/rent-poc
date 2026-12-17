import { describe } from 'vitest';
import { pgDriver } from './drivers';
import { describeListingLocation } from './listing-location-suite';
import { createPgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// #820：公開刊登的大概位置，在真實 PostgreSQL 上驗證（migration 0130_listings）。只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeListingLocation(async () => {
    const dbh = await createPgTestDatabase(adminUrl!, 2);
    const [orgA, orgB] = [newUlid(), newUlid()];
    await dbh.owner.query("INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner')", [orgA, orgB]);
    return { withTx: createWithTx(pgDriver(dbh.pool)), orgA, orgB, close: () => dbh.close() };
  });
});
