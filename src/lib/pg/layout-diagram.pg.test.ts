import { describe } from 'vitest';
import { pgDriver } from './drivers';
import { describeLayoutDiagram } from './layout-diagram-suite';
import { createPgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// #1337：位置格局示意圖的並行寫入，在真實 PostgreSQL 上驗證（migration 0520，ADR-0012 決議 13）。只在有 TEST_DATABASE_URL 時執行。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeLayoutDiagram(async () => {
    const dbh = await createPgTestDatabase(adminUrl!, 4);
    const org = newUlid();
    await dbh.owner.query("INSERT INTO control.orgs (id, name) VALUES ($1, '甲')", [org]);
    return { withTx: createWithTx(pgDriver(dbh.pool)), org, close: () => dbh.close() };
  });
});
