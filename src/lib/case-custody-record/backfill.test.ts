import { afterAll, beforeAll } from 'vitest';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { describeRecordBackfill } from './backfill-suite';
import { openPgliteEnv } from './test-env';

let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describeRecordBackfill('補既有資料的版本（PGlite）', () => openPgliteEnv(testDb));
