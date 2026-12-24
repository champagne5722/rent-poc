import { describe, expect, it } from 'vitest';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { describeCaseRenewals } from './case-renewals-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCaseRenewals(
    '續約關係',
    async () => {
      const dbh = await createPgTestDatabase(adminUrl!, 4);
      const [orgA, orgB] = [newUlid(), newUlid()];
      await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]);
      return { withTx: createWithTx(pgDriver(dbh.pool)), orgA, orgB, close: () => dbh.close() };
    },
    { concurrentConnections: true },
  );
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
