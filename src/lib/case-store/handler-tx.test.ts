import { afterAll, beforeAll } from 'vitest';
import { useTxDriver as installTxDriver } from '../pg/database';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { ownerTransactions } from './case-custodies-suite';
import { describeCaseHandler } from './handler-tx-suite';

// PGlite 版。真實 PostgreSQL 版在 handler-tx.pg.test.ts。
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(async () => {
  installTxDriver(undefined);
  await testDb.close();
});

describeCaseHandler('今天是誰經手（PGlite）', async () => {
  const db = await testDb.fresh();
  installTxDriver(pgliteDriver(db));
  const [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]));
  return { withTx: createWithTx(pgliteDriver(db)), asOwner: ownerTransactions((sql, params) => db.query(sql, params)), orgA, orgB, close: () => db.close() };
});
