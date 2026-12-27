import { afterAll, beforeAll } from 'vitest';
import { openPgliteEnv } from '../case-custody-record/test-env';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { describeRenewalSettlement } from './renewal-settlement-suite';

// PGlite 版。真實 PostgreSQL 版在 renewal-settlement.pg.test.ts。
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describeRenewalSettlement('續約起租日到了（PGlite）', () => openPgliteEnv(testDb));
