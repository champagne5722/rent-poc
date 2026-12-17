import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type WithTx } from '../pg/with-tx';
import { defineConsentSignRequestSuite, type OwnerQuery } from './consent-sign-requests-suite';

// 同意簽署要求與聯絡表（#537，migration 0105_consent_sign_requests）。PGlite 版，每個測試換一個全新的資料庫。
// 真實 PostgreSQL 版是 consent-sign-requests.pg.test.ts，兩邊共用 consent-sign-requests-suite.ts。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let orgA = '';
let orgB = '';

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  orgA = newUlid();
  orgB = newUlid();
  await asRole(db, 'app_owner', () =>
    db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲方', 'owner'), ($2, '乙方', 'owner')`, [orgA, orgB]),
  );
});

const query: OwnerQuery = async (sql, params) => (await db.query(sql, params)).rows as Record<string, unknown>[];

defineConsentSignRequestSuite({
  get orgA() {
    return orgA;
  },
  get orgB() {
    return orgB;
  },
  get withTx() {
    return withTx;
  },
  owner: (orgId, fn) =>
    asRole(db, 'app_owner', async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      try {
        return await fn(query);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    }),
  ownerRaw: (fn) => asRole(db, 'app_owner', () => fn(query)),
});
