import { describe } from 'vitest';
import { pgDriver } from '@/lib/pg/drivers';
import { createPgTestDatabase } from '@/lib/pg/pg-database-kit';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx } from '@/lib/pg/with-tx';
import { describeVocabulary } from './vocabulary-suite';

// 動產類別與種類（#508），真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
// CI 的 check 工作必須保證它真的跑到（scripts/ci/check-pg-tests-ran.mjs）。
const adminUrl = process.env.TEST_DATABASE_URL;

if (!adminUrl) {
  describe.skip('動產類別與種類：真實 PostgreSQL', () => {});
} else {
  describeVocabulary('動產類別與種類（真實 PostgreSQL）', async () => {
    const dbh = await createPgTestDatabase(adminUrl, 2);
    return {
      withTx: createWithTx(pgDriver(dbh.pool)),
      async createOrgs() {
        const [a, b] = [newUlid(), newUlid()];
        await dbh.owner.query(`SET ROLE app_owner; INSERT INTO control.orgs (id, name, kind) VALUES ('${a}', 'A', 'owner'), ('${b}', 'B', 'owner'); RESET ROLE`);
        return [a, b];
      },
      close: () => dbh.close(),
    };
  });
}
