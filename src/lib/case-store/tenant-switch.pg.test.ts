import { describe, expect, it, vi } from 'vitest';
import { useTxDriver as installTxDriver } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { describeTenantSwitch } from './tenant-switch-suite';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeTenantSwitch(
    '換承租人之後重新送簽',
    async () => {
      const dbh = await createPgTestDatabase(adminUrl!, 3);
      installTxDriver(pgDriver(dbh.pool));
      const orgId = newUlid();
      await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A 組織')`, [orgId]);
      return {
        orgId,
        close: async () => {
          installTxDriver(undefined);
          await dbh.close();
        },
      };
    },
    { concurrentConnections: true },
  );
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
