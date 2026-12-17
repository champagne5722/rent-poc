import { describe } from 'vitest';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeContentFreeze } from './content-freeze-suite';

// 已送簽的合約內容不得改寫，真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

if (!adminUrl) {
  describe.skip('合約內容凍結：真實 PostgreSQL', () => {});
} else {
  describeContentFreeze('合約內容凍結（真實 PostgreSQL）', async () => {
    const dbh = await createPgTestDatabase(adminUrl, 2);
    return {
      withTx: createWithTx(pgDriver(dbh.pool)),
      async createOrg() {
        const id = newUlid();
        await dbh.owner.query(`SET ROLE app_owner; INSERT INTO control.orgs (id, name, kind) VALUES ('${id}', 'A', 'owner'); RESET ROLE`);
        return id;
      },
      close: () => dbh.close(),
    };
  });
}
