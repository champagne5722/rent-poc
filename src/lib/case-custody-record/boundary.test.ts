import { afterAll, beforeAll } from 'vitest';
import { ownerTransactions } from '../case-store/case-custodies-suite';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { describeCustodyBoundary } from './boundary-suite';

// PGlite 版。真實 PostgreSQL 版在 boundary.pg.test.ts。
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describeCustodyBoundary('前一手的讀取界線（PGlite）', async () => {
  const db = await testDb.fresh();
  const [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]));
  return { withTx: createWithTx(pgliteDriver(db)), asOwner: ownerTransactions((sql, params) => db.query(sql, params)), orgA, orgB, close: () => db.close() };
});
