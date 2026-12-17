import { afterAll, beforeAll, describe } from 'vitest';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { createWithTx, type WithTx } from '../pg/with-tx';
import { defineConsentSignRequestSuite, type OwnerQuery } from './consent-sign-requests-suite';

// 同意簽署要求與聯絡表（#537，migration 0105_consent_sign_requests）。真實 PostgreSQL 版，只在有 TEST_DATABASE_URL 時執行。
// PGlite 版是 consent-sign-requests.test.ts，兩邊共用 consent-sign-requests-suite.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('同意簽署要求與聯絡表（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const orgA = newUlid();
  const orgB = newUlid();

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`SET ROLE app_owner; INSERT INTO control.orgs (id, name, kind) VALUES ('${orgA}', '甲方', 'owner'), ('${orgB}', '乙方', 'owner'); RESET ROLE`);
  });
  afterAll(async () => {
    await dbh.close();
  });

  // 管理連線是超級使用者，這裡先 SET ROLE app_owner，讓 FORCE RLS 與 PGlite 版一樣生效。測試依序執行，共用這一條連線
  const query: OwnerQuery = async (sql, params) => (await dbh.owner.query(sql, params as unknown[])).rows as Record<string, unknown>[];
  const asOwner = async <T>(fn: () => Promise<T>): Promise<T> => {
    await dbh.owner.query('SET ROLE app_owner');
    try {
      return await fn();
    } finally {
      await dbh.owner.query('RESET ROLE');
    }
  };

  defineConsentSignRequestSuite({
    orgA,
    orgB,
    get withTx() {
      return withTx;
    },
    owner: (orgId, fn) =>
      asOwner(async () => {
        await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
        try {
          return await fn(query);
        } finally {
          await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
        }
      }),
    ownerRaw: (fn) => asOwner(() => fn(query)),
  });
});
