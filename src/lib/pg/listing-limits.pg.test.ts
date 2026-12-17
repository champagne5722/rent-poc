import { describe } from 'vitest';
import { pgDriver } from './drivers';
import { describeListingLimits } from './listing-limits-suite';
import { createPgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// 刊登的資料庫限制，在真實 PostgreSQL 上驗證（ADR-0111 決議 3）。只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeListingLimits(async () => {
    const dbh = await createPgTestDatabase(adminUrl!, 2);
    const [orgA, orgB] = [newUlid(), newUlid()];
    await dbh.owner.query("INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner')", [orgA, orgB]);
    return { withTx: createWithTx(pgDriver(dbh.pool)), orgA, orgB, close: () => dbh.close() };
  });
});
