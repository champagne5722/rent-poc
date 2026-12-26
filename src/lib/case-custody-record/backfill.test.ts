import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../pg/test-harness';
import { describeRecordBackfill } from './backfill-suite';
import { openPgliteEnv } from './test-env';

const backfill = readFileSync(path.join(MIGRATIONS_DIR, '0533_case_record_versions_backfill.sql'), 'utf8');
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describeRecordBackfill('補既有資料的版本（PGlite）', () => openPgliteEnv(testDb), backfill);
