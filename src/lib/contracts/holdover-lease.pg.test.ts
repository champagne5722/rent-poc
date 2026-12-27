import { describe } from 'vitest';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeHoldoverLease } from './holdover-lease-suite';

// 原租約已到期、還沒點交歸還時擋下送簽，真實 PostgreSQL 版（#1705）。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

if (!adminUrl) {
  describe.skip('原租約已到期、還沒點交歸還：真實 PostgreSQL', () => {});
} else {
  describeHoldoverLease('原租約已到期、還沒點交歸還（真實 PostgreSQL）', async () => {
    const dbh = await createPgTestDatabase(adminUrl, 4);
    return {
      withTx: createWithTx(pgDriver(dbh.pool)),
      owner: async <T>(sql: string, params: unknown[] = []) => (await dbh.owner.query(sql, params)).rows as T[],
      close: () => dbh.close(),
    };
  });
}
