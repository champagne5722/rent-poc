import { describe } from 'vitest';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeTerminationNotice } from './termination-notice-suite';

// 終止通知，真實 PostgreSQL 版（#1603）。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

if (!adminUrl) {
  describe.skip('終止通知：真實 PostgreSQL', () => {});
} else {
  describeTerminationNotice('終止通知（真實 PostgreSQL）', async () => {
    const dbh = await createPgTestDatabase(adminUrl, 4);
    return {
      withTx: createWithTx(pgDriver(dbh.pool)),
      owner: async <T>(sql: string, params: unknown[] = []) => (await dbh.owner.query(sql, params)).rows as T[],
      close: () => dbh.close(),
    };
  }, { concurrentConnections: true });
}
